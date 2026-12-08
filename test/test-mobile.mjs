// 设置页背后的逻辑：打开手机访问就把外网备好（没 cloudflared 自动下），一个二维码 Wi-Fi 和流量都能扫
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import { createECDH, createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import { Readable } from 'node:stream'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../lib/store.js'
import { createMobile, keepTunnelOnDispose, oldCopyLoaded, apply, panelHandler, PANEL_ROUTE, PKG, OLD_PKG } from '../lib/index.js'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

async function setup({ installed = false, supported = true, overrides = {}, log, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-mobile-')) } = {}) {
  const store = createStore({ dir })
  if (!store.state.port) store.setState({ port: await freePort() })
  const calls = { start: 0, stop: 0, detach: 0, download: 0 }
  const tun = { state: 'off', url: '', error: '' }
  let finish = null
  let changed
  const deps = {
    createTunnel: ({ config, onChange }) => {
      changed = (url) => { Object.assign(tun, { state: 'on', url }); return onChange({ ...tun }) }
      return {
        start() { calls.start++; changed(config().mode === 'named' ? config().domain : 'https://some-words.trycloudflare.com') },
        stop() { calls.stop++; tun.state = 'off'; tun.url = '' },
        detach() { calls.detach++; tun.state = 'off'; return true },
        get status() { return { ...tun } },
        get wanted() { return tun.state !== 'off' },
      }
    },
    findCloudflared: () => (installed ? '/x/cloudflared' : null),
    assetFor: () => (supported ? { name: 'cloudflared-test', tgz: false } : null),
    downloadCloudflared: (binDir, { onProgress }) => {
      calls.download++
      onProgress({ got: 5, total: 10 })
      return new Promise((resolve, reject) => {
        finish = (err) => {
          if (err) return reject(err)
          installed = true
          resolve('/x/cloudflared')
        }
      })
    },
  }
  const mobile = createMobile({
    store, log,
    binDir: path.join(dir, 'bin'),
    address: () => '192.168.1.5',
    upstream: { port: () => 1, authUrl: () => undefined },
    deps: { ...deps, ...overrides },
  })
  const done = async () => {
    await mobile.stopAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return { dir, store, mobile, calls, changed: (url) => changed(url), finish: (e) => finish(e), done }
}

test('没有 cloudflared：打开手机访问就自动下载，下完自动起隧道，二维码换成外网的', async () => {
  const { mobile, calls, finish, done } = await setup()
  let s = await mobile.act({ action: 'enable', on: true })
  assert.equal(s.enabled, true)
  assert.equal(s.tunnel.on, true)
  assert.equal(s.tunnel.state, 'downloading')
  assert.deepEqual(s.tunnel.download, { got: 5, total: 10, error: '' })
  assert.equal(calls.download, 1)
  assert.equal(calls.start, 0)
  assert.ok(s.lan.qr, '准备期间先给局域网的码')
  assert.equal(s.tunnel.qr, null)

  finish()
  await tick()
  s = mobile.state()
  assert.equal(calls.start, 1)
  assert.equal(s.tunnel.state, 'on')
  assert.ok(s.tunnel.qr)
  assert.match(s.tunnel.url, /^https:\/\/some-words\.trycloudflare\.com\/#pair=/)
  await done()
})

test('已有 cloudflared：打开就起隧道；关掉「外网也能用」会记住，重开手机访问也只走局域网', async () => {
  const { store, mobile, calls, done } = await setup({ installed: true })
  let s = await mobile.act({ action: 'enable', on: true })
  assert.equal(calls.start, 1)
  assert.equal(calls.download, 0)
  assert.equal(s.tunnel.state, 'on')

  s = await mobile.act({ action: 'tunnel', on: false })
  assert.equal(s.tunnel.on, false)
  assert.equal(s.tunnel.state, 'off')
  assert.equal(store.state.lanOnly, true)

  await mobile.act({ action: 'enable', on: false })
  s = await mobile.act({ action: 'enable', on: true })
  assert.equal(s.tunnel.on, false)
  assert.equal(calls.start, 1, '只局域网时不起隧道')

  s = await mobile.act({ action: 'tunnel', on: true })
  assert.equal(store.state.lanOnly, false)
  assert.equal(calls.start, 2)
  assert.equal(s.tunnel.state, 'on')
  await done()
})

test('下载失败：显示错误、不自己反复下；点重试再下一次', async () => {
  const { mobile, calls, finish, done } = await setup()
  await mobile.act({ action: 'enable', on: true })
  finish(new Error('HTTP 503'))
  await tick()
  let s = mobile.state()
  assert.equal(s.tunnel.state, 'error')
  assert.equal(s.tunnel.error, 'HTTP 503')
  assert.equal(calls.download, 1)

  await mobile.act({ action: 'newCode' })
  assert.equal(calls.download, 1)

  s = await mobile.act({ action: 'download' })
  assert.equal(calls.download, 2)
  assert.equal(s.tunnel.state, 'downloading')
  finish()
  await tick()
  assert.equal(calls.start, 1)
  await done()
})

test('系统没有现成的 cloudflared：不下载，只给局域网的码', async () => {
  const { mobile, calls, done } = await setup({ supported: false })
  const s = await mobile.act({ action: 'enable', on: true })
  assert.equal(calls.download, 0)
  assert.equal(s.tunnel.supported, false)
  assert.ok(s.lan.qr)
  await done()
})

test('DSH 退出：手机访问开着就把隧道留着（下次接着用）；关着就收掉', async () => {
  const a = await setup({ installed: true })
  await a.mobile.act({ action: 'enable', on: true })
  await a.mobile.shutdown()
  assert.equal(a.calls.detach, 1)
  assert.equal(a.calls.stop, 0)

  // 下次启动：照样开、照样起隧道（真的隧道会认回上次那个）
  const b = await setup({ installed: true, dir: a.dir })
  await b.mobile.boot()
  assert.equal(b.calls.start, 1)
  assert.equal(b.calls.stop, 0)
  await b.mobile.act({ action: 'tunnel', on: false })
  await b.mobile.shutdown()
  assert.equal(b.calls.detach, 0, '只走局域网就不留')

  // 关掉手机访问后再启动：把可能留着的收掉
  await b.mobile.act({ action: 'enable', on: false })
  const c = await setup({ installed: true, dir: a.dir })
  await c.mobile.boot()
  assert.equal(c.calls.start, 0)
  assert.ok(c.calls.stop >= 1)
  await c.done()
})

test('设备列表带在线状态', async () => {
  const { store, mobile, done } = await setup({ installed: true })
  await mobile.act({ action: 'enable', on: true })
  const code = store.currentCode()
  store.pair(code.value, { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })
  const s = mobile.state()
  assert.equal(s.pkg, PKG, '设置页靠它认出应答的是新版还是旧版')
  assert.equal(s.devices.length, 1)
  assert.equal(s.devices[0].online, false)
  await done()
})

test('移除设备 / 全部移除：当前配对码一起作废', async () => {
  const { store, mobile, done } = await setup({ installed: true })
  await mobile.act({ action: 'enable', on: true })
  const code = store.currentCode().value
  const { device } = store.pair(code, {})
  const seen = store.currentCode().value // 手机可能看到过的码
  await mobile.act({ action: 'remove', id: device.id })
  assert.equal(store.pair(seen, {}), null)
  const seen2 = store.currentCode().value
  await mobile.act({ action: 'removeAll' })
  assert.equal(store.pair(seen2, {}), null)
  assert.equal(store.list().length, 0)
  await done()
})

const listening = (port) => new Promise((r) => { const c = net.connect(port, '127.0.0.1'); c.once('connect', () => { c.destroy(); r(true) }); c.once('error', () => r(false)) })

test('刚打开就又关掉：网关不留监听、隧道不会被重新拉起', async () => {
  for (const gap of [() => null, () => new Promise((r) => setImmediate(r))]) {
    const { store, mobile, calls, done } = await setup({ installed: true })
    const on = mobile.act({ action: 'enable', on: true })
    await gap()
    const off = mobile.act({ action: 'enable', on: false })
    await Promise.all([on, off])
    const s = mobile.state()
    assert.equal(s.enabled, false)
    assert.equal(s.running, false)
    assert.equal(await listening(store.state.port), false)
    assert.equal(mobile.tunnel.status.state, 'off', '关掉之后隧道没被重新拉起')
    assert.ok(calls.stop >= calls.start)
    await done()
  }
})

test('停用 / 卸载插件：隧道跟着关；DSH 退出才留着', async () => {
  const { mobile, calls, done } = await setup({ installed: true })
  await mobile.act({ action: 'enable', on: true })
  await mobile.shutdown({ keep: false })
  assert.equal(calls.detach, 0)
  assert.ok(calls.stop >= 1)
  await done()

  const UNLOADING = 5
  const ACTIVE = 2
  const rootSym = Symbol.for('cordis.root')
  const ctx = (rootState, uid, entry, useSymbol = false) => {
    const obj = { fiber: { uid, entry } }
    if (useSymbol) {
      obj[rootSym] = { fiber: { state: rootState } }
      // 真实 Cordis 4.2 Proxy：读 ctx.root 会直接抛错，验证代码先读 Symbol 绝不触碰 ctx.root
      Object.defineProperty(obj, 'root', { get() { throw new Error('cannot get property "root" without inject') } })
    } else {
      obj.root = { fiber: { state: rootState } }
    }
    return obj
  }
  assert.equal(keepTunnelOnDispose(ctx(UNLOADING, null)), true, 'DSH 退出：整棵树在拆')
  assert.equal(keepTunnelOnDispose(ctx(UNLOADING, null, undefined, true)), true, 'Cordis 4.2 symbol root 退出')
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null)), false, '只拆了这个插件、又不是 loader 起的')
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null, undefined, true)), false, 'Cordis 4.2 symbol root 卸载')
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, 7)), true, '插件只是重启')
  assert.equal(keepTunnelOnDispose({}), true, '看不出来就照旧留着')

  // 照 cordis-plugin-loader 的样子搭条目：entry.options 在所在分组的 data 里；entry.disabled 连上层一起算
  const loaderFiber = { entry: undefined }
  const entryOf = (options, data, parentEntry) => {
    const e = { options, parent: { data, ctx: { fiber: parentEntry ? { entry: parentEntry } : loaderFiber } } }
    Object.defineProperty(e, 'disabled', { get: () => !!options.disabled || !!(parentEntry && parentEntry.disabled) })
    return e
  }
  const rootData = [{ id: 'mobile', name: 'dsh-mobile' }]
  const entry = entryOf(rootData[0], rootData)
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null, entry)), true, '条目还在、没停用：HMR 换代码')
  rootData[0].disabled = true
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null, entry)), false, '停用')
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null, entryOf({ id: 'mobile' }, []))), false, '卸载：配置里没这条了')
  const groupData = [{ id: 'g', group: true }]
  const group = entryOf(groupData[0], groupData)
  const inner = [{ id: 'mobile' }]
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null, entryOf(inner[0], inner, group))), true, '分组里的条目还在')
  groupData.length = 0
  assert.equal(keepTunnelOnDispose(ctx(ACTIVE, null, entryOf(inner[0], inner, group))), false, '整个分组被删了')
})

