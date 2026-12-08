/**
 * dsh-mobile：手机扫码，在手机浏览器里看电脑上 DSH 的任务、接着发消息、批准操作。
 *
 * 手机看到的就是 DSH 官方网页界面，连的是电脑上同一个 DSH 进程、同一批会话，实时同步。
 *   - 一个二维码，Wi-Fi 和流量都能扫：打开「允许手机访问」就顺手起 Cloudflare 免费隧道（HTTPS），
 *     没有 cloudflared 就自动下载；隧道好之前（或用户选了「只在同一 Wi-Fi」）先给局域网的码
 *   - 外网地址尽量不变：DSH 退出时隧道留着，下次启动认回来，配过的手机不用重扫；在 DSH 里停用 / 卸载插件就收掉
 *   - 会话顶栏一个手机按钮：点开就是二维码、连接状态、复制链接；有手机连着时亮绿点
 *   - 门禁：一次性二维码配对，每台手机一张设备凭证，设置页里随时移除
 *   - 推送：任务跑完、等你批准 / 回答时，往用户自己的推送服务（Bark、Server酱、ntfy……）发通知（push.js）
 *
 * 设置页（client.js）的数据走 DSH webServer 上的一条路由：
 *   GET  /dsh-mobile/panel           → 状态（开关、二维码、隧道、设备列表）
 *   POST /dsh-mobile/panel {action}  → enable / tunnel / download / newCode / remove / removeAll / push / pushTest
 * 设置路由使用 DSH 的 owner Peer（旧版使用 connection.requestRejection）；
 * 手机经网关来的请求网关直接 403（网关替手机带着 DSH 登录，不拦的话配好的手机能读到配对码再配一台）。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createStore, CODE_TTL_MS, isTunnelHost } from './store.js'
import { createGateway, internalPath } from './gateway.js'
import { createTunnel, findCloudflared, downloadCloudflared, assetFor, killStale } from './tunnel.js'
import { createWakeLock } from './wake.js'
import { lanAddress } from './net.js'
import { qrMatrix, qrPath } from './qr.js'
import { createWebPush } from './webpush.js'
import { createPusher, watchAgents, detectService } from './push.js'

export const name = '@orderg-x/dsh-mobile'
export const inject = ['webServer']

/** 包名：v0.3.0 起叫 @orderg-x/dsh-mobile（npm 上 dsh-mobile 是别人的包）。之前从 GitHub 链接装的旧版叫 dsh-mobile */
export const PKG = '@orderg-x/dsh-mobile'
export const OLD_PKG = 'dsh-mobile'

/**
 * 旧版（dsh-mobile）是不是也装着、启用着。两份一起跑会抢同一个端口、同一份配对数据（都在 ~/.dsh/dsh-mobile），
 * 所以新版这时整个让开：不起网关、不挂路由；设置页由旧版的路由应答，新版的设置卡据此提示去移除旧版。
 * 两个包都由 bundle patch 插在同一层，看自己条目所在分组的配置列表（entry.parent.data）就知道。
 */
export function oldCopyLoaded(ctx) {
  try {
    const siblings = ctx && ctx.fiber && ctx.fiber.entry && ctx.fiber.entry.parent && ctx.fiber.entry.parent.data
    if (!Array.isArray(siblings)) return false
    return siblings.some((o) => o && o.name === OLD_PKG && !o.disabled)
  } catch {
    return false
  }
}

export const PANEL_ROUTE = '/dsh-mobile/panel'
export const DEFAULT_PORT = 18765

const PKG_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version } catch { return '' }
})()

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i
const FIBER_UNLOADING = 5 // cordis FiberState.UNLOADING

/** DSH 配置里还有这一条吗：cordis-plugin-loader 的 Entry，它的 options 还在所在分组的配置列表（group.data）里，上面各层分组也一样 */
function configured(entry) {
  for (let e = entry, n = 0; e && n < 32; e = e.parent.ctx.fiber.entry, n++) {
    if (!e.parent || !Array.isArray(e.parent.data)) return true // 认不出的结构：当它还在
    if (!e.parent.data.includes(e.options)) return false
  }
  return true
}

