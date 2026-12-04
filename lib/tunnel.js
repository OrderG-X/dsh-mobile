/**
 * 出门也能用：Cloudflare 免费快速隧道（trycloudflare.com），不用注册账号、不用公网 IP。
 *
 *   cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:<网关端口>
 *   → 打印 https://<随机词>.trycloudflare.com，外网的手机走 HTTPS 连到网关
 *
 * 隧道只是一条路：门禁照旧是网关的配对 + 设备 Cookie，没配对的从外网也只能看到配对页。
 * 快速隧道每起一次地址就变一次，所以 cloudflared 单独跑（不跟 DSH 一起退出）：
 * DSH 重启后按 tunnel.json 认回还在跑的那个，地址不变、手机不用重扫；电脑重启或关掉手机访问才会换。
 * 地址和连通状态都问 cloudflared 自己的本机状态接口（--metrics 的 /quicktunnel、/ready），不靠解析日志。
 * cloudflared 优先用系统里装好的；没有就下载 Cloudflare 官方 GitHub 发布的那个。
 */

import { spawn, execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { Transform } from 'node:stream'
import net from 'node:net'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

const RELEASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download/'

/** 这台机器该下哪个文件；不支持给 null */
export function assetFor(platform = process.platform, arch = process.arch) {
  const a = { x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'arm' }[arch]
  if (!a) return null
  if (platform === 'darwin' && (a === 'amd64' || a === 'arm64')) return { name: `cloudflared-darwin-${a}.tgz`, tgz: true }
  if (platform === 'linux') return { name: `cloudflared-linux-${a}`, tgz: false }
  if (platform === 'win32' && (a === 'amd64' || a === '386')) return { name: `cloudflared-windows-${a}.exe`, tgz: false }
  return null
}

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name)