test('插件刚启动就被停用：启动流程收尾时不会再把隧道拉起来', async () => {
  const { store, mobile, calls, done } = await setup({ installed: true })
  store.setState({ enabled: true, tunnel: true })
  const booting = mobile.boot() // DSH 的 effect 里不 await
  await mobile.shutdown({ keep: false })
  await booting
  await tick(20)
  assert.equal(mobile.tunnel.status.state, 'off', '隧道没被重新拉起')
  assert.equal(calls.start, 0)
  assert.equal(mobile.gateway.running, false)
  await done()
})

test('改名后：旧版 dsh-mobile 还装着、启用着，新版整个让开', () => {
  assert.equal(PKG, '@orderg-x/dsh-mobile')
  assert.equal(OLD_PKG, 'dsh-mobile')
  const ctxOf = (data) => ({ fiber: { entry: { parent: { data } } } })
  const mine = { id: 'orderg-x-mobile', name: PKG }
  assert.equal(oldCopyLoaded(ctxOf([mine])), false, '只有新版')
  assert.equal(oldCopyLoaded(ctxOf([{ id: 'mobile', name: OLD_PKG }, mine])), true, '旧版也在')
  assert.equal(oldCopyLoaded(ctxOf([{ id: 'mobile', name: OLD_PKG, disabled: true }, mine])), false, '旧版已停用')
  assert.equal(oldCopyLoaded(ctxOf(undefined)), false, '看不到分组配置')
  assert.equal(oldCopyLoaded({}), false)
  assert.equal(oldCopyLoaded(undefined), false)

  // 让开 = 不起网关、不挂路由：apply 一个 effect 都不注册
  let effects = 0
  const warned = []
  const ctx = { ...ctxOf([{ id: 'mobile', name: OLD_PKG }, mine]), effect: () => { effects++ }, logger: { warn: (m) => warned.push(m) } }
  apply(ctx)
  assert.equal(effects, 0)
  assert.equal(warned.length, 1)
})