/**
 * 插件被收掉时要不要把外网隧道留着（下次接着用同一个地址）。
 *   - DSH 退出：整棵插件树从根上拆，根 fiber 处在 UNLOADING → 留
 *   - 插件只是重启（依赖的服务重载、配置变了）：自己的 fiber 还在（uid 没清空）→ 留，马上会认回来
 *   - 自己的 fiber 被拆了，再看 DSH 配置里这个插件的条目（ctx.fiber.entry，cordis-plugin-loader 挂上的）：
 *       · 条目被删了（卸载）或被停用了（entry.disabled，连上层分组一起算）→ 不留
 *       · 条目还在、没停用 → 只是换代码（DSH 的 HMR 先 registry.delete 旧插件、再用同一个条目起新代码）→ 留，新代码会认回来
 *     不是 loader 起的（没有条目）→ 不留
 * 看不出来（不是 cordis 的 ctx）就按老样子留着。
 */
export function keepTunnelOnDispose(ctx) {
  try {
    // Cordis 4.2 alpha 把 root 移到 Symbol.for('cordis.root')，读字符串属性 ctx.root 会直接抛错；必须先读符号
    const rootCtx = ctx && (ctx[Symbol.for('cordis.root')] ?? ctx.root)
    const root = rootCtx && rootCtx.fiber
    if (!root || !ctx.fiber) return true
    if (root.state === FIBER_UNLOADING) return true
    if (ctx.fiber.uid !== null) return true
    const entry = ctx.fiber.entry
    if (!entry) return false
    return configured(entry) && !entry.disabled
  } catch {
    return true
  }
}

function qr(text) {
  try {
    const m = qrMatrix(text)
    return { size: m.length + 8, path: qrPath(m) }
  } catch {
    return null
  }
}