/** 找 cloudflared：插件自己下的 → PATH → 常见安装位置 */
export function findCloudflared(binDir, env = process.env) {
  const cands = [path.join(binDir, exe('cloudflared'))]
  for (const d of String(env.PATH || '').split(path.delimiter)) if (d) cands.push(path.join(d, exe('cloudflared')))
  if (process.platform === 'darwin') cands.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared')
  if (process.platform === 'win32') {
    for (const d of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (d) cands.push(path.join(d, 'cloudflared', 'cloudflared.exe'))
  }
  for (const c of cands) {
    try { if (fs.statSync(c).isFile()) return c } catch {}
  }
  return null
}

/**
 * 下载 cloudflared 到 binDir。
 * @param onProgress ({ got, total }) => void
 * @returns 可执行文件路径
 */
export async function downloadCloudflared(binDir, {
  onProgress = () => {}, fetchImpl = globalThis.fetch, timeoutMs = 120000, maxBytes = 100 * 1024 * 1024, asset = assetFor(),
} = {}) {
  if (!asset) throw new Error(`no cloudflared build for ${process.platform}/${process.arch}`)
  fs.mkdirSync(binDir, { recursive: true })
  const ctl = new AbortController()
  const expired = new Error('cloudflared download timed out')
  const timer = setTimeout(() => ctl.abort(expired), timeoutMs)
  const tmp = path.join(binDir, `.${asset.name}.${process.pid}.part`)
  let stage
  let out
  try {
    const aborted = new Promise((_, reject) => ctl.signal.addEventListener('abort', () => reject(ctl.signal.reason), { once: true }))
    const res = await Promise.race([fetchImpl(RELEASE + asset.name, { redirect: 'follow', signal: ctl.signal }), aborted])
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`)
    const total = Number(res.headers.get('content-length')) || 0
    const tooLarge = () => new Error('cloudflared download exceeds size limit')
    if (total > maxBytes) throw tooLarge()
    let got = 0
    const limit = new Transform({
      transform(chunk, enc, next) {
        got += chunk.length
        if (got > maxBytes) return next(tooLarge())
        onProgress({ got, total })
        next(null, chunk)
      },
    })
    out = fs.createWriteStream(tmp, { mode: 0o700 })
    await Promise.race([pipeline(res.body, limit, out, { signal: ctl.signal }), aborted])
    const target = path.join(binDir, exe('cloudflared'))
    if (asset.tgz) {
      stage = fs.mkdtempSync(path.join(binDir, '.unpack-'))
      await new Promise((resolve, reject) => execFile('tar', ['-xzf', tmp, '-C', stage, 'cloudflared'], { signal: ctl.signal }, (e) => e ? reject(e) : resolve()))
      const binary = path.join(stage, 'cloudflared')
      if (!fs.lstatSync(binary).isFile()) throw new Error('invalid cloudflared archive')
      fs.chmodSync(binary, 0o755)
      fs.renameSync(binary, target)
    } else {
      fs.chmodSync(tmp, 0o755)
      fs.renameSync(tmp, target)
    }
    return target
  } finally {
    clearTimeout(timer)
    ctl.abort()
    if (out && !out.closed) {
      const closed = new Promise((resolve) => out.once('close', resolve))
      out.destroy()
      await closed
    }
    try { fs.unlinkSync(tmp) } catch {}
    if (stage) fs.rmSync(stage, { recursive: true, force: true })
  }
}

/** 这个 pid 还活着吗 */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 核对 cloudflared 可执行文件、metrics 和快速隧道目标或命名隧道 token 文件。
 */
export function cloudflaredCmdMatches(cmd, { metrics, target, tokenFile } = {}) {
  const s = String(cmd || '')
  const executable = /^(?:"([^"]+)"|([^\s"]+))\s+tunnel\b/i.exec(s.trim())
  if (!executable || !/(?:^|[\/\\])cloudflared(?:\.exe)?$/i.test(executable[1] || executable[2])) return false
  const named = /\brun\s+--token-file[ =]/.test(s)
  if (!named && !/\s--url[ =]/.test(s)) return false
  if (tokenFile && !(named && new RegExp(`--token-file[ =]"?${escapeRe(tokenFile)}"?(?:\\s|$)`).test(s))) return false
  if (metrics && !new RegExp(`--metrics[ =]127\\.0\\.0\\.1:${escapeRe(metrics)}(\\s|$)`).test(s)) return false
  if (target && !tokenFile && !new RegExp(`--url[ =]${escapeRe(target)}(\\s|$)`).test(s)) return false
  return true
}

/**
 * 这个 pid 是不是我们起的那个快速隧道 cloudflared（防止 pid 被别的程序复用后误杀）。
 * @param expect { metrics, target }：要对上的 --metrics 端口和 --url（Windows 的 tasklist 看不到命令行，只认进程名）
 */
export function isCloudflared(pid, expect = {}, { platform = process.platform, exec = execFileSync, log = () => {} } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    if (platform === 'win32') {
      const options = { encoding: 'utf8', windowsHide: true, timeout: 2500 }
      try {
        const cmd = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction Stop).CommandLine`], options)
        return cmd.trim() ? cloudflaredCmdMatches(cmd, expect) : false
      } catch (e) {
        // 无法核验命令行时宁可跳过清理，绝不按进程名盲杀别的 cloudflared
        log(`无法核验 Windows 进程命令行（pid ${pid}），跳过清理：${e.message || e}`)
        return false
      }
    }
    if (platform === 'linux') {
      try {
        const parts = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
        if (parts.length && path.basename(parts[0]) === 'cloudflared') {
          return cloudflaredCmdMatches(['cloudflared', ...parts.slice(1)].join(' '), expect)
        }
      } catch { /* Fall back to ps (e.g. non-Linux host or mocked exec). */ }
    }
    const read = (field) => exec('ps', ['-ww', '-o', field, '-p', String(pid)], { encoding: 'utf8', timeout: 2500 }).trim()
    const executable = read('comm=')
    if (path.basename(executable) !== 'cloudflared') return false
    const cmd = read('command=')
    // ps prints paths with spaces without quoting them; Linux comm= is basename-only while command= has full path.
    let normalized = cmd.startsWith(executable + ' ') ? 'cloudflared' + cmd.slice(executable.length) : cmd
    const head = /^(.+?)\s+(tunnel\b.*)$/i.exec(normalized)
    if (head && path.basename(head[1].replace(/^"|"$/g, '')) === 'cloudflared') normalized = `cloudflared ${head[2]}`
    return cloudflaredCmdMatches(normalized, expect)
  } catch {
    return false
  }
}

/** 旧版（0.1.0）留下的 cloudflared.pid：确认真是 cloudflared 再杀掉 */
export function killStale(pidFile, log = () => {}) {
  let pid
  try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) } catch { return false }
  try { fs.unlinkSync(pidFile) } catch {}
  if (!pidAlive(pid) || !isCloudflared(pid, {}, { log })) return false
  try { process.kill(pid) } catch { return false }
  log(`清掉上次留下的 cloudflared（pid ${pid}）`)
  return true
}