async function callPanel(handler, { body, peer, path = PANEL_ROUTE, host = 'localhost', ip = '127.0.0.1' } = {}) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method: body ? 'POST' : 'GET', url: path, headers: { host, 'content-type': 'application/json' }, socket: { remoteAddress: ip },
  })
  let status, value
  await handler(req, { writeHead(code) { status = code }, end(data) { value = JSON.parse(data) } }, peer)
  return { status, value }
}

test('四种模式、旧状态迁移、Token 保存与清除、完整及摘要面板契约', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-mode-'))
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ enabled: false, tunnel: false, lanOnly: true, port: 0 }))
  const { mobile, calls, store, done } = await setup({ installed: true, dir })
  t.after(done)
  const handler = panelHandler({ mobile, connection: () => undefined, origin: () => 'http://localhost' })
  const token = 'never-return-this-example-token-9876'
  let state = (await callPanel(handler)).value
  assert.equal(state.tunnel.mode, 'lan')
  assert.equal(state.wake.mode, 'running')
  const post = async (body) => {
    const response = await callPanel(handler, { body })
    assert.equal(response.status, 200)
    assert.ok(!JSON.stringify(response.value).includes(token))
    return response.value
  }
  await post({ action: 'enable', on: true })
  assert.equal(calls.start, 0)
  state = await post({ action: 'tunnelConfig', mode: 'named', domain: 'https://DSH.Example.org:443/test?q=1', token })
  assert.deepEqual([state.tunnel.mode, state.tunnel.base, state.tunnel.domain, state.tunnel.hasToken, state.tunnel.tokenHint],
    ['named', 'https://dsh.example.org', 'https://dsh.example.org', true, '…9876'])
  const f = path.join(dir, 'state.json')
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).tunnelToken, token)
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600)
  assert.deepEqual(Object.keys(state.tunnel).sort(), ['on', 'mode', 'state', 'base', 'url', 'qr', 'error', 'installed', 'supported', 'download',
    'domain', 'hasToken', 'tokenHint', 'customUrl', 'target', 'portWarning'].sort())
  assert.equal(state.tunnel.target, `http://127.0.0.1:${state.port}`)
  const pushUrl = 'https://ntfy.sh/private-topic'
  await post({ action: 'push', url: pushUrl })
  // 摘要轮询不主动签发新配对码：先清空配对码，?summary=1 后 codeExpires 仍为 0
  store.resetCode()
  const summaryNoCode = (await callPanel(handler, { path: PANEL_ROUTE + '?summary=1' })).value
  assert.equal(summaryNoCode.codeExpires, 0)
  assert.equal(store.peekCode(), null)
  const full = (await callPanel(handler)).value
  assert.ok(full.lan.qr && full.tunnel.qr && full.lan.url && full.tunnel.url)
  const summary = (await callPanel(handler, { path: PANEL_ROUTE + '?summary=1' })).value
  assert.ok(!JSON.stringify(full).includes(token))
  assert.ok(!JSON.stringify(summary).includes(token))
  assert.deepEqual(summary, { ...full, lan: { ...full.lan, url: '', qr: null }, tunnel: { ...full.tunnel, url: '', qr: null }, push: { ...full.push, url: '' } })
  assert.ok(!JSON.stringify(summary).includes(store.currentCode().value))
  assert.ok(!JSON.stringify(summary).includes(pushUrl))
  assert.ok((await post({ action: 'tunnelConfig', mode: 'custom', customUrl: 'http://bad/' })).actionError)
  assert.ok((await post({ action: 'tunnelConfig', mode: 'named', domain: 'https://user:password@bad' })).actionError)
  assert.equal(store.state.tunnelMode, 'named')
  state = await post({ action: 'tunnelConfig', mode: 'named', domain: 'https://dsh.example.org', token: '' })
  assert.equal(state.tunnel.hasToken, true)
  assert.equal(calls.start, 1)
  state = await post({ action: 'tunnelConfig', mode: 'named', clearToken: true })
  assert.equal(state.tunnel.hasToken, false)
  assert.equal(state.tunnel.state, 'error')
  assert.equal(store.state.tunnelToken, '')
  state = await post({ action: 'tunnelConfig', mode: 'custom', customUrl: 'https://custom.example.org/path/' })
  assert.equal(state.tunnel.base, 'https://custom.example.org')
  assert.equal(state.tunnel.state, 'on')
  assert.equal(calls.start, 1)
  state = await post({ action: 'tunnelConfig', mode: 'quick' })
  assert.equal(state.tunnel.mode, 'quick')
  assert.equal(calls.start, 2)
  const kicked = []
  const origKick = mobile.gateway.kick
  mobile.gateway.kick = (id) => { kicked.push(id); return origKick(id) }
  const ext = store.pair(store.currentCode().value, { via: 'tunnel', host: 'custom.example.org' }).device
  const localDev = store.pair(store.currentCode().value, { via: 'lan', host: '192.168.1.5' }).device
  state = await post({ action: 'tunnel', on: false })
  assert.equal(state.tunnel.mode, 'lan')
  assert.equal(state.tunnel.base, '')
  assert.deepEqual(kicked, [ext.id], '切到仅 Wi-Fi 时立刻踢掉已有外网连接，不动局域网设备')
  assert.ok(store.list().some((d) => d.id === localDev.id))
  // 切回 lan 后，只透传保存过的外网 Host（不带 X-Forwarded-Proto）的自有反代依然必须被 403 拒绝配对
  const lanPairBlocked = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: state.port, method: 'POST', path: '/__dshm/pair',
      headers: { host: 'custom.example.org', origin: 'https://custom.example.org', 'content-type': 'application/json' },
    }, (res) => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end(JSON.stringify({ code: store.currentCode().value }))
  })
  assert.equal(lanPairBlocked, 403)
  assert.equal(calls.download, 0)
})