function makeLog(dir) {
  const file = path.join(dir, 'mobile.log')
  return (msg) => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      try { if (fs.statSync(file).size > 256 * 1024) fs.renameSync(file, file + '.1') } catch {}
      fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`, { mode: 0o600 })
    } catch {}
  }
}

function readJson(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(new Error('bad json')) }
    })
    req.on('error', reject)
  })
}

/**
 * 手机端的全部状态 + 操作，跟 DSH 无关的部分都在这里（测试直接用它）。
 * @param opts.upstream  { port(), authUrl(base), authHeader?() }，见 gateway.js
 */
const REAL = { createTunnel, findCloudflared, downloadCloudflared, assetFor, createWakeLock }

function httpsOrigin(value) {
  if (typeof value === 'string' && !value.trim()) return ''
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin
  } catch {}
  throw new Error('请填写 HTTPS 网址')
}

const fixedMode = (mode) => mode === 'named' || mode === 'custom'

export function createMobile({ store, upstream, log = () => {}, address = () => lanAddress(), binDir, deps = {} }) {
  const { createTunnel, findCloudflared, downloadCloudflared, assetFor, createWakeLock } = { ...REAL, ...deps }
  let download = null // { got, total, error }
  let disposed = false // 插件已经被收掉：之后哪条异步流程收尾都别再拉起隧道
  let portWarning = ''
  let serving = false
  let runningAgents = 0
  const wake = createWakeLock({ log })
  function refreshWake() {
    const { enabled, wakeMode } = store.state
    wake.setDesired(!disposed && serving && gateway.running && enabled && (wakeMode === 'always' || (wakeMode === 'running' && runningAgents > 0)))
  }
  function onRunning(count) { runningAgents = count; refreshWake() }
  const now = deps.now || Date.now
  function configuredHosts(urls) {
    const hosts = new Set()
    for (const raw of urls) {
      if (!raw) continue
      try {
        const u = new URL(raw)
        if (u.protocol === 'https:' && !u.username && !u.password) hosts.add(u.host.toLowerCase())
      } catch {}
    }
    return hosts
  }
  function activeHosts() {
    const s = store.state
    const status = tunnelStatus(s)
    if (disposed || status.state !== 'on') return new Set()
    switch (s.tunnelMode) {
      case 'custom': return configuredHosts([s.customUrl])
      case 'named': return configuredHosts([s.tunnelDomain])
      case 'quick': return configuredHosts([status.url])
      default: return new Set()
    }
  }
  const webpush = createWebPush({ store, activeHosts, log, now, fetchImpl: deps.fetch })
  const limits = new Map()
  function limitedDevice(action, id) {
    const at = now()
    for (const [key, expires] of limits) if (expires <= at) limits.delete(key)
    const key = action + ':' + id
    if (limits.has(key)) return true
    limits.set(key, at + 10000)
    return false
  }
  const rate = { status: 429, json: { error: 'rate' } }
  const gateway = createGateway({
    store, upstream, log, now,
    swVersion: PKG_VERSION,
    externalHosts: () => configuredHosts([store.state.customUrl, store.state.tunnelDomain]),
    allowTunnel: () => store.state.tunnelMode !== 'lan',
    meExtra(dev, { via, host }) {
      const tunnelMode = store.state.tunnelMode
      let reason = via !== 'tunnel' || tunnelMode === 'lan' ? 'lan' : activeHosts().has(host) ? '' : 'tunnel-off'
      const publicKey = reason ? '' : webpush.publicKey
      if (!reason && !publicKey) reason = 'unavailable'
      const subs = store.subsForDevice(dev.id).filter((s) => s.host === host)
      return { push: { available: !reason, reason, publicKey, subscribed: subs.some((s) => !s.stale), count: subs.length, tunnelMode } }
    },
    deviceRoutes: {
      '/__dshm/push/subscribe': ({ dev, body, via, host }) => {
        if (via !== 'tunnel') return { status: 403, json: { error: 'https' } }
        if (!activeHosts().has(host)) return { status: 403, json: { error: 'tunnel-off' } }
        try { return { status: 200, json: webpush.subscribe(dev, body, { host }) } } catch (e) {
          if (e.status === 410 || e.status === 503) return { status: e.status, json: { error: e.message } }
          if (e.message === 'invalid subscription') return { status: 400, json: { error: 'subscription' } }
          throw e
        }
      },
      '/__dshm/push/unsubscribe': ({ dev, body }) => ({ status: 200, json: webpush.unsubscribe(dev, body) }),
      '/__dshm/push/test': async ({ dev }) => {
        if (limitedDevice('test', dev.id)) return rate
        const ok = await webpush.test({ deviceId: dev.id })
        return ok ? { status: 200, json: { ok } } : { status: 409, json: { error: 'push' } }
      },
      '/__dshm/handoff': ({ dev, host }) => {
        if (limitedDevice('handoff', dev.id)) return rate
        return { status: 200, json: store.createHandoff(dev.id, { host, channel: dev.channel }) }
      },
    },
  })
  killStale(path.join(store.dir, 'cloudflared.pid'), log) // 0.1.0 留下的
  const finalNotices = new Map()
  const tunnel = createTunnel({
    stateFile: path.join(store.dir, 'tunnel.json'),
    logFile: path.join(store.dir, 'cloudflared.log'),
    configFile: path.join(store.dir, 'cloudflared.yml'),
    bin: () => findCloudflared(binDir),
    config: () => {
      const s = store.state
      return { mode: s.tunnelMode, domain: s.tunnelDomain, token: s.tunnelToken }
    },
    target: () => (gateway.port ? `http://127.0.0.1:${gateway.port}` : ''),
    log,
    onChange: async (st) => {
      try { await handleTunnelChange(st) }
      catch (e) { log(`处理外网地址变更失败：${e?.message || String(e)}`) }
    },
  })

  async function handleTunnelChange(st) {
    if (disposed || store.state.tunnelMode !== 'quick' || st.state !== 'on' || !st.url) return
    const host = new URL(st.url).host.toLowerCase()
    if (!isTunnelHost(host)) return
    const old = new Set(store.list().map((d) => d.host).filter((h) => isTunnelHost(h) && h !== host))
    if (!old.size) return
    const subscribed = new Set(store.listSubs().map((s) => s.host))
    const pending = []
    for (const h of old) {
      if (!subscribed.has(h)) continue
      if (!finalNotices.has(h)) {
        const notice = webpush.notifyStaleHosts(new Set([h])).catch(() => false).finally(() => finalNotices.delete(h))
        finalNotices.set(h, notice)
      }
      pending.push(finalNotices.get(h))
    }
    if (pending.length) await Promise.allSettled(pending)
    // A second change (or shutdown) may have happened while the old push service was responding.
    const current = tunnelStatus(store.state)
    if (disposed || store.state.tunnelMode !== 'quick' || current.state !== 'on') return
    const currentHost = new URL(current.url).host.toLowerCase()
    let removed = 0
    try {
      store.pruneHosts((h) => old.has(h) && h !== currentHost, (id) => { removed++; gateway.kick(id) })
    } catch (e) { log(`保存旧隧道设备撤销记录失败：${e.message}`) }
    if (removed) {
      await pusher.event('tunnelChanged')
      log(`外网地址换了，清掉 ${removed} 台旧地址上配对的设备`)
    }
  }

  const portConflict = (s = store.state) => gateway.running && fixedMode(s.tunnelMode) && s.port > 0 && gateway.port !== s.port

  function tunnelStatus(s) {
    const off = { state: 'off', url: '', error: '' }
    if (!s.enabled || !s.tunnel || !gateway.running || s.tunnelMode === 'lan') return off
    if (portConflict(s)) return { state: 'error', url: '', error: portWarning || `原端口 ${s.port} 被占用，本次暂用 ${gateway.port}` }
    if (s.tunnelMode === 'custom') return { state: 'on', url: s.customUrl, error: '' }
    if (s.tunnelMode === 'named' && !s.tunnelToken) return { state: 'error', url: '', error: '请填写命名隧道 Token' }
    return tunnel.status
  }

  /** 手机端地址（推送里点开用）：外网好了用外网的，不然用局域网的；没开手机访问是空串 */
  function phoneBase() {
    if (!store.state.enabled || !gateway.running) return ''
    const remote = tunnelStatus(store.state).url
    if (remote) return remote
    const ip = address()
    return ip && gateway.port ? `http://${ip}:${gateway.port}` : ''
  }
  const pusher = createPusher({ sinks: { webpush }, now, config: () => store.state.push, link: (info) => {
    const base = phoneBase()
    return base && info?.session ? `${base}/#dshm-session=${encodeURIComponent(info.session)}` : base
  }, log, fetchImpl: deps.fetch })

  async function startGateway() {
    const savedPort = store.state.port || 0
    const want = savedPort || DEFAULT_PORT
    const port = await gateway.start(want)
    serving = true
    const conflict = savedPort > 0 && port !== savedPort
    portWarning = conflict ? `原端口 ${savedPort} 被占用，本次暂用 ${port}（释放 ${savedPort} 后重启会恢复原端口）` : ''
    if (port !== store.state.port && !(conflict && fixedMode(store.state.tunnelMode))) store.setState({ port })
    refreshWake()
    log(`网关已开：0.0.0.0:${port}`)
    ensureTunnel()
  }

  /** 要外网就把隧道备好：有 cloudflared 直接起，没有就自动下载（失败了等用户点重试，不自己反复下） */
  function ensureTunnel() {
    // 开关已经关了（比如刚开就又关了）、插件已经被收掉了，就别再拉起来
    if (disposed || !serving || !store.state.enabled || !store.state.tunnel || !gateway.running) return
    const { tunnelMode, tunnelToken } = store.state
    if (tunnelMode === 'lan' || tunnelMode === 'custom' || (tunnelMode === 'named' && !tunnelToken)) return
    // 固定域名端口冲突时暂停命名隧道，避免 Cloudflare 把公网域名转到占用旧端口的其他本机服务
    if (portConflict()) { tunnel.stop(); return }
    if (findCloudflared(binDir)) { tunnel.start(); return }
    if (!assetFor() || download) return
    startDownload()
  }

  function startDownload() {
    download = { got: 0, total: 0, error: '' }
    downloadCloudflared(binDir, { onProgress: (p) => { download = { ...download, ...p } } })
      .then((file) => {
        log(`cloudflared 已下载：${file}`)
        download = null
        ensureTunnel()
      })
      .catch((e) => {
        log(`cloudflared 下载失败：${e.message}`)
        download = { ...download, error: e.message }
      })
  }

  async function stopAll() {
    serving = false
    wake.dispose()
    tunnel.stop()
    await gateway.stop()
    store.flush()
  }

  /**
   * 插件被收掉。keep：DSH 退出（或插件只是重启）时为 true —— 手机访问还开着就把隧道留着，下次启动接着用同一个外网地址；
   * 停用 / 卸载插件时为 false，隧道一起关掉（见 keepTunnelOnDispose）
   */
  async function shutdown({ keep = true } = {}) {
    disposed = true
    wake.dispose()
    if (keep && store.state.enabled && store.state.tunnel && store.state.tunnelMode === 'quick') tunnel.detach()
    else tunnel.stop()
    await gateway.stop()
    store.flush()
  }

  async function boot() {
    if (store.state.enabled) {
      try { await startGateway() } catch (e) { log(`网关没开起来：${e.message}`) }
    }
    if (disposed) return
    // 没打算用外网：上次留着的隧道（如果有）这次就收掉
    if (!store.state.enabled || !store.state.tunnel || store.state.tunnelMode === 'lan' || store.state.tunnelMode === 'custom' || (store.state.tunnelMode === 'named' && !store.state.tunnelToken)) tunnel.stop()
  }

  function state({ summary = false } = {}) {
    const s = store.state
    const ip = address()
    const code = s.enabled && gateway.running ? (summary ? store.peekCode() : store.currentCode()) : null
    const lanBase = ip && gateway.port ? `http://${ip}:${gateway.port}` : ''
    const t = tunnelStatus(s)
    const dl = s.tunnel && s.enabled && ['quick', 'named'].includes(s.tunnelMode) && !(s.tunnelMode === 'named' && !s.tunnelToken) ? download : null
    const lanUrl = !summary && lanBase && code ? `${lanBase}/#pair=${code.value}` : ''
    const tunUrl = !summary && t.url && code ? `${t.url}/#pair=${code.value}` : ''
    const localPort = gateway.port || s.port || DEFAULT_PORT
    const devices = store.list()
    const hosts = activeHosts()
    const nativePush = webpush.state(summary, devices)
    return {
      pkg: PKG,
      plugin: PKG_VERSION,
      platform: process.platform,
      enabled: !!s.enabled,
      running: gateway.running,
      port: gateway.port || s.port || 0,
      codeExpires: code ? code.expires : 0,
      codeTtl: CODE_TTL_MS,
      lan: { ip, base: lanBase, url: lanUrl, qr: lanUrl ? qr(lanUrl) : null },
      tunnel: {
        on: !!s.tunnel && s.tunnelMode !== 'lan',
        mode: s.tunnelMode,
        state: !s.tunnel || !s.enabled || s.tunnelMode === 'lan' ? 'off'
          : dl ? (dl.error ? 'error' : 'downloading')
            : t.state === 'off' ? 'starting' : t.state,
        base: t.url,
        url: tunUrl,
        qr: tunUrl ? qr(tunUrl) : null,
        error: dl?.error || t.error,
        installed: !!findCloudflared(binDir),
        supported: !!assetFor(),
        download: dl,
        domain: s.tunnelDomain,
        hasToken: !!s.tunnelToken,
        tokenHint: s.tunnelToken ? (s.tunnelToken.length > 4 ? `…${s.tunnelToken.slice(-4)}` : '••••') : '',
        customUrl: s.customUrl,
        target: `http://127.0.0.1:${localPort}`,
        portWarning: gateway.running && fixedMode(s.tunnelMode) && gateway.port !== s.port ? portWarning : '',
      },
      wake: { supported: wake.supported, mode: s.wakeMode, active: wake.active },
      devices: devices.map((d) => ({ ...d, online: gateway.online(d.id), push: store.subsForDevice(d.id).filter((sub) => !sub.stale && hosts.has(sub.host)).length })),
      webpush: nativePush,
      push: pushState(summary),
    }
  }

  function pushState(summary) {
    const p = store.state.push || {}
    const service = detectService(p.url)
    return { url: summary ? '' : p.url || '', kind: service ? service.kind : '', done: p.done !== false, approval: p.approval !== false, last: pusher.last }
  }

  function configureTunnel(body) {
    const old = store.state
    const mode = body.mode
    if (!['quick', 'named', 'custom', 'lan'].includes(mode)) throw new Error('外网连接方式无效')
    const tunnelDomain = body.domain === undefined ? old.tunnelDomain : httpsOrigin(body.domain)
    const customUrl = body.customUrl === undefined ? old.customUrl : httpsOrigin(body.customUrl)
    const tunnelToken = body.clearToken ? '' : (typeof body.token === 'string' && body.token.trim()) || old.tunnelToken
    if (mode === 'named' && (!tunnelDomain || (!tunnelToken && !body.clearToken))) throw new Error('请填写命名隧道的 HTTPS 网址和 Token')
    if (mode === 'custom' && !customUrl) throw new Error('请填写自定义 HTTPS 网址')
    const restart = old.tunnelMode !== mode || (mode === 'named' && (old.tunnelToken !== tunnelToken || old.tunnelDomain !== tunnelDomain))
    store.setState({ tunnelMode: mode, tunnel: mode !== 'lan', lanOnly: mode === 'lan', tunnelDomain, tunnelToken, customUrl })
    if (restart || mode === 'lan') tunnel.stop()
    if (mode === 'lan') {
      for (const d of store.list()) if (d.channel === 'tunnel') gateway.kick(d.id)
    }
    if (!tunnel.wanted) ensureTunnel()
  }

  async function act(body) {
    switch (body && body.action) {
      case 'enable':
        if (body.on) {
          // 外网默认跟着开；用户关过「外网也能用」就记住（lanOnly）
          store.setState({ enabled: true, tunnel: store.state.tunnelMode !== 'lan' })
          store.resetCode()
          await startGateway()
        } else {
          store.setState({ enabled: false })
          store.resetCode()
          await stopAll()
          log('手机访问已关闭')
        }
        break
      case 'tunnel':
        configureTunnel({ mode: body.on ? (store.state.tunnelMode === 'lan' ? 'quick' : store.state.tunnelMode) : 'lan' })
        break
      case 'tunnelConfig':
        configureTunnel(body)
        break
      case 'wake':
        if (!['running', 'always', 'off'].includes(body.mode)) throw new Error('防休眠模式无效')
        store.setState({ wakeMode: body.mode })
        refreshWake()
        break
      case 'rename':
        store.rename(body.id, body.name)
        break
      case 'download': // 下载失败后的「重试」
        if (download && download.error) download = null
        ensureTunnel()
        break
      case 'newCode':
        store.resetCode()
        break
      case 'remove':
        // 配对码也换掉：被移除的手机之前可能看到过当前这个码
        store.resetCode()
        if (typeof body.id === 'string' && store.remove(body.id, gateway.kick)) {
          log(`移除设备 ${body.id}`)
        }
        break
      case 'push': {
        const url = String(body.url ?? (store.state.push || {}).url ?? '').trim().slice(0, 1000)
        const service = detectService(url)
        if (service && service.kind === 'invalid') throw new Error('推送地址认不出来：贴 Bark / ntfy / 机器人的网址，或者 Server酱的 SendKey')
        const old = store.state.push || {}
        store.setState({ push: { url, done: Boolean(body.done ?? old.done ?? true), approval: Boolean(body.approval ?? old.approval ?? true), lang: uiLang(body) || old.lang } })
        break
      }
      case 'pushTest': {
        // 推送的话用设置页的界面语言（DSH 后台进程的系统语言常常是英文）
        const p = store.state.push
        if (p && uiLang(body) && p.lang !== uiLang(body)) store.setState({ push: { ...p, lang: uiLang(body) } })
        await pusher.test({ channel: body.channel })
        break
      }
      case 'webpushRemove':
        store.removeSub(body.id)
        break
      case 'removeAll':
        store.resetCode()
        store.removeAll(gateway.kickAll)
        log('移除全部设备')
        break
      default:
        throw new Error('unknown action')
    }
    return state()
  }

  return { boot, stopAll, shutdown, state, act, gateway, tunnel, pusher, onRunning }
}