/** 本机挑一个空闲端口给 cloudflared 的状态接口 */
export function freeLocalPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

async function networkOnline() {
  const dns = new Resolver({ timeout: 1500, tries: 1 })
  const timer = setTimeout(() => dns.cancel(), 2000)
  try {
    try { if ((await dns.resolve4('cloudflare.com')).length > 0) return true } catch {}
    try { if ((await dns.resolve6('cloudflare.com')).length > 0) return true } catch {}
    return false
  } finally { clearTimeout(timer) }
}

/**
 * 管一个 cloudflared 进程：开着就保持开着（掉了按 2s→60s 退避重启），关掉就杀掉。
 * 进程单独跑：DSH 退出时 detach() 留着它，下次 start() 先认回来（同一个网关地址、状态接口报的地址对得上），
 * 认不回来才重新起。
 *
 * @param opts.bin       () → cloudflared 路径或 null
 * @param opts.target    () → 网关地址 http://127.0.0.1:<port>
 * @param opts.onChange  (status) => void   地址变了 / 状态变了
 * @param opts.stateFile 记下正在跑的那个：{ pid, metrics, target, url }
 * @param opts.logFile   cloudflared 的输出（出错时从这里捞原因）
 * @param opts.configFile 给 cloudflared 的空配置（默认跟 stateFile 放一起）；写不进去就不起
 */