test('固定模式遇到端口占用暂停命名隧道与外网链接，退出不 detach，原目标端口可在重启复用', async (t) => {
  const { mobile, store, calls, done } = await setup({ installed: true })
  t.after(done)
  const preferred = store.state.port
  const occupied = net.createServer().listen(preferred, '0.0.0.0')
  await once(occupied, 'listening')
  t.after(() => occupied.close())
  for (const mode of ['custom', 'named']) {
    await mobile.act({ action: 'tunnelConfig', mode, domain: 'https://named.test', customUrl: 'https://custom.test', token: 'sample' })
    const state = await mobile.act({ action: 'enable', on: true })
    assert.notEqual(state.port, preferred)
    assert.equal(store.state.port, preferred)
    assert.match(state.tunnel.portWarning, new RegExp(`${preferred}.*${state.port}`))
    assert.equal(state.tunnel.state, 'error', `${mode} 端口冲突时不发外网链接`)
    assert.equal(state.tunnel.url, '')
    assert.equal(state.tunnel.qr, null)
    if (mode === 'custom') await mobile.act({ action: 'enable', on: false })
  }
  assert.equal(calls.start, 0, '端口冲突时绝不启动 named 隧道以免暴露占用旧端口的服务')
  await mobile.shutdown({ keep: true })
  assert.equal(calls.detach, 0)
})

test('换 quick 域名只移除旧 quick 设备并通知一次，固定域名切换不会清设备', async (t) => {
  const { mobile, store, changed, done } = await setup({ installed: true })
  t.after(done)
  const events = []
  mobile.pusher.event = (...args) => events.push(args)
  const named = store.pair(store.currentCode().value, { via: 'tunnel', host: 'named.example.org' }).device
  const old = store.pair(store.currentCode().value, { via: 'tunnel', host: 'old.trycloudflare.com' }).device
  await mobile.act({ action: 'tunnelConfig', mode: 'named', domain: 'https://named.test', token: 'example' })
  await mobile.act({ action: 'enable', on: true })
  assert.equal(store.list().length, 2)
  await mobile.act({ action: 'tunnelConfig', mode: 'custom', customUrl: 'https://custom.test' })
  assert.equal(store.list().length, 2)
  assert.deepEqual(events, [])
  await mobile.act({ action: 'tunnelConfig', mode: 'quick' })
  assert.ok(!store.list().some((d) => d.id === old.id))
  assert.ok(store.list().some((d) => d.id === named.id))
  changed('https://some-words.trycloudflare.com')
  assert.deepEqual(events, [['tunnelChanged']])
})

test('设备名称折叠控制字符、按 Unicode 字符截断并持久化', async (t) => {
  const { mobile, store, dir, done } = await setup()
  t.after(done)
  const { device } = store.pair(store.currentCode().value)
  const rename = (name) => mobile.act({ action: 'rename', id: device.id, name })
  const s = await rename('  手机\u0000\n\t  一号  ')
  assert.equal(s.devices[0].name, '手机 一号')
  assert.equal(createStore({ dir }).list()[0].name, '手机 一号')
  await assert.rejects(rename(' \u0007 '), /名称/)
  await rename('📱'.repeat(45))
  assert.equal(store.list()[0].name, '📱'.repeat(40))
})

test('撤销先从内存删除并踢下线，再写盘；磁盘出错返回 actionError，恢复后可补写', async (t) => {
  const { mobile, store, dir, done } = await setup()
  t.after(done)
  const handler = panelHandler({ mobile, connection: () => undefined, origin: () => '' })
  const tmpFile = path.join(dir, `devices.json.${process.pid}.tmp`)
  for (const action of ['remove', 'removeAll']) {
    const { device, cookie } = store.pair(store.currentCode().value)
    let kicked = false
    mobile.gateway[action === 'remove' ? 'kick' : 'kickAll'] = () => {
      assert.equal(store.check(cookie), null)
      assert.equal(createStore({ dir }).list().length, 1, '断连接时尚未写盘')
      kicked = true
    }
    fs.mkdirSync(tmpFile)
    const response = await callPanel(handler, { body: { action, id: device.id } })
    assert.equal(response.status, 200)
    assert.match(response.value.actionError, /EISDIR|EPERM|EACCES/)
    assert.equal(kicked, true)
    assert.equal(store.check(cookie), null)
    fs.rmdirSync(tmpFile)
    store.flush()
    assert.deepEqual(createStore({ dir }).list(), [])
  }
})