/** 设置页带来的界面语言（zh / en），别的值不认 */
const uiLang = (body) => (body && (body.lang === 'zh' || body.lang === 'en') ? body.lang : '')

/** 设置页路由的门：有 connection 就要 DSH 登录；没有（不鉴权的部署）就只收本机、同源 */
function rejection(req, connection, origin, peer) {
  if (peer !== undefined) return peer?.principal?.kind === 'owner' ? undefined : 403
  if (connection && typeof connection.requestRejection === 'function') return connection.requestRejection(req)
  if (connection) return 403
  if (!LOOPBACK.has(req.socket.remoteAddress)) return 403
  if (!LOOPBACK_HOST.test(req.headers.host || '')) return 403
  const from = req.headers.origin
  if (!from) return undefined
  try { return from === origin() ? undefined : 403 } catch { return 403 }
}

export function panelHandler({ mobile, connection, origin, log = () => {} }) {
  return async (req, res, peer) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const no = rejection(req, connection(), origin, peer)
    if (no) return send(no, { error: no === 401 ? 'unauthorized' : 'forbidden' })
    if (req.method === 'GET') return send(200, mobile.state({ summary: new URL(req.url, 'http://localhost').searchParams.get('summary') === '1' }))
    if (req.method !== 'POST') return send(405, { error: 'method not allowed' })
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(415, { error: 'expect application/json' })
    let body
    try { body = await readJson(req) } catch (e) { return send(400, { error: e.message }) }
    try {
      return send(200, await mobile.act(body))
    } catch (e) {
      log(`设置页操作失败：${e.message}`)
      return send(200, { ...mobile.state(), actionError: String((e && e.message) || e) })
    }
  }
}