export function createTunnel({
  bin,
  target,
  config = () => ({ mode: 'quick' }),
  onlineCheck = networkOnline,
  log = () => {},
  onChange = () => {},
  stateFile = '',
  logFile = '',
  configFile = stateFile ? path.join(path.dirname(stateFile), 'cloudflared.yml') : '',
  spawnImpl = spawn,
  fetchImpl = globalThis.fetch,
  pickPort = freeLocalPort,
  alive = pidAlive,
  verify = isCloudflared,
  kill = (pid) => process.kill(pid),
  pollMs = 500,
  readyMs = 60000,
  watchMs = 10000,
  staleChecks = 12,
}) {
  let wanted = false
  let gen = 0 // start / stop / detach 一次就 +1，进行到一半的异步步骤看到变了就收手
  let proc = null // { pid, metrics, target, child? }
  let status = { state: 'off', url: '', error: '' }
  let backoff = 2000
  let retry = null
  let poll = null
  let watch = null

  function set(patch) {
    const before = JSON.stringify(status)
    status = { ...status, ...patch }
    if (JSON.stringify(status) !== before) onChange({ ...status })
  }

  function readRec() {
    if (!stateFile) return null
    try {
      const r = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      return r && Number.isInteger(r.pid) ? r : null
    } catch {
      return null
    }
  }
  function writeRec(r) {
    if (!stateFile) return
    try { fs.writeFileSync(stateFile, JSON.stringify(r), { mode: 0o600 }) } catch {}
  }
  function dropRec() {
    if (!stateFile) return
    try { fs.unlinkSync(stateFile) } catch {}
  }

  async function metricsGet(port, p) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 3000)
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}${p}`, { signal: ctl.signal })
      return await r.json()
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  const readyOf = (j) => !!j && Number(j.readyConnections) > 0

  /** cloudflared 出错退出时，日志里最后一句像原因的话 */
  function lastError() {
    if (!logFile) return ''
    try {
      const fd = fs.openSync(logFile, 'r')
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, 8192))
      fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      fs.closeSync(fd)
      const text = buf.toString('utf8')
      if (/flag provided but not defined:.*token-file|unknown flag:.*token-file/i.test(text)) {
        return 'cloudflared 版本过旧不支持 --token-file，请升级到 2025.4.0 及以上'
      }
      const all = text.match(/failed to [^\n]+|error="[^"]*"/gi)
      return all ? all[all.length - 1] : ''
    } catch {
      return ''
    }
  }

  function clearTimers() {
    if (poll) { clearTimeout(poll); poll = null }
    if (watch) { clearInterval(watch); watch = null }
  }

  /** 是我们起的那个：还活着，命令行里的 --metrics 端口和 --url 都对得上 */
  const tokenFile = configFile && path.join(path.dirname(configFile), 'cloudflared.token')
  const ours = (r) => Number.isInteger(r.metrics) && !!r.target && alive(r.pid) &&
    verify(r.pid, { metrics: r.metrics, target: r.target, ...(r.mode === 'named' ? { tokenFile } : {}) }, { log })

  /** 把手上的 / tunnel.json 里记着的 cloudflared 杀掉（自己起的子进程直接杀；接管来的先核对是不是我们的） */
  function killAll() {
    const pids = new Set()
    if (proc && proc.child) { try { proc.child.kill() } catch {} }
    else if (proc && ours(proc)) pids.add(proc.pid)
    const rec = readRec()
    if (rec && rec.pid !== (proc && proc.pid) && ours(rec)) pids.add(rec.pid)
    for (const pid of pids) { try { kill(pid) } catch {} }
    proc = null
    dropRec()
    if (tokenFile) {
      try { fs.unlinkSync(tokenFile) } catch (e) { if (e.code !== 'ENOENT') log('清理隧道 token 文件失败') }
    }
  }

  async function launch() {
    if (!wanted || proc || status.state === 'starting') return
    const my = gen
    const b = bin()
    if (!b) return set({ state: 'missing', url: '', error: '' })
    const t = target()
    if (!t) return set({ state: 'error', url: '', error: 'gateway not running' })
    set({ state: 'starting', url: '', error: '' })
    if (await adopt(t, my)) return
    if (my !== gen) return
    await spawnFresh(b, t, my)
  }

  /** 上次的 cloudflared 还在、连的是同一个网关、地址对得上 → 接着用 */
  async function adopt(t, my) {
    const rec = readRec()
    if (!rec) return false
    let host = ''
    if (config().mode === 'quick' && rec.mode !== 'named' && rec.target === t && rec.url && ours(rec)) {
      const j = await metricsGet(rec.metrics, '/quicktunnel')
      host = (j && j.hostname) || ''
    }
    if (my !== gen) return true
    if (!host || `https://${host}` !== rec.url) {
      if (ours(rec)) { try { kill(rec.pid) } catch {} }
      dropRec()
      return false
    }
    proc = { pid: rec.pid, metrics: rec.metrics, target: rec.target }
    log(`接着用上次的隧道：${rec.url}（pid ${rec.pid}）`)
    waitReady(proc, my, rec.url, { adopted: true })
    return true
  }

  async function spawnFresh(b, t, my) {
    let metrics
    try { metrics = await pickPort() } catch (e) { if (my === gen) fail(e.message); return }
    if (my !== gen) return
    log(`启动隧道：${b} → ${t}`)
    // 用一个空配置：用户自己的 ~/.cloudflared/config.yml 不该影响快速隧道。
    // 放插件自己的数据目录（不放共享的临时目录，免得被别人预先放一个）；写不进去就不起
    const { mode, domain, token } = config()
    const named = mode === 'named'
    const cfg = configFile
    try {
      if (!cfg) throw new Error('no config file')
      fs.mkdirSync(path.dirname(cfg), { recursive: true, mode: 0o700 })
      fs.writeFileSync(cfg, '{}\n', { mode: 0o600 })
      if (named) {
        if (!domain || !token) throw new Error('named tunnel requires a domain and token')
        const tmp = `${tokenFile}.${randomUUID()}.tmp`
        try {
          fs.writeFileSync(tmp, token, { mode: 0o600, flag: 'wx' })
          fs.renameSync(tmp, tokenFile)
        } finally { try { fs.unlinkSync(tmp) } catch {} }
      }
    } catch (e) {
      return fail(`cannot write cloudflared config: ${e.message}`)
    }
    let out = 'ignore'
    if (logFile) { try { out = fs.openSync(logFile, 'w', 0o600) } catch {} }
    let c
    try {
      // --protocol http2：默认的 QUIC 走 UDP，碰上代理 / 公司网络常常很慢甚至不通，实测 HTTP/2 快好几倍
      // detached + 输出写文件：DSH 退出后它照样跑（输出要是接在管道上，DSH 一走它写日志就会被 SIGPIPE 打死）
      const args = ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--config', cfg, '--metrics', `127.0.0.1:${metrics}`]
      args.push(...(named ? ['run', '--token-file', tokenFile] : ['--url', t]))
      c = spawnImpl(b, args, {
        detached: !named,
        stdio: ['ignore', out, out],
        windowsHide: true,
      })
    } catch (e) {
      return fail(e.message)
    } finally {
      if (typeof out === 'number') { try { fs.closeSync(out) } catch {} }
    }
    if (c.unref) c.unref()
    const record = { pid: c.pid, metrics, target: t, ...(named ? { mode } : {}) }
    const p = { ...record, child: c }
    proc = p
    writeRec({ ...record, url: '' })
    c.on('error', (e) => gone(p, e.message))
    c.on('exit', (code) => gone(p, `cloudflared exited (${code})`))
    waitReady(p, my, named ? domain : '')
  }

  /** 等它从 Cloudflare 领到地址、至少连上一条线，才算开好（之前手机扫了也打不开） */
  function waitReady(p, my, known, { adopted = false } = {}) {
    let until = Date.now() + readyMs
    let url = known
    const step = async () => {
      poll = null
      if (my !== gen || proc !== p) return
      if (!url) {
        const j = await metricsGet(p.metrics, '/quicktunnel')
        if (/^[a-z0-9-]+\.trycloudflare\.com$/i.test(j?.hostname)) url = `https://${j.hostname}`
      }
      const ready = url && readyOf(await metricsGet(p.metrics, '/ready'))
      if (my !== gen || proc !== p) return
      if (ready) {
        backoff = 2000
        writeRec({ ...(readRec() || {}), pid: p.pid, metrics: p.metrics, target: target(), url, ...(p.mode ? { mode: p.mode } : {}) })
        set({ state: 'on', url, error: '' })
        log(`隧道地址：${url}`)
        return startWatch(p, my)
      }
      if (Date.now() > until) {
        // 已接管的快速隧道在离线期间暂停就绪超时，等恢复联网后重新连上，避免丢失原地址
        if (adopted && alive(p.pid) && !(await onlineCheck())) {
          if (my !== gen || proc !== p) return
          until = Date.now() + readyMs
        } else {
          return fail(lastError() || 'tunnel not ready')
        }
      }
      poll = setTimeout(step, pollMs)
      if (poll.unref) poll.unref()
    }
    step()
  }

  /** 开好之后：进程没了就重启；连续很久一条线都没连上（比如 Cloudflare 把隧道收回了）也重启 */
  function startWatch(p, my) {
    let misses = 0
    let checking = false
    watch = setInterval(async () => {
      if (my !== gen || proc !== p || checking) return
      if (!alive(p.pid)) return gone(p, 'cloudflared exited')
      checking = true
      try {
        const ok = readyOf(await metricsGet(p.metrics, '/ready'))
        if (my !== gen || proc !== p) return
        if (ok || !await onlineCheck()) { misses = 0; return }
        if (my !== gen || proc !== p) return
        misses++
      } catch { misses = 0; return } finally { checking = false }
      if (misses >= staleChecks) {
        log('隧道很久没连上 Cloudflare，重启')
        fail('tunnel lost connection')
      }
    }, watchMs)
    if (watch.unref) watch.unref()
  }

  function gone(p, msg) {
    if (proc !== p) return
    proc = null
    clearTimers()
    dropRec()
    if (wanted) fail(lastError() || msg)
    else set({ state: 'off', url: '', error: '' })
  }

  function fail(msg) {
    clearTimers()
    killAll()
    const token = config().token
    const error = (token ? String(msg).replaceAll(token, '[redacted]') : String(msg)).slice(0, 200)
    set({ state: 'error', url: '', error })
    log(`隧道出错：${error}；${Math.round(backoff / 1000)} 秒后重试`)
    if (!wanted || retry) return
    retry = setTimeout(() => { retry = null; launch() }, backoff)
    if (retry.unref) retry.unref()
    backoff = Math.min(backoff * 2, 60000)
  }

  function start() {
    if (wanted && (proc || status.state === 'starting')) return { ...status }
    wanted = true
    backoff = 2000
    launch()
    return { ...status }
  }

  /** 关掉：连上次留下的一起杀 */
  function stop() {
    wanted = false
    gen++
    if (retry) { clearTimeout(retry); retry = null }
    clearTimers()
    killAll()
    set({ state: 'off', url: '', error: '' })
  }

  /** DSH 要退出了：开好的隧道留着给下次接着用；没开好的照常杀掉。返回是否留下了 */
  function detach() {
    const keep = !!proc && proc.mode !== 'named' && status.state === 'on'
    if (!keep) { stop(); return false }
    wanted = false
    gen++
    if (retry) { clearTimeout(retry); retry = null }
    clearTimers()
    log(`DSH 退出，隧道留着下次接着用（pid ${proc.pid}）`)
    proc = null
    return true
  }

  return {
    start,
    stop,
    detach,
    get status() { return { ...status } },
    get wanted() { return wanted },
  }
}