test('面板仅允许 owner，现代连接缺 peer 拒绝；旧连接继续调用 requestRejection', async () => {
  const mobile = { state: () => ({ ok: true }) }
  let c = { authentication: { register() {} } }, checked = 0
  const handler = panelHandler({ mobile, connection: () => c, origin: () => 'http://localhost' })
  assert.equal((await callPanel(handler)).status, 403)
  assert.equal((await callPanel(handler, { peer: { principal: { kind: 'viewer' } } })).status, 403)
  assert.equal((await callPanel(handler, { peer: { principal: { kind: 'owner' } } })).status, 200)
  c = { requestRejection: () => { checked++; return 401 } }
  assert.equal((await callPanel(handler)).status, 401)
  assert.equal((await callPanel(handler, { peer: { principal: { kind: 'viewer' } } })).status, 403)
  assert.equal(checked, 1)
  c = undefined
  assert.equal((await callPanel(handler, { ip: '192.168.1.2' })).status, 403)
  assert.equal((await callPanel(handler, { host: 'external.test' })).status, 403)
  assert.equal((await callPanel(handler)).status, 200)
})

test('apply 支持延迟挂载的两代连接，真实 HTTP 和 WS 均使用网关的认证，重载撤回旧授权', async (t) => {
  for (const generation of ['0.2.2', '0.2.3-alpha.3', 'browserPeer fallback']) await t.test(generation, async (t) => {
    const modern = generation !== '0.2.2'
    const sharedPeer = generation === 'browserPeer fallback'
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-auth-'))
    const oldHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const dir = path.join(home, 'dsh-mobile')
    createStore({ dir }).setState({ port: await freePort(), lanOnly: true, tunnelMode: 'lan' })
    const owner = { principal: { kind: 'owner' } }
    const cleanups = [], mounts = new Map(), seen = []
    let conn, peer, provider, route, minted = 0, withdrawn = 0
    const effect = (fn) => { const dispose = fn(); if (dispose) cleanups.push(dispose) }
    const authenticated = (req) => modern ? peer && provider?.authenticate(req) === peer : req.headers.cookie === 'dsh-auth-legacy=good'
    const dsh = http.createServer((req, res) => {
      if (req.url === '/?token=legacy') {
        minted++
        res.writeHead(303, { 'set-cookie': 'dsh-auth-legacy=good' })
        return res.end()
      }
      seen.push(req.headers)
      res.writeHead(authenticated(req) ? 200 : 401)
      res.end()
    })
    dsh.on('upgrade', (req, socket) => {
      seen.push(req.headers)
      socket.end(authenticated(req) ? 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n' : 'HTTP/1.1 401 Unauthorized\r\n\r\n')
    })
    dsh.listen(0, '127.0.0.1')
    await once(dsh, 'listening')
    const ctx = {
      effect,
      get: (k) => (k === 'connection' ? conn : undefined),
      inject(names, mount) { mounts.set(names.join(','), mount) },
      webServer: { port: dsh.address().port, register(r) { route = r; return () => {} }, getOrigin: () => 'http://localhost' },
    }
    t.after(async () => {
      for (const cleanup of cleanups.reverse()) await cleanup()
      dsh.closeAllConnections()
      await new Promise((r) => dsh.close(r))
      if (oldHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = oldHome
      fs.rmSync(home, { recursive: true, force: true })
    })
    apply(ctx)
    assert.equal(route.auth, 'required')
    assert.equal(route.path, PANEL_ROUTE)
    let authService
    if (modern) {
      authService = { register(p) { provider = p; return () => { withdrawn++; provider = undefined } } }
      conn = {
        createPeer(opts) {
          assert.deepEqual(opts, { principal: { kind: 'owner' } })
          const ctl = new AbortController()
          peer = { ...opts, signal: ctl.signal, dispose: () => ctl.abort() }
          return peer
        },
        // 模拟 Cordis 严格注入检查：只 inject ['connection'] 时读 connection.authentication 必须抛错
        get authentication() { throw new Error('cannot get property "connection.authentication" without inject') },
      }
      if (sharedPeer) {
        conn.browserPeer = conn.createPeer({ principal: { kind: 'owner' } })
        delete conn.createPeer
      }
    } else {
      conn = { authenticatedUrl: (base) => base + '/?token=legacy', requestRejection: () => undefined }
    }
    let disposeAuth
    const mount = () => {
      mounts.get('connection')({ connection: conn, effect(fn) { const d = fn(); if (d) cleanups.push(d) } })
      if (modern) {
        mounts.get('connection,connection.authentication')({
          connection: conn,
          'connection.authentication': authService,
          effect(fn) { disposeAuth = fn(); if (disposeAuth) cleanups.push(disposeAuth) },
        })
      }
    }
    mount()
    const { value: s } = await callPanel(route.handler, { body: { action: 'enable', on: true }, peer: modern ? owner : undefined })
    const base = 'http://127.0.0.1:' + s.port
    const code = new URL(s.lan.url).hash.slice(6)
    const pair = await fetch(base + '/__dshm/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })
    assert.equal(pair.status, 200)
    const cookie = pair.headers.get('set-cookie').split(';')[0]
    await pair.text()
    const headers = { cookie, 'x-dsh-mobile-auth': 'phone-supplied' }
    const api = () => fetch(base + '/api/hello', { headers })
    assert.equal((await api()).status, 200)
    const ws = net.connect(s.port, '127.0.0.1')
    await once(ws, 'connect')
    ws.write(`GET /api/ws HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${cookie}\r\nx-dsh-mobile-auth: phone-supplied\r\n\r\n`)
    const [reply] = await once(ws, 'data')
    assert.match(reply.toString(), /101 Switching Protocols/)
    ws.destroy()
    assert.equal(seen.length, 2)
    assert.equal((await fetch(base + PANEL_ROUTE, { headers })).status, 403)
    if (!modern) {
      assert.equal(minted, 1)
      for (const h of seen) assert.equal(h['x-dsh-mobile-auth'], undefined)
      return
    }
    assert.equal(minted, 0)
    const secret = seen[0]['x-dsh-mobile-auth']
    assert.match(secret, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(seen[1]['x-dsh-mobile-auth'], secret)
    const captured = provider
    for (const h of [new Headers({ 'X-Dsh-Mobile-Auth': secret }), { 'X-Dsh-Mobile-Auth': secret }]) {
      assert.equal(captured.authenticate({ url: '/api', headers: h }), peer)
      assert.equal(captured.authenticate({ url: 'http://x/', headers: h }), peer)
      for (const url of ['/dsh-mobile', PANEL_ROUTE, '/dsh-mobile/other', 'http://localhost/dsh-mobile/panel?summary=1', '//dsh-mobile/panel', '/%64sh-mobile/panel', '/dsh-mobile%2fpanel']) {
        assert.equal(captured.authenticate({ url, headers: h }), undefined)
      }
    }
    assert.equal(captured.authenticate({ url: '/api', headers: { 'x-dsh-mobile-auth': 'x'.repeat(secret.length) } }), undefined)
    cleanups.splice(cleanups.indexOf(disposeAuth), 1)
    await disposeAuth()
    assert.equal(withdrawn, 1)
    assert.equal(peer.signal.aborted, !sharedPeer)
    assert.equal(captured.authenticate({ url: '/api', headers: seen[0] }), undefined)
    assert.equal((await api()).status, 401)
    assert.equal(seen.at(-1)['x-dsh-mobile-auth'], undefined)
    mount()
    assert.equal((await api()).status, 200)
    assert.notEqual(seen.at(-1)['x-dsh-mobile-auth'], secret)
  })
})

function tempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-sub-store-'))
  let at = 1000000
  const store = createStore({ dir, now: () => at })
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { store, dir, advance(ms = 1) { at += ms } }
}

test('交接码按设备换新、120 秒到期、五次连续失败作废，撤销设备连带作废', (t) => {
  const { store, advance, dir } = tempStore(t)
  const meta = { via: 'tunnel', host: 'phone.example' }
  const { device } = store.pair(store.currentCode().value, meta)
  const issue = () => store.createHandoff(device.id, { host: meta.host, channel: meta.via })
  const first = issue(), second = issue()
  assert.match(second.code, /^\d{6}$/)
  assert.notEqual(first.code, second.code)
  assert.equal(second.expires, 1120000)
  assert.equal(store.redeemHandoff(first.code, meta), null)
  const wrong = second.code === '000000' ? '000001' : '000000'
  for (let i = 0; i < 4; i++) assert.equal(store.redeemHandoff(wrong, meta), null)
  assert.equal(store.redeemHandoff(second.code, meta), null)
  const expires = issue()
  assert.equal(createStore({ dir }).redeemHandoff(expires.code, meta), null)
  advance(120000)
  assert.equal(store.redeemHandoff(expires.code, meta), null)
  const last = issue()
  store.remove(device.id)
  assert.equal(store.redeemHandoff(last.code, meta), null)
})

test('订阅上限按创建时间淘汰，每设备 3 条、全局 40 条、同 endpoint 改绑且持久化', (t) => {
  const { store, dir, advance } = tempStore(t)
  const devices = Array.from({ length: 15 }, () => store.pair(store.currentCode().value).device)
  function add(deviceId, key) {
    advance()
    return store.upsertSub({ deviceId, endpoint: 'https://fcm.googleapis.com/' + key })
  }
  for (let i = 0; i < 4; i++) add(devices[0].id, 'a' + i)
  assert.deepEqual(store.subsForDevice(devices[0].id).map((s) => s.endpoint.slice(-2)), ['a1', 'a2', 'a3'])
  for (let i = 1; i < 14; i++) for (let j = 0; j < 3; j++) add(devices[i].id, i + '-' + j)
  assert.equal(store.listSubs().length, 40)
  assert.deepEqual(store.subsForDevice(devices[0].id).map((s) => s.endpoint.slice(-2)), ['a3'])
  const row = add(devices[14].id, 'a3')
  assert.equal(row.id, createHash('sha256').update(row.endpoint).digest('hex').slice(0, 16))
  assert.deepEqual(store.subsForDevice(devices[0].id), [])
  assert.equal(store.listSubs().length, 40)
  const file = path.join(dir, 'push-subs.json')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(createStore({ dir }).listSubs(), store.listSubs())
})

test('remove/removeAll/pruneHosts/pair(eviction) 先清内存订阅和交接码，写盘失败可补写', (t) => {
  for (const action of ['remove', 'removeAll', 'pruneHosts', 'evict', 'handoff-evict']) {
    const { store, dir, advance } = tempStore(t)
    const meta = { via: 'tunnel', host: 'old.trycloudflare.com' }
    const { device, cookie } = store.pair(store.currentCode().value, meta)
    const handoff = store.createHandoff(device.id, { host: meta.host, channel: 'tunnel' })
    const sub = store.upsertSub({ deviceId: device.id, host: meta.host, endpoint: 'https://fcm.googleapis.com/revoked' })
    advance()
    const next = () => store.pair(store.currentCode().value, { ...meta, host: 'other.trycloudflare.com' })
    let other = next()
    const keep = store.upsertSub({ deviceId: other.device.id, endpoint: 'https://fcm.googleapis.com/keep' })
    if (action.endsWith('evict')) for (let i = 0; i < 18; i++) other = next()
    const blocker = path.join(dir, 'push-subs.json.' + process.pid + '.tmp')
    fs.mkdirSync(blocker)
    let calls = 0
    const kicked = () => {
      calls++
      assert.equal(store.check(cookie, meta), null)
      assert.ok(!store.listSubs().includes(sub))
    }
    assert.throws(() => {
      if (action === 'remove') store.remove(device.id, kicked)
      else if (action === 'removeAll') store.removeAll(kicked)
      else if (action === 'pruneHosts') store.pruneHosts((h) => h === meta.host, kicked)
      else if (action === 'evict') store.pair(store.currentCode().value, { ...meta, onEvict: kicked })
      else {
        const code = store.createHandoff(other.device.id, { host: other.device.host, channel: 'tunnel' }).code
        store.redeemHandoff(code, { ...meta, host: other.device.host, onEvict: kicked })
      }
    }, /EISDIR|EPERM|EACCES/)
    assert.equal(calls, 1)
    assert.equal(store.redeemHandoff(handoff.code, meta), null)
    assert.equal(store.listSubs().some((s) => s.id === keep.id), action !== 'removeAll')
    fs.rmdirSync(blocker)
    store.flush()
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'push-subs.json'))), store.listSubs())
    assert.deepEqual(createStore({ dir }).list(), store.list())
  }
})