// DSH owns browserPeer. Only dispose a Peer that this plugin created.
function registerGatewayAuth(c, auth) {
  if (!c || typeof c.authenticatedUrl === 'function' || typeof auth?.register !== 'function') return
  const secret = crypto.randomBytes(32).toString('base64url')
  const expected = Buffer.from(secret)
  const ownedPeer = c.createPeer?.({ principal: { kind: 'owner' } })
  const peer = ownedPeer ?? c.browserPeer
  if (!peer) return
  let active = true
  let unregister
  try {
    unregister = auth.register({
      authenticate(request) {
        if (!active || peer.signal?.aborted || !request.url) return
        if (internalPath(request.url)) return
        const h = request.headers
        const key = 'x-dsh-mobile-auth'
        const value = typeof h?.get === 'function' ? h.get(key)
          : h?.[key] ?? Object.entries(h || {}).find(([k]) => k.toLowerCase() === key)?.[1]
        if (typeof value !== 'string') return
        const got = Buffer.from(value)
        if (got.length === expected.length && crypto.timingSafeEqual(got, expected)) return peer
      },
    })
  } catch (e) { ownedPeer?.dispose(); throw e }
  return {
    header: { 'x-dsh-mobile-auth': secret },
    async dispose() {
      active = false
      try { await unregister?.() } finally { await ownedPeer?.dispose() }
    },
  }
}

