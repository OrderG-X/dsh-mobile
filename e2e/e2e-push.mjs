/**
 * 推送真机测试：全新的 DSH 网页版 + 一个本地「假模型」+ 无头 Chrome 在官方界面里真发任务，看推送有没有发出来
 *   ① 打包、装进全新的 DSH，推送地址设成本地的一个 Webhook
 *   ② 设置页「发一条试试」→ Webhook 收到
 *   ③ 在界面里发一个要跑 30 秒以上的任务（假模型故意慢慢回）→ 收到「任务完成」，带会话标题
 *   ④ 再发一个让模型用 bash 的任务 → 要批准时收到「等你批准」；批准卡片照常出现（推送不替用户做决定）
 *
 *   node e2e/e2e-push.mjs [--dsh latest|next|<版本>] [--paired]
 *   --paired: 隔离测试机上的局域网模式，不启公网隧道。用独立 Chrome 上下文配对，
 *   重启 DSH 后通过手机网关收发，再验本地 Webhook。非实体手机或系统推送。
 * 假模型说 Anthropic Messages 协议（DSH 的 DeepSeek 接口就是这个），通过 DEEPSEEK_BASE_URL 指过去。
 * HOME、DSH_HOME 都是临时的。要本机装着 Chrome（CHROME_BIN 可指定）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync, execFile } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const QA_ROOT = ROOT
const argv = process.argv.slice(2)
const DSH_SPEC = argv.includes('--dsh') ? argv[argv.indexOf('--dsh') + 1] : 'latest'
const paired = argv.includes('--paired')
const preview = argv.includes('--preview-safe')
if (preview && !paired) throw Error('--preview-safe requires --paired')
const sharedHost = process.env.DSH_MOBILE_QA_HOST_PREFIX
const REGISTRY = 'https://registry.npmjs.org/'
const WIN = process.platform === 'win32'
const OS = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform] || process.platform
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DONE_WAIT_MS = 33_000

const results = []
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra: cond ? '' : String(extra) })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${extra}`}`)
  return !!cond
}
const failed = () => results.filter((r) => !r.ok)

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-push-')))
const HOME = path.join(tmp, 'home')
fs.mkdirSync(HOME, { recursive: true })
const env = { ...process.env, HOME, USERPROFILE: HOME, DSH_HOME: path.join(tmp, 'dsh-home'), npm_config_registry: REGISTRY, DEEPSEEK_API_KEY: 'sk-e2e-fake' }
const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'PATH'
env[pathKey] = `${path.join(tmp, 'cli', 'node_modules', '.bin')}${path.delimiter}${env[pathKey] || ''}`
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { env, encoding: 'utf8', maxBuffer: 64 << 20, shell: WIN && cmd === 'npm', ...opts })
  return { code: r.status, out: ((r.stdout || '') + (r.stderr || '')).trim() }
}

// 第一次打开有「预览版说明」挡着输入框。Windows 上点「继续」存不下已读（acknowledgement could not be saved），
// 框一直不走。起 DSH 前在 web profile 的补丁层里直接记上已读（桌面版点完「继续」存的就是这一条）；
// 版本号从装好的 DSH 里读，读不到就不记，照旧点「继续」
function seedWelcome(cliDir) {
  const rel = path.join('@deepseek-ai', 'dsh-client-ui-settings-models', 'lib', 'client.js')
  const src = [path.join(tmp, 'cli', 'node_modules', rel), path.join(cliDir, 'node_modules', rel)].find((f) => fs.existsSync(f))
  const m = src && /WELCOME_NOTICE_SETTINGS_NAMESPACE = "([\w-]+)"[\s\S]{0,600}?WELCOME_NOTICE_VERSION = "([^"]+)"/.exec(fs.readFileSync(src, 'utf8'))
  if (!m) return '没找到版本号，照旧点「继续」'
  const [, id, version] = m
  // 存已读的是哪个插件的配置（0.2.1 是 ui-settings-general）；对不上包名就不记
  if (!fs.existsSync(path.join(path.dirname(src), '..', '..', `dsh-client-${id}`))) return `存已读的 ${id} 不是插件，照旧点「继续」`
  const file = path.join(env.DSH_HOME, 'profiles', 'web', 'cordis.patch.yml')
  // 新建的补丁层是注释加一行 `[]`：直接在后面接 `- id:` 就不是合法 YAML 了，DSH 起不来，先去掉它
  const old = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').replace(/^\[\]\s*$/m, '')
  if (new RegExp(`^- id: ${id}$`, 'm').test(old)) return `补丁层里已有 ${id}，没动`
  const entry = `- id: ${id}\n  name: "@deepseek-ai/dsh-client-${id}"\n  config:\n    welcomeNoticeVersion: ${JSON.stringify(version)}\n`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, old && !old.endsWith('\n') ? `${old}\n${entry}` : old + entry)
  return `预先记上已读 ${version}`
}

// ── 假模型：Anthropic Messages，SSE ──
const llmLog = []
function sse(res, blocks, stop) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  ev('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: 'deepseek-flash', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })
  blocks.forEach((b, i) => {
    if (b.type === 'text') {
      ev('content_block_start', { index: i, content_block: { type: 'text', text: '' } })
      ev('content_block_delta', { index: i, delta: { type: 'text_delta', text: b.text } })
    } else {
      ev('content_block_start', { index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      ev('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } })
    }
    ev('content_block_stop', { index: i })
  })
  ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } })
  ev('message_stop', {})
  res.end()
}
let shell = null // 模型这一边看到的命令行工具：{ name, escalation }
const textOf = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).map((c) => c.text || (c.type === 'tool_result' ? '[tool_result]' : '')).join(' '))
const llm = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', async () => {
    let body = {}
    try { body = JSON.parse(raw) } catch {}
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1] || {}
    const all = msgs.map(textOf).join('\n')
    const agent = Array.isArray(body.tools) && body.tools.length > 0
    const result = (Array.isArray(last.content) ? last.content : []).filter((c) => c.type === 'tool_result')
      .map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(' '))).join(' ')
    llmLog.push({ path: req.url, agent, tools: (body.tools || []).map((t) => t.name), last: textOf(last).slice(0, 80), ...(result ? { result: result.slice(0, 600) } : {}) })
    if (!req.url.includes('/messages')) { res.writeHead(404); return res.end() }
    if (!agent) return sse(res, [{ type: 'text', text: all.includes('PUSH-SLOW') ? '慢任务' : '批准测试' }], 'end_turn') // 起标题之类的旁路请求
    if (textOf(last).includes('[tool_result]')) return sse(res, [{ type: 'text', text: '好了。' }], 'end_turn')
    // 看最后一条（这一轮的话）：历史里还留着上一轮的 PUSH-SLOW
    if (textOf(last).includes('PUSH-SLOW')) { await sleep(DONE_WAIT_MS); return sse(res, [{ type: 'text', text: '慢慢做完了。' }], 'end_turn') }
    if (textOf(last).includes('PUSH-BASH')) {
      // 只有带沙盒的 DSH 才会为「要更大权限」弹批准（工具参数里有 sandbox_permissions）；没有就不跑命令
      const tool = (body.tools || []).find((t) => /bash|shell|pwsh/i.test(t.name))
      const props = (tool && (tool.input_schema || tool.parameters || {}).properties) || {}
      shell = { name: tool && tool.name, escalation: 'sandbox_permissions' in props }
      if (!shell.escalation) return sse(res, [{ type: 'text', text: '这台没有沙盒。' }], 'end_turn')
      const input = { command: `echo hi > "${path.join(HOME, 'outside.txt')}"`, sandbox_permissions: 'danger-full-access', justification: '测试：要写工作区外的文件' }
      if (preview) { input.command = 'DSHM_QA_NO_EXEC'; input.justification = 'Local synthetic approval only; no executable action' }
      if ('description' in props) input.description = preview ? 'Local synthetic approval only' : '写一个工作区外的文件'
      return sse(res, [{ type: 'tool_use', id: 'toolu_e2e_1', name: tool.name, input }], 'tool_use')
    }
    return sse(res, [{ type: 'text', text: '你好。' }], 'end_turn')
  })
})

// ── 本地 Webhook：当作用户的推送服务 ──
const pushes = []
const T0 = Date.now()
const hook = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => { try { pushes.push({ ...JSON.parse(raw), t: Date.now() - T0 }) } catch { pushes.push({ raw, t: Date.now() - T0 }) } res.end('{"ok":true}') })
})

// ── 无头 Chrome（CDP 走 --remote-debugging-pipe）──
function chromeBin() {
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
  const c = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    win32: roots.map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
  }
  return [process.env.CHROME_BIN, ...(c[process.platform] || [])].filter(Boolean).find((p) => fs.existsSync(p)) || null
}
function launchChrome(bin) {
  const udd = path.join(tmp, 'chrome')
  const offline = preview ? ['--disable-background-networking','--disable-component-update','--disable-domain-reliability','--disable-sync','--no-pings','--disable-dev-shm-usage','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] : []
  const proc = spawn(bin, [...offline, '--remote-debugging-pipe', `--user-data-dir=${udd}`, '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--window-size=1280,900', ...(process.env.E2E_LANG ? [`--lang=${process.env.E2E_LANG}`] : []), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true })
  const pending = new Map()
  let seq = 0
  let buf = Buffer.alloc(0)
  proc.stdio[4].on('data', (d) => {
    buf = Buffer.concat([buf, d])
    let i
    while ((i = buf.indexOf(0)) >= 0) {
      const msg = JSON.parse(buf.subarray(0, i).toString('utf8'))
      buf = buf.subarray(i + 1)
      const p = msg.id && pending.get(msg.id)
      if (!p) continue
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result)
    }
  })
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    proc.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`)
    setTimeout(() => { if (pending.delete(id)) reject(new Error(`${method} 超时`)) }, 30000)
  })
  const close = () => new Promise((r) => {
    if (proc.exitCode !== null) return r()
    if (WIN) execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => r())
    else { proc.kill('SIGKILL'); setTimeout(r, 500) }
  })
  return { cdp, close }
}

let web = null
let webLog = ''
let chrome = null
let dshVersion = DSH_SPEC

try {
  await new Promise((r) => llm.listen(0, '127.0.0.1', r))
  await new Promise((r) => hook.listen(0, '127.0.0.1', r))
  env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${llm.address().port}`
  const HOOK = `http://127.0.0.1:${hook.address().port}/hook`

  // Linux 首次启动 DSH 用 xdg-user-dir DOCUMENTS 定位默认工作区。
  // 全新临时 HOME 没有桌面登录过程；只在测试目录声明 Documents，不使用宿主目录。
  if (process.platform === 'linux') {
    env.XDG_CONFIG_HOME = path.join(HOME, '.config')
    const documents = path.join(HOME, 'Documents')
    fs.mkdirSync(documents, { recursive: true })
    fs.mkdirSync(env.XDG_CONFIG_HOME, { recursive: true })
    fs.writeFileSync(path.join(env.XDG_CONFIG_HOME, 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n')
    const dir = run('xdg-user-dir', ['DOCUMENTS'])
    if (!check('临时 Documents 目录已解析', dir.code === 0 && dir.out === documents)) throw new Error('测试环境缺少 XDG Documents')
  }

  // ① 打包、装进全新的 DSH
  fs.mkdirSync(path.join(tmp, 'cli'), { recursive: true })
  const pack = run('npm', ['pack', '--pack-destination', tmp], { cwd: ROOT })
  const tgz = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'))
  if (!check('打包', pack.code === 0 && tgz, pack.out.slice(-800))) throw new Error('打包失败')
  fs.writeFileSync(path.join(tmp, 'cli', 'package.json'), '{"private":true}')
  const inst = sharedHost ? { code: 0, out: '' } : run('npm', ['i', `@deepseek-ai/dsh@${DSH_SPEC}`, 'pnpm@11', `--registry=${REGISTRY}`, '--no-audit', '--no-fund', '--loglevel=error'], { cwd: path.join(tmp, 'cli') })
  if (!check(`${sharedHost ? '复用指定宿主' : '装 DSH'} ${DSH_SPEC}`, inst.code === 0, inst.out.slice(-800))) throw new Error('DSH 没装上')
  const cliDir = path.join(sharedHost || path.join(tmp, 'cli'), 'node_modules', '@deepseek-ai', 'dsh')
  dshVersion = JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8')).version
  console.log(`DSH ${dshVersion} (${DSH_SPEC}) · ${paired ? 'paired' : 'desktop'} · ${OS}`)
  if (/^\d+\./.test(DSH_SPEC) && dshVersion !== DSH_SPEC) throw new Error('DSH 版本不符')
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8'))
  const { evaluatePluginCompatibility:evaluate } = await import(pathToFileURL(path.join(cliDir,'..','dsh-app-boot','lib','index.js')).href)
  for (const v of ['0.1.0-rc.1','0.2.2','0.3.0-rc.4','0.3.0-rc.5','0.4.0-alpha.1','0.4.0-alpha.2','0.4.0-rc.1','0.4.0','0.4.1-alpha.1','0.4.1','0.4.99']) if(evaluate(manifest,{},v)!==undefined) throw Error('Unexpected gate for '+v)
  for(const v of ['0.5.0-alpha.1','0.5.0','1.0.0']) if(!evaluate(manifest,{},v)||evaluate(manifest,{},v).exempted) throw Error('Missing future boundary '+v)
  check('actual host validator allows existing versions and all 0.4 test versions without exemptions',true)
  const add = run(process.execPath, [path.join(cliDir, 'lib', 'bin.js'), 'plugin', '--profile', 'web', 'add', path.join(tmp, tgz)], { cwd: tmp })
  if (!check('DSH 装上插件', add.code === 0, add.out.slice(-800))) throw new Error('插件没装上')
  const installedManifest=JSON.parse(fs.readFileSync(path.join(env.DSH_HOME,'profiles','web','node_modules',manifest.name,'package.json'),'utf8'))
  check('installed tarball retains the exact DSH support manifest',installedManifest.engines?.dsh === '<0.5.0-0')
  const exemptions=path.join(env.DSH_HOME,'profiles','web','compatibility.json')
  check('no per-version override exists',!fs.existsSync(exemptions) || Object.keys(JSON.parse(fs.readFileSync(exemptions,'utf8'))).length===0)
  console.log(`  （预览版说明：${seedWelcome(cliDir)}）`)
  const work = path.join(tmp, 'work')
  fs.mkdirSync(work, { recursive: true })
  const webEnv = preview ? { ...env, NODE_OPTIONS: `--import=${pathToFileURL(path.join(QA_ROOT,'e2e','preview','loopback.cjs')).href}`, DSH_MOBILE_QA_BLOCK_LOG: path.join(tmp,'qa-attempt.log') } : env
  const startWeb = () => new Promise((resolve) => {
    webLog = ''
    web = spawn(process.execPath, [path.join(cliDir, 'lib', 'bin.js'), 'web', '--no-open', '--port', '0', '--host', '127.0.0.1'], { env: webEnv, cwd: work, stdio: ['ignore', 'pipe', 'pipe'] })
    const on = (d) => { webLog = (webLog + d).slice(-50000); const m = /dsh web: (http:\/\/\S+)/.exec(webLog); if (m) resolve(m[1]) }
    web.stdout.on('data', on)
    web.stderr.on('data', on)
    web.on('exit', () => resolve(null))
    setTimeout(() => resolve(null), 180_000)
  })
  const url = await startWeb()
  if (!check('DSH 网页版起来了', url, webLog.slice(-1500))) throw new Error('网页版没起来')

  // ② 浏览器打开官方界面（带登录令牌），设置页接口也从页面里调（用页面的登录）
  const bin = chromeBin()
  if (!check('找到 Chrome', bin)) throw new Error('没有 Chrome')
  chrome = launchChrome(bin)
  const { targetId } = await chrome.cdp('Target.createTarget', { url })
  let { sessionId } = await chrome.cdp('Target.attachToTarget', { targetId, flatten: true })
  const page = async (expression) => {
    const r = await chrome.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const until = async (expression, ms = 60000) => {
    const end = Date.now() + ms
    let v = null
    while (Date.now() < end) {
      try { v = await page(expression) } catch { v = null }
      if (v) return v
      await sleep(500)
    }
    return v
  }
  const panel = (body) => page(`fetch('/dsh-mobile/panel', ${body ? `{ method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }` : '{}'}).then((r) => r.json())`)
  const composer = '[contenteditable="true"], textarea'
  const shown = async () => page(`document.body.innerText.slice(0, 1500) + ' ｜ 按钮：' + [...document.querySelectorAll('button')].map((b) => b.innerText.trim()).filter(Boolean).slice(0, 30).join(' / ')`).catch((e) => e.message)
  if (!check('界面加载出输入框', await until(`!!document.querySelector('${composer}')`, 120000), await shown())) throw new Error('没有输入框')

  // 第一次打开有「预览版说明」挡着，而且可能晚几秒才弹：等一会儿，看到「继续」就点
  // innerText 会跟着 CSS 变大写（英文界面是 CONTINUE），所以不分大小写
  const CONTINUE = `[...document.querySelectorAll('button, [role="button"]')].find((x) => /^\\s*(继续|continue)\\s*$/i.test(x.textContent || ''))`
  // DSH 偶尔存不下「已读」（Windows 上见过 acknowledgement could not be saved），框不走：多点几次
  const dismiss = async (ms) => {
    if (!(await until(`!!${CONTINUE}`, ms))) return
    console.log('  （预览版说明弹出来了，点「继续」）')
    for (let i = 0; i < 5 && await page(`!!${CONTINUE}`).catch(() => false); i++) {
      await page(`${CONTINUE}.click()`).catch(() => {})
      await sleep(800 + i * 700)
    }
    if (await page(`!!${CONTINUE}`).catch(() => false)) { // 还在：按 Esc 关
      for (const type of ['keyDown', 'keyUp']) await chrome.cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId)
      await sleep(800)
    }
  }
  await dismiss(15000)

  let st = await panel({ action: 'push', url: HOOK })
  check('设置页存下推送地址', st.push && st.push.kind === 'webhook', JSON.stringify(st.push))
  st = await panel({ action: 'pushTest' })
  check('发一条试试：Webhook 收到', !st.actionError && pushes.length === 1 && /^DSH/.test(pushes[0].title), st.actionError || JSON.stringify(pushes))

  if (paired) {
    // 先明确关闭外网；不把桌面授权 Cookie 或 URL 交给手机端。
    const local = await panel({ action: 'tunnelConfig', mode: 'lan' })
    if (!check('仅局域网，隧道关闭', local.tunnel?.mode === 'lan' && !local.tunnel.on)) throw new Error('局域网配置失败')
    const state = await panel({ action: 'enable', on: true })
    if (!check('手机网关启动，未启用隧道', state.running && state.port && state.tunnel.state === 'off' && state.lan.url)) throw new Error('网关未就绪')
    const base = `http://127.0.0.1:${state.port}`
    const code = new URLSearchParams(new URL(state.lan.url).hash.slice(1)).get('pair')
    const { browserContextId } = await chrome.cdp('Target.createBrowserContext')
    const phone = await chrome.cdp('Target.createTarget', { url: base, browserContextId })
    const attached = await chrome.cdp('Target.attachToTarget', { targetId: phone.targetId, flatten: true })
    sessionId = attached.sessionId
    await chrome.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 }, sessionId)
    if (!check('未配对设备无法访问', await until(`location.origin === '${base}' && fetch('/__dshm/me').then(r => r.status === 401)`, 15000))) throw new Error('手机端未隔离')
    const pair = (value) => page(`fetch('/__dshm/pair', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(value)}})}).then(async r=>({status:r.status,id:(await r.json()).device?.id}))`)
    check('错误配对码被拒', (await pair('wrong-code')).status === 403)
    const good = await pair(code)
    if (!check('一次性配对成功', good.status === 200 && good.id)) throw new Error('配对失败')
    check('旧配对码不能复用', (await pair(code)).status === 403)
    check('手机端不能访问管理接口', await page("fetch('/dsh-mobile/panel').then(r => r.status === 403)"))
    await chrome.cdp('Target.closeTarget', { targetId })
    const stopped = new Promise(resolve => web.once('exit', () => resolve(true)))
    web.kill('SIGTERM')
    if (!await Promise.race([stopped, sleep(20000).then(() => false)])) throw new Error('DSH 未退出')
    if (!check('DSH 重启成功', await startWeb())) throw new Error('重启失败')
    // 原网页、原网关地址和浏览器 Cookie；不重新配对、也不访问新桌面令牌。
    if (!check('重启后原设备免重扫', await until(`fetch('/__dshm/me',{cache:'no-store'}).then(r=>r.json()).then(v=>v.device?.id === ${JSON.stringify(good.id)})`))) throw new Error('设备未恢复')
    await chrome.cdp('Page.navigate', { url: base }, sessionId)
    if (!check('手机网关加载 DSH 输入框', await until(`!!document.querySelector('script[src*="/__dshm/boot.js"]') && !!document.querySelector('${composer}')`, 120000), await shown())) throw new Error('手机端未加载')
    await dismiss(5000)
  }

  const say = async (text) => {
    await dismiss(1000)
    await page(`(() => { const el = document.querySelector('${composer}'); el.focus(); return true })()`)
    await chrome.cdp('Input.insertText', { text }, sessionId)
    await sleep(300)
    for (const type of ['keyDown', 'keyUp']) await chrome.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }, sessionId)
  }

  // ③ 慢任务 → 「任务完成」
  const before = pushes.length
  await say('PUSH-SLOW 请慢慢做一件事')
  const started = await until(`(() => { const t = document.body.innerText; return t.includes('PUSH-SLOW') })()`, 30000)
  check('任务发出去了', started, (await page('document.body.innerText.slice(-600)').catch((e) => e.message)))
  const end = Date.now() + DONE_WAIT_MS + 60000
  while (Date.now() < end && !pushes.slice(before).some((p) => /完成|done/i.test(p.title))) await sleep(1000)
  const done = pushes.slice(before).find((p) => /完成|done/i.test(p.title))
  check('跑了 30 秒以上：收到「任务完成」', done, `收到 ${JSON.stringify(pushes.slice(before))}；模型请求 ${JSON.stringify(llmLog.slice(-4))}`)
  if (paired) {
    check('本地假模型收到手机消息', llmLog.some(x => x.agent && x.last.includes('PUSH-SLOW')))
    check('手机页面收到模型回复', await until("document.body.innerText.includes('慢慢做完了')", 15000))
  }
  if (done) {
    check('通知里有用时', /\d+ 秒|\d+ 分|\d+s/.test(done.body), done.body)
    console.log(`  （通知：${done.title} / ${done.body}）`)
  }

  if (preview && paired && done) {
    const current = await page('location.href'); const safeUrl=new URL(current);
    if (safeUrl.hostname !== '127.0.0.1' || safeUrl.searchParams.has('token')) throw Error('unexpected phone URL');
    const exited = new Promise(resolve=>web.once('exit',()=>resolve(true)));web.kill('SIGTERM');
    if(!await Promise.race([exited,sleep(20000).then(()=>false)]))throw Error('second restart timeout');
    if(!check('second DSH restart after exchanged messages',await startWeb()))throw Error('second restart failed');
    await chrome.cdp('Page.navigate',{url:current},sessionId);
    if(!check('previous session shows both synthetic messages after restart',await until("document.body.innerText.includes('PUSH-SLOW') && document.body.innerText.includes('慢慢做完了')",45000)))throw Error('history was not restored');
    if(process.env.QA_SCREENSHOTS)fs.writeFileSync(path.join(process.env.QA_SCREENSHOTS,`${dshVersion}-restored.png`),Buffer.from((await chrome.cdp('Page.captureScreenshot',{format:'png'},sessionId)).data,'base64'));
    await dismiss(3000);
  }
  // ④ 让模型用 bash → 「等你批准」
  const before2 = pushes.length
  await say('PUSH-BASH 请执行一个命令')
  const end2 = Date.now() + 60000
  while (Date.now() < end2 && !(shell && !shell.escalation) && !pushes.slice(before2).some((p) => /批准|approval/i.test(p.title))) await sleep(1000)
  const ask = pushes.slice(before2).find((p) => /批准|approval/i.test(p.title))
  if (!preview && shell && !shell.escalation) console.log(`  （这台机器上 DSH 的 ${shell.name || '命令行工具'} 没有沙盒，不会弹批准：跳过这一项）`)
  else check('要批准时收到「等你批准」', ask, `收到 ${JSON.stringify(pushes.slice(before2))}；全部推送 ${JSON.stringify(pushes)}；页面 ${(await page('document.body.innerText.slice(-800)').catch((e) => e.message))}`)
  if (ask) {
    console.log(`  （通知：${ask.title} / ${ask.body}）`)
    const card = await until(`/批准|允许|Allow|Approve/i.test(document.body.innerText)`, 20000)
    check('批准卡片照常出现（推送没替用户做决定）', card, (await page('document.body.innerText.slice(-600)').catch((e) => e.message)))
    if (preview) {
      const controls = await until(`/reject|deny|拒绝/i.test([...document.querySelectorAll('button')].map(x=>x.textContent).join(' ')) && /allow once|approve once|允许一次|仅此一次|仅本次允许|本次允许|批准一次|仅允许本次/i.test([...document.querySelectorAll('button')].map(x=>x.textContent).join(' '))`, 20000)
      check('可见拒绝及允许一次控件，且没有自动决定', controls && !llmLog.some(x => x.result))
      check('未尝试执行测试请求或启动隧道', !fs.existsSync(webEnv.DSH_MOBILE_QA_BLOCK_LOG))
    }
    check('命令还没执行', !fs.existsSync(path.join(HOME, 'outside.txt')))
    if(process.env.QA_SCREENSHOTS)fs.writeFileSync(path.join(process.env.QA_SCREENSHOTS,`${dshVersion}-approval.png`),Buffer.from((await chrome.cdp('Page.captureScreenshot',{format:'png'},sessionId)).data,'base64'))
  }
} catch (e) {
  check('没有异常', false, (e && e.stack) || e)
} finally {
  if (preview && failed().length) console.log('Preview: raw host, model and device logs omitted; only named assertions are reported.')
  if (!preview && failed().length) {
    console.log(`\n── DSH 日志 ──\n${webLog.split('\n').slice(-25).join('\n')}`)
    console.log(`\n── 模型请求 ──\n${JSON.stringify(llmLog.slice(-8), null, 1)}`)
    const ml = path.join(tmp, 'dsh-home', 'dsh-mobile', 'mobile.log')
    try { console.log(`\n── 插件日志 ──\n${fs.readFileSync(ml, 'utf8').slice(-1500)}`) } catch {}
  }
  if (chrome) await chrome.close()
  if (web && web.exitCode === null) web.kill('SIGTERM')
  llm.close()
  hook.close()
  await sleep(1500)
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${paired ? "模拟手机配对与收发" : "桌面"} + 本地 Webhook · ${OS} · DSH ${dshVersion}\n\n${results.map((x) => `- ${x.ok ? '✅' : '❌'} ${x.name}${x.ok ? '' : `：${x.extra.split('\n')[0]}`}`).join('\n')}\n\n`)
  console.log(failed().length ? `\n❌ ${failed().length} 项没过` : '\n✅ 全部通过')
  process.exit(failed().length ? 1 : 0)
}