function subscription(label) {
  const receiver = createECDH('prime256v1')
  receiver.generateKeys()
  return { endpoint: 'https://fcm.googleapis.com/' + label,
    keys: { p256dh: receiver.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }
}

function deviceApi(port, host) {
  return (name, { cookie, urlHost = host, body, method } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method: method ?? (body ? 'POST' : 'GET'), path: '/__dshm/' + name,
      headers: { host: urlHost, 'content-type': 'application/json', ...(cookie && { cookie }) } }, (res) => {
      const chunks = []
      res.on('data', (b) => chunks.push(b))
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks)), cookie: res.headers['set-cookie']?.[0].split(';')[0] }))
    })
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
  })
}

test('手机 HTTP 与桌面动作：仅当前 HTTPS 可订阅、测试仅本设备、两种 10 秒限流、摘要脱敏', async (t) => {
  let at = 100
  const deliveries = []
  const { store, mobile, done } = await setup({ installed: true, overrides: { now: () => at,
    fetch: async (url) => { deliveries.push(url); return new Response(null, { status: 201 }) } } })
  t.after(done)
  await mobile.act({ action: 'tunnelConfig', mode: 'custom', customUrl: 'https://phone.example' })
  assert.equal(mobile.state().webpush.reason, 'tunnel-off')
  const state = await mobile.act({ action: 'enable', on: true })
  const host = 'phone.example'
  const endpoint = deviceApi(state.port, host)
  const register = async (urlHost) => (await endpoint('pair', { urlHost, body: { code: store.currentCode().value } })).cookie
  const cookie = await register(host), second = await register(host)
  const local = { urlHost: 'localhost', cookie: await register('localhost') }
  const raw = subscription('phone')
  const other = subscription('other')
  assert.equal((await endpoint('me', local)).json.push.available, false)
  assert.deepEqual((await endpoint('push/subscribe', { ...local, body: { subscription: raw } })).json, { error: 'https' })
  assert.equal((await endpoint('push/subscribe', { ...local, body: {} })).status, 403)
  const me = (await endpoint('me', { cookie })).json
  assert.deepEqual(me.push, { available: true, reason: '', publicKey: me.push.publicKey, subscribed: false, count: 0, tunnelMode: 'custom' })
  assert.equal(Buffer.from(me.push.publicKey, 'base64url').length, 65)
  assert.equal((await endpoint('push/subscribe', { cookie, body: { subscription: {} } })).status, 400)
  const saved = await endpoint('push/subscribe', { cookie, body: { subscription: raw, lang: 'zh', standalone: true } })
  assert.equal(saved.status, 200)
  assert.equal((await endpoint('me', { cookie })).json.push.subscribed, true)
  await endpoint('push/subscribe', { cookie: second, body: { subscription: other } })
  assert.equal((await endpoint('push/test', { cookie, body: {} })).status, 200)
  assert.deepEqual(deliveries, [raw.endpoint])
  assert.deepEqual((await endpoint('push/test', { cookie, body: {} })).json, { error: 'rate' })
  assert.equal((await endpoint('push/test', { cookie, body: {} })).status, 429)
  assert.match((await endpoint('handoff', { cookie, body: {} })).json.code, /^\d{6}$/)
  assert.equal((await endpoint('handoff', { cookie, body: {} })).status, 429)
  at += 10000
  assert.equal((await endpoint('push/test', { cookie, body: {} })).status, 200)
  const full = mobile.state(), summary = mobile.state({ summary: true })
  assert.equal(full.webpush.count, 2)
  assert.deepEqual(summary.webpush.subs, [])
  assert.equal(summary.webpush.count, 2)
  assert.equal(full.devices.find((d) => d.id === me.device.id).push, 1)
  for (const value of [raw.endpoint, raw.keys.auth, raw.keys.p256dh, other.endpoint]) assert.ok(!JSON.stringify([full, summary, saved]).includes(value))
  const desktop = await mobile.act({ action: 'pushTest', channel: 'webpush' })
  assert.equal(desktop.webpush.last.sent, 2)
  assert.equal((await endpoint('push/unsubscribe', { cookie, body: { endpoint: other.endpoint } })).json.removed, 0)
  const removed = await mobile.act({ action: 'webpushRemove', id: saved.json.id })
  assert.equal(removed.webpush.count, 1)
  assert.equal((await endpoint('me', { cookie })).json.push.subscribed, false)
  for (const fields of [{ previousEndpoint: raw.endpoint }, {}, { previousEndpoint: other.endpoint }]) {
    const renewal = await endpoint('push/subscribe', { cookie, body: { subscription: raw, renew: true, ...fields } })
    assert.deepEqual([renewal.status, renewal.json], [410, { error: 'revoked' }])
  }
  assert.equal(mobile.state().webpush.count, 1)
  assert.equal((await endpoint('push/unsubscribe', { cookie: second, body: {} })).json.removed, 1)
  assert.equal((await mobile.act({ action: 'tunnel', on: false })).webpush.reason, 'lan')
})