export function apply(ctx) {
  if (oldCopyLoaded(ctx)) {
    try { ctx.logger.warn(`${OLD_PKG}（旧版）还装着：${PKG} 先不启动，移除旧版并重启 DSH 后接管`) } catch { /* 没 logger 就算了 */ }
    return
  }
  const store = createStore()
  const log = makeLog(store.dir)
  let mountedConnection
  let mountedAuth
  const connection = () => {
    if (mountedConnection) return mountedConnection
    try { return ctx.get?.('connection') ?? ctx.connection } catch { return undefined }
  }
  function mountConnection(scope) {
    const c = scope.connection ?? connection()
    if (!c) return
    const owner = scope.effect ? scope : ctx
    owner.effect(() => {
      mountedConnection = c
      return () => {
        if (mountedConnection === c) mountedConnection = undefined
      }
    }, 'dsh-mobile: upstream connection')
  }
  function mountAuth(scope) {
    const c = scope.connection ?? connection()
    const auth = scope['connection.authentication'] ?? (c && typeof c.authenticatedUrl !== 'function' ? c.authentication : undefined)
    if (!c || !auth) return
    const owner = scope.effect ? scope : ctx
    owner.effect(() => {
      const registration = registerGatewayAuth(c, auth)
      if (!registration) return
      mountedAuth = registration
      return () => {
        if (mountedAuth === registration) mountedAuth = undefined
        return registration.dispose()
      }
    }, 'dsh-mobile: upstream authentication')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], mountConnection)
    ctx.inject(['connection', 'connection.authentication'], mountAuth)
  } else {
    mountConnection(ctx)
    mountAuth(ctx)
  }
  const mobile = createMobile({
    store,
    log,
    binDir: path.join(store.dir, 'bin'),
    upstream: {
      port: () => ctx.webServer.port,
      authHeader: () => mountedAuth?.header,
      authUrl: (base) => {
        const c = connection()
        return c && typeof c.authenticatedUrl === 'function' ? c.authenticatedUrl(base) : undefined
      },
    },
  })

  ctx.effect(() => {
    mobile.boot()
    return () => mobile.shutdown({ keep: keepTunnelOnDispose(ctx) })
  }, 'dsh-mobile: gateway')

  // 推送：会话标题从 DSH 的会话投影里拿（没有这个服务就只写「一个任务」）
  let projections = null
  if (typeof ctx.inject === 'function') {
    try { ctx.inject(['sessionProjections'], (sub) => { projections = sub.sessionProjections || null }) } catch { /* 没有这个服务 */ }
  }
  if (typeof ctx.on === 'function') {
    const seedRuns = watchAgents(ctx, mobile.pusher, {
      onRunning: mobile.onRunning,
      info: (agent) => {
        const session = agent && agent.session
        let title = null
        try { title = projections && session ? projections.stateOf(session, 'title') : null } catch {}
        return { session: session && (session.id || (session.header && session.header.id)), title: typeof title === 'string' ? title.slice(0, 60) : '' }
      },
    })
    ctx.inject?.(['agents'], (sub) => seedRuns(sub.agents?.list?.() ?? []))
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: PANEL_ROUTE,
    auth: 'required',
    handler: panelHandler({ mobile, connection, origin: () => ctx.webServer.getOrigin(), log }),
  }), 'dsh-mobile: settings panel route')
}