test('切换外网模式只投递到当前模式的域名，局域网或关闭网关时不投递', async (t) => {
  const sent = []
  const { store, mobile, done } = await setup({ installed: true, overrides: { fetch: async (url) => {
    sent.push(url)
    return new Response(null, { status: 201 })
  } } })
  t.after(done)
  const config = (mode) => mobile.act({ action: 'tunnelConfig', mode, domain: 'https://named.example',
    token: 'example', customUrl: 'https://custom.example' })
  const { tunnel } = await mobile.act({ action: 'enable', on: true })
  const hosts = { quick: new URL(tunnel.base).host, named: 'named.example', custom: 'custom.example' }
  for (const [mode, host] of Object.entries(hosts)) {
    const { device } = store.pair(store.currentCode().value, { via: 'tunnel', host })
    const sub = subscription(mode)
    store.upsertSub({ deviceId: device.id, host, endpoint: sub.endpoint, ...sub.keys })
  }
  for (const mode of ['custom', 'named', 'quick', 'lan']) {
    await config(mode)
    assert.equal(await mobile.pusher.event('done', { session: mode }), mode !== 'lan')
    assert.deepEqual(sent.splice(0), mode === 'lan' ? [] : ['https://fcm.googleapis.com/' + mode])
  }
  await config('custom')
  await mobile.act({ action: 'enable', on: false })
  assert.equal(await mobile.pusher.event('done', { session: 'off' }), false)
  assert.deepEqual(sent, [])
})

test('面板与摘要保留订阅总数，有效设备去重，每台设备仅计算有效订阅', async (t) => {
  const { store, mobile, done } = await setup({ installed: true })
  t.after(done)
  const { tunnel } = await mobile.act({ action: 'enable', on: true })
  const host = new URL(tunnel.base).host
  const pair = () => store.pair(store.currentCode().value, { via: 'tunnel', host }).device
  const first = pair(), second = pair(), empty = pair()
  for (const [dev, label, stale] of [[first, 'a', false], [first, 'b', false], [first, 'c', true], [second, 'd', true]]) {
    const sub = subscription(label)
    const { id } = store.upsertSub({ deviceId: dev.id, host, endpoint: sub.endpoint, ...sub.keys })
    if (stale) store.updateSub(id, { stale })
  }
  for (const summary of [false, true]) {
    const { webpush, devices } = mobile.state({ summary })
    assert.deepEqual([webpush.count, webpush.activeCount, webpush.deviceCount], [4, 2, 1])
    assert.equal(webpush.subs.length, summary ? 0 : 4)
    const counts = new Map(devices.map((d) => [d.id, d.push]))
    assert.deepEqual([counts.get(first.id), counts.get(second.id), counts.get(empty.id)], [2, 0, 0])
  }
})

test('签名文件不可读时面板、摘要与手机接口报告 unavailable，文件恢复后可再次订阅', async (t) => {
  const logs = []
  const { dir, store, mobile, done } = await setup({ installed: true, log: (line) => logs.push(line) })
  t.after(done)
  const file = path.join(dir, 'vapid.json')
  fs.mkdirSync(file)
  const host = 'phone.example'
  await mobile.act({ action: 'tunnelConfig', mode: 'custom', customUrl: 'https://' + host })
  const { port } = await mobile.act({ action: 'enable', on: true })
  const handler = panelHandler({ mobile, connection: () => undefined, origin: () => 'http://localhost' })
  for (const path of [PANEL_ROUTE, PANEL_ROUTE + '?summary=1']) {
    const { status, value } = await callPanel(handler, { path })
    assert.deepEqual([status, value.webpush.available, value.webpush.reason], [200, false, 'unavailable'])
  }
  const api = deviceApi(port, host)
  const { cookie } = await api('pair', { body: { code: store.currentCode().value } })
  const me = await api('me', { cookie })
  assert.deepEqual([me.status, me.json.push.available, me.json.push.reason, me.json.push.publicKey], [200, false, 'unavailable', ''])
  const body = { subscription: subscription('key-recovery') }
  const failed = await api('push/subscribe', { cookie, body })
  assert.deepEqual([failed.status, failed.json], [503, { error: 'unavailable' }])
  assert.deepEqual(store.listSubs(), [])
  assert.equal(logs.filter((line) => line.includes('signing key unavailable')).length, 1)
  fs.rmdirSync(file)
  assert.equal((await api('push/subscribe', { cookie, body })).status, 200)
  assert.equal((await api('me', { cookie })).json.push.available, true)
  assert.equal(mobile.state().webpush.deviceCount, 1)
})

test('quick 隧道变更回调吸收并记录解析和异步通知错误', async (t) => {
  const logs = []
  const { store, mobile, changed, done } = await setup({ installed: true, log: (line) => logs.push(line) })
  t.after(done)
  const { tunnel } = await mobile.act({ action: 'enable', on: true })
  await changed('invalid')
  assert.ok(logs.some((line) => line.includes('处理外网地址变更失败')))
  const host = new URL(tunnel.base).host
  store.pair(store.currentCode().value, { via: 'tunnel', host })
  mobile.pusher.event = async () => { throw new Error('test notification failure') }
  await changed('https://second.trycloudflare.com')
  assert.ok(logs.some((line) => line.includes('test notification failure')))
  assert.deepEqual(store.list(), [])
})

test('quick 隧道换址：向旧订阅发最后通知，收到结果后撤销设备；域名再次变动不删恢复的主机', async (t) => {
  const gate = Promise.withResolvers()
  let fetches = 0
  const { store, mobile, changed, done } = await setup({ installed: true, overrides: { fetch: async () => {
    fetches++
    assert.ok(store.subsForDevice(device.id).length)
    assert.ok(store.list().some((d) => d.id === device.id))
    await gate.promise
    return new Response(null, { status: 201 })
  } } })
  t.after(done)
  const initial = await mobile.act({ action: 'enable', on: true })
  const host = new URL(initial.tunnel.base).host
  const device = store.pair(store.currentCode().value, { via: 'tunnel', host }).device
  const sub = subscription('last-notice')
  store.upsertSub({ deviceId: device.id, host, endpoint: sub.endpoint, ...sub.keys, browser: 'fcm', lang: 'zh' })
  const events = []
  mobile.pusher.event = (kind) => events.push(kind)
  const pending = changed('https://second.trycloudflare.com')
  const repeated = changed('https://second.trycloudflare.com')
  assert.equal(fetches, 1)
  await changed(initial.tunnel.base)
  gate.resolve()
  await Promise.all([pending, repeated])
  assert.equal(store.list().length, 1)
  assert.deepEqual(events, [])
  await changed('https://third.trycloudflare.com')
  assert.equal(fetches, 2)
  assert.deepEqual(events, ['tunnelChanged'])
  assert.deepEqual(store.listSubs(), [])
  assert.deepEqual(store.list(), [])
})
