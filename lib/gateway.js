/**
 * 手机网关：一个独立端口，把手机浏览器的请求原样转给本机的 DSH 网页端。
 *
 *   手机 ──HTTP(局域网) / HTTPS(隧道)──▶ 网关 0.0.0.0:<port> ──▶ DSH 127.0.0.1:<webServer.port>
 *
 * 门禁全在网关：
 *   - 没配对的只能看到配对页（POST /__dshm/pair 用一次性配对码换设备 Cookie），别的一律 401
 *   - 配对过的：带 Origin 的请求必须同源、跨站的拒，然后才转发
 *   - 插件自己挂在 DSH 上的接口（/dsh-mobile/…，设置页数据里有配对码）一律 403：只给电脑上的 DSH 用
 * 转发时：
 *   - Host 改成 127.0.0.1:<port>，去掉 Origin / Referer（DSH 有 Host/Origin 围栏）
 *   - 手机的 Cookie 里剔掉网关自己的和 dsh-auth-*，换上网关替手机拿的那张 DSH 登录 Cookie
 *     （用 connection.authenticatedUrl 的启动口令换一次；失效了自动重换）
 *   - DSH 回的 dsh-auth-* Set-Cookie 不给手机，Location 里的 127.0.0.1 改成相对地址
 *   - 首页 HTML 插 boot.js；事件流（text/event-stream）空闲时补注释行保活，隧道、NAT 不会把它当死连接掐掉
 *   - 隧道来的请求：文本类响应网关先 gzip（瓶颈是电脑那头的上行）；带哈希的 /assets/ 文件加长缓存
 *   - WebSocket 升级照样转
 */

import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'
import { PassThrough } from 'node:stream'
import { PAIR_PAGE, BOOT_JS, manifestJson, injectBoot } from './pages.js'
import { swJs } from './sw.js'
import { createIcons, iconPng, ICON_SIZES } from './icon.js'

export const COOKIE = 'dshm'
const COOKIE_MAX_AGE = 400 * 24 * 3600
const MAX_HTML = 4 * 1024 * 1024
const SSE_PING_MS = 20 * 1000
const WS_PING_MS = 25 * 1000
const PING_FRAME = Buffer.from([0x89, 0x00]) // 服务端发的 ping：FIN + opcode 9，不掩码，空载荷
const FAIL_WINDOW_MS = 10 * 60 * 1000
const FAIL_LIMIT = 20
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'http2-settings'])
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/
const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|javascript|manifest\+json)|image\/svg)/i
const HASHED_ASSET = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css|woff2?|svg|png|jpg|webp)$/
const PLUGIN_ROUTES = '/dsh-mobile' // index.js 的 PANEL_ROUTE 在这下面

/** 规范化并解码请求路径：拒绝双斜杠协议相对路径、路径段反斜杠或非法百分号编码（返回 null 表示不可信） */
export function normalizePath(raw, { deep = false } = {}) {
  if (typeof raw !== 'string' || !raw) return null
  const rawPath = raw.split('?', 1)[0]
  if (rawPath.includes('\\')) return null
  let pathname
  try {
    if (/^https?:\/\//i.test(raw)) {
      pathname = new URL(raw).pathname
    } else {
      if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null
      pathname = new URL(raw, 'http://x').pathname
    }
  } catch {
    return null
  }
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return null }
  if (deep) {
    // 仅内部路由比对时做一次尽力二次解码以识破双重编码；合法 %25（如 100%25.txt）解码失败保留首轮结果
    try { decoded = decodeURIComponent(decoded) } catch {}
  }
  if (decoded.includes('\\')) return null
  const collapsed = path.posix.normalize(decoded.replace(/\/+/g, '/'))
  return collapsed.startsWith('/') ? collapsed : `/${collapsed}`
}

/** 校验 HTTP/WS 请求的原始 req.url：路径段必须以单斜杠开头、无反斜杠、编码合法（查询串保留） */
export function parseRequestUrl(rawUrl) {
  const raw = rawUrl || '/'
  if (typeof raw !== 'string') return null
  const rawPath = raw.split('?', 1)[0]
  if (!rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.includes('\\')) return null
  let url
  try { url = new URL(raw, 'http://x') } catch { return null }
  const pathname = normalizePath(raw)
  if (pathname === null) return null
  return { url, pathname }
}

/** 插件自己的接口（设置页数据带配对码）：手机经网关不许碰（畸形路径默认按内部路径拦截） */
export function internalPath(raw) {
  for (const deep of [false, true]) {
    const norm = normalizePath(raw, { deep })
    if (norm === null) return true
    const lower = norm.toLowerCase()
    if (lower === PLUGIN_ROUTES || lower.startsWith(`${PLUGIN_ROUTES}/`)) return true
  }
  return false
}

export function cookieOf(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return ''
}

/** 手机发来的 Cookie 去掉网关自己的和 DSH 登录的（后者由网关补） */
export function phoneCookies(header) {
  return String(header || '').split(';').map((s) => s.trim())
    .filter((s) => s && !s.startsWith(`${COOKIE}=`) && !s.startsWith('dsh-auth-'))
    .join('; ')
}

function matchesExternalHost(host, extra) {
  if (!host || !extra) return false
  if (typeof extra === 'string') return host === extra
  if (typeof extra.has === 'function') return extra.has(host)
  return false
}

/** 请求是隧道来的吗：本机连进来 + 带 Cloudflare 的头，或匹配已保存的外部反代/固定域名 */
export function viaOf(req, external = '') {
  const local = LOOPBACK.test(String(req.socket.remoteAddress || ''))
  if (local && (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || isHttps(req, external))) return 'tunnel'
  return local ? 'local' : 'lan'
}

export function clientIp(req) {
  const raw = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')
  if (LOOPBACK.test(raw) && typeof req.headers['cf-connecting-ip'] === 'string') return req.headers['cf-connecting-ip']
  return raw
}

function isHttps(req, external = '') {
  if (!LOOPBACK.test(String(req.socket.remoteAddress || ''))) return false
  const h = req.headers
  const proto = String(h['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  if (proto) return proto === 'https'
  if (h.forwarded && /(?:^|[;,])\s*proto=/i.test(h.forwarded)) {
    return /(?:^|[;,])\s*proto="?https"?(?=\s*[,;]|\s*$)/i.test(h.forwarded)
  }
  if (matchesExternalHost(String(h.host || '').toLowerCase(), external)) return true
  return !!h['x-forwarded-host'] || /"scheme"\s*:\s*"https"/i.test(String(h['cf-visitor'] || ''))
}

/** 带 Origin 的必须是网关自己（同一个 Host）；Sec-Fetch-Site 说跨站的拒 */
export function sameOrigin(req, protocol) {
  if (String(req.headers['sec-fetch-site'] || '') === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const from = new URL(origin)
    if (protocol) {
      const expected = new URL(protocol + '//' + req.headers.host).origin
      return from.origin === expected && !from.username && !from.password && from.pathname === '/' && !from.search && !from.hash
    }
    return from.host.toLowerCase() === String(req.headers.host || '').toLowerCase()
  } catch {
    return false
  }
}

/** 发给 DSH 的请求头 */
export function upstreamHeaders(req, port, dshCookie, { upgrade = false, authHeader } = {}) {
  const out = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.toLowerCase() === 'x-dsh-mobile-auth') continue
    if (HOP.has(k) && !(upgrade && (k === 'connection' || k === 'upgrade'))) continue
    if (k === 'host' || k === 'origin' || k === 'referer' || k === 'cookie' || k.startsWith('sec-fetch-')) continue
    if (k === 'accept-encoding' && !upgrade) continue
    out[k] = v
  }
  out.host = `127.0.0.1:${port}`
  if (!upgrade) out['accept-encoding'] = 'identity' // 要能往 HTML / 事件流里插东西；隧道那头 Cloudflare 自己会压缩
  const cookie = [phoneCookies(req.headers.cookie), !authHeader && dshCookie].filter(Boolean).join('; ')
  if (cookie) out.cookie = cookie
  return Object.assign(out, authHeader)
}

/** 隧道那一路（家里宽带的上行）是瓶颈：文本类响应网关先压一下 */
export function shouldGzip(req, headers, via) {
  return via === 'tunnel' && req.method !== 'HEAD' && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))
    && !headers['content-encoding'] && COMPRESSIBLE.test(String(headers['content-type'] || ''))
}

/** DSH 回给手机的响应头 */
export function downstreamHeaders(headers, port, path = '', status = 200) {
  const out = {}
  for (const [k, v] of Object.entries(headers)) {
    if (HOP.has(k)) continue
    out[k] = v
  }
  if (out['set-cookie']) {
    const kept = [].concat(out['set-cookie']).filter((c) => !String(c).trim().startsWith('dsh-auth-'))
    if (kept.length) out['set-cookie'] = kept
    else delete out['set-cookie']
  }
  // 文件名带哈希的静态资源永远不会变：让手机缓存起来，别每次都从电脑上重拉（出错的响应不缓存）
  if (!out['cache-control'] && (status === 200 || status === 304) && HASHED_ASSET.test(path.split('?')[0])) out['cache-control'] = 'public, max-age=31536000, immutable'
  if (typeof out.location === 'string') {
    for (const base of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
      if (out.location.startsWith(base)) out.location = out.location.slice(base.length) || '/'
    }
  }
  return out
}

/**
 * 盯着「DSH → 手机」这一路的 WebSocket 字节流，判断现在是不是正好在两帧之间。
 * 先跳过 101 握手响应头；之后按帧头算出每帧多长。看不懂（不是 101、帧长离谱）就永远答 false，
 * 网关退回纯转发，绝不往半帧里插东西。
 */
export function wsTracker() {
  let phase = 'head' // head → frames | dead
  let statusCode = 0
  let headBuf = ''
  let hdr = [] // 正在攒的帧头字节
  let need = 0 // 当前帧还剩多少载荷字节
  function frameHeaderLen(b) {
    if (b.length < 2) return 0
    const len7 = b[1] & 0x7f
    const masked = (b[1] & 0x80) !== 0
    return 2 + (len7 === 126 ? 2 : len7 === 127 ? 8 : 0) + (masked ? 4 : 0)
  }
  function payloadLen(b) {
    const len7 = b[1] & 0x7f
    if (len7 < 126) return len7
    if (len7 === 126) return (b[2] << 8) | b[3]
    let n = 0
    for (let i = 2; i < 10; i++) n = n * 256 + b[i]
    return n
  }
  function feed(chunk) {
    let i = 0
    if (phase === 'dead') return
    if (phase === 'head') {
      headBuf += chunk.toString('latin1')
      const end = headBuf.indexOf('\r\n\r\n')
      if (end < 0) { if (headBuf.length > 16384) phase = 'dead'; return }
      if (end > 16384) { phase = 'dead'; headBuf = ''; return }
      statusCode = Number(/^HTTP\/1\.[01] (\d{3})(?: |\r)/.exec(headBuf)?.[1]) || 0
      if (!/^HTTP\/1\.1 101 /.test(headBuf)) { phase = 'dead'; headBuf = ''; return }
      i = chunk.length - (headBuf.length - (end + 4))
      headBuf = ''
      phase = 'frames'
    }
    while (i < chunk.length) {
      if (need > 0) {
        const take = Math.min(need, chunk.length - i)
        need -= take
        i += take
        continue
      }
      hdr.push(chunk[i++])
      const want = frameHeaderLen(hdr)
      if (want && hdr.length === want) {
        const n = payloadLen(hdr)
        if (n > 512 * 1024 * 1024) { phase = 'dead'; return }
        need = n
        hdr = []
      }
    }
  }
  return {
    feed,
    get statusCode() { return statusCode },
    get frames() { return phase === 'frames' },
    atBoundary: () => phase === 'frames' && need === 0 && hdr.length === 0,
  }
}

// An SSE heartbeat shares the same backpressure and lifetime as the upstream data.
export function streamEvents(up, res, { now = Date.now, pingMs = SSE_PING_MS } = {}) {
  let tail = '\n\n'
  let last = now()
  let paused = false
  function resume() { paused = false; up.resume() }
  function write(chunk) {
    last = now()
    if (!res.write(chunk) && !paused) {
      paused = true
      up.pause()
      res.once('drain', resume)
    }
  }
  function data(chunk) {
    tail = (tail + chunk.toString('latin1')).slice(-2)
    write(chunk)
  }
  const beat = setInterval(() => {
    if (!paused && tail === '\n\n' && now() - last >= pingMs - 500) write(': dshm\n\n')
  }, pingMs)
  function cleanup() {
    clearInterval(beat)
    res.off('drain', resume).off('close', close).off('error', close)
    up.off('data', data).off('end', end).off('error', error).off('close', error)
  }
  function end() { cleanup(); res.end() }
  function close() { cleanup(); up.destroy() }
  function error() { cleanup(); res.destroy() }
  up.on('data', data).once('end', end).once('error', error).once('close', error)
  res.once('close', close).once('error', close)
}

function readJson(req, res, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    function tooLarge() {
      req.pause()
      req.off('data', chunk)
      res.setHeader('connection', 'close')
      res.once('finish', () => req.destroy())
      reject(new Error('too large'))
    }
    function chunk(c) {
      size += c.length
      if (size > limit) return tooLarge()
      chunks.push(c)
    }
    req.once('error', reject)
    if (Number(req.headers['content-length']) > limit) return tooLarge()
    req.on('data', chunk)
    req.once('end', () => {
      if (size > limit) return
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(new Error('bad json')) }
    })
  })
}

/**
 * 用启动口令换一张 DSH 登录 Cookie：GET /?token=… → 303 + Set-Cookie。
 * @returns 'dsh-auth-…=…'
 */
export function mintDshCookie(port, authUrl) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(authUrl) } catch { return reject(new Error('bad authenticated url')) }
    const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: u.pathname + u.search, headers: { host: `127.0.0.1:${port}`, accept: 'text/html' } }, (res) => {
      res.resume()
      const c = [].concat(res.headers['set-cookie'] || []).map((s) => String(s).split(';')[0].trim()).find((s) => s.startsWith('dsh-auth-'))
      if (c) resolve(c)
      else reject(new Error(`DSH did not issue a session cookie (HTTP ${res.statusCode})`))
    })
    r.setTimeout(8000, () => r.destroy(new Error('timeout')))
    r.on('error', reject)
    r.end()
  })
}

/**
 * @param opts.store     createStore()
 * @param opts.upstream  { port(): number|undefined, authUrl(base): string|undefined }
 *                       authUrl 没有（DSH 没开鉴权的部署）就不带登录 Cookie
 * @param opts.log       (msg) => void
 * @param opts.pingMs    事件流空闲多久补一行保活
 * @param opts.wsPingMs  WebSocket 空闲多久往手机发一个 ping
 */
export function createGateway({ store, upstream, swVersion = '', deviceRoutes = {}, meExtra = () => ({}), customHost = () => '', externalHosts, allowTunnel = () => true, log = () => {}, now = Date.now, pingMs = SSE_PING_MS, wsPingMs = WS_PING_MS, handshakeMs = 10000 }) {
  const extHosts = () => (externalHosts ? externalHosts() : customHost())
  let server = null
  let port = 0
  let ops = Promise.resolve() // start / stop 排队，一个做完再做下一个
  let dshCookie = null // Promise<string|''>
  const sockets = new Set()
  const byDevice = new Map() // device id → Set<socket | 外网请求的 res>
  const live = new Map() // device id → 开着的 WebSocket 数（手机页面开着就有一条）
  const fails = new Map() // ip → { n, reset }
  // 主屏图标：数据目录里有 icon.png 就用它（测试里的假 store 可能没有 dir）
  const icons = store.dir ? createIcons(store.dir, { log }) : null
  const iconVersion = () => (icons ? icons.version() : undefined)

  function getDshCookie() {
    if (!dshCookie) {
      const p = upstream.port()
      let url
      try { url = p ? upstream.authUrl(`http://127.0.0.1:${p}`) : undefined } catch {}
      // 拿不到启动口令（DSH 的登录服务还没好，或者这个部署不鉴权）：这次不带，也不缓存，下次再问
      if (!url) return Promise.resolve('')
      const pending = mintDshCookie(p, url).catch((e) => {
        log(`换 DSH 登录 Cookie 失败：${e.message}`)
        if (dshCookie === pending) dshCookie = null
        return ''
      })
      dshCookie = pending
    }
    return dshCookie
  }

  /** 记下设备开着的连接（移除时断开）。socket 也可以是一个外网请求的 res（关掉它只断这一个请求） */
  function track(dev, socket) {
    let set = byDevice.get(dev.id)
    if (!set) byDevice.set(dev.id, (set = new Set()))
    if (set.has(socket)) return
    set.add(socket)
    socket.once('close', () => {
      set.delete(socket)
      if (!set.size && byDevice.get(dev.id) === set) byDevice.delete(dev.id)
    })
  }

  /** 移除设备后，它开着的连接立刻断掉 */
  function kick(id, except) {
    const set = byDevice.get(id)
    if (!set) return 0
    byDevice.delete(id)
    for (const s of set) if (s !== except) s.destroy()
    live.delete(id)
    return set.size
  }

  /** 全部移除：连同已经不在列表里（比如被挤掉）的设备，开着的连接全断 */
  function kickAll() {
    let n = 0
    for (const id of [...byDevice.keys()]) n += kick(id)
    return n
  }

  function limited(ip) {
    const f = fails.get(ip)
    return !!f && f.reset > now() && f.n >= FAIL_LIMIT
  }

  function failed(ip) {
    const f = fails.get(ip)
    if (!f || f.reset <= now()) fails.set(ip, { n: 1, reset: now() + FAIL_WINDOW_MS })
    else f.n++
    if (fails.size > 1000) for (const [k, v] of fails) if (v.reset <= now()) fails.delete(k)
  }

  function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra })
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
  }

  function wantsPage(req) {
    const dest = String(req.headers['sec-fetch-dest'] || '')
    return req.method === 'GET' && (dest === 'document' || (!dest && /text\/html/.test(String(req.headers.accept || ''))))
  }

  const isJson = (req) => String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase() === 'application/json'

  async function pairRoute(req, res, ip, via) {
    if (req.method !== 'POST') return send(res, 405, { error: 'method' })
    if (!sameOrigin(req, isHttps(req, extHosts()) ? 'https:' : 'http:')) return send(res, 403, { error: 'origin' })
    if (!isJson(req)) return send(res, 415, { error: 'type' })
    if (limited(ip)) return send(res, 429, { error: 'rate' })
    let body
    try { body = await readJson(req, res) } catch { return send(res, 400, { error: 'body' }) }
    if (via === 'tunnel' && !allowTunnel()) return send(res, 403, { error: 'tunnel disabled' })
    const host = String(req.headers.host || '').toLowerCase()
    if (limited(ip)) return send(res, 429, { error: 'rate' })
    const meta = { ua: String(req.headers['user-agent'] || ''), ip, via, host, onEvict: kick }
    const r = body && Object.hasOwn(body, 'handoff') ? store.redeemHandoff(body.handoff, meta) : store.pair(body?.code, meta)
    if (!r) {
      failed(ip)
      log(`配对失败：${ip}（${via}）`)
      return send(res, 403, { error: 'expired' })
    }
    log(`新设备配对：${r.device.name}（${ip}，${via}）`)
    for (const id of r.evicted || []) log(`设备太多，挤掉最久没用的 ${id}`)
    const cookie = `${COOKIE}=${r.cookie}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Strict${isHttps(req, extHosts()) ? '; Secure' : ''}`
    return send(res, 200, { ok: true, device: r.device }, undefined, { 'set-cookie': cookie })
  }

  async function handle(req, res) {
    const parsed = parseRequestUrl(req.url)
    if (!parsed) return send(res, 400, { error: 'url' })
    const { url, pathname } = parsed
    const ip = clientIp(req)
    const ext = extHosts()
    const via = viaOf(req, ext)
    if (via === 'tunnel' && !allowTunnel()) return send(res, 403, { error: 'tunnel disabled' })
    if (pathname === '/__dshm/pair') return pairRoute(req, res, ip, via)
    // 「添加到主屏幕」的 manifest 和图标：浏览器取它们时不一定带 Cookie，里面也没有秘密，不用配对就给
    // 自定义图标（数据目录里的 icon.png）随时可能换：它和 manifest 都不让缓存；默认图标地址带版本号，可以长缓存
    if (pathname === '/__dshm/sw.js') {
      if (req.method !== 'GET') return send(res, 405, { error: 'method' })
      return send(res, 200, swJs(swVersion), 'text/javascript; charset=utf-8', { 'cache-control': 'no-cache' })
    }
    if (pathname === '/__dshm/manifest.webmanifest') return send(res, 200, manifestJson(iconVersion()), 'application/manifest+json; charset=utf-8', { 'cache-control': 'no-cache' })
    const icon = /^\/__dshm\/icon-(\d+)\.png$/.exec(pathname)
    if (icon && ICON_SIZES.includes(Number(icon[1]))) {
      const got = icons ? icons.get(Number(icon[1])) : { png: iconPng(Number(icon[1])), custom: false }
      return send(res, 200, got.png, 'image/png', { 'cache-control': got.custom ? 'no-cache' : 'public, max-age=86400' })
    }
    if (internalPath(req.url || '/')) return send(res, 403, { error: 'forbidden' })

    const dev = store.check(cookieOf(req.headers.cookie, COOKIE), { ip, via })
    if (!dev) {
      if (wantsPage(req)) return send(res, 200, PAIR_PAGE, 'text/html; charset=utf-8', { 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' })
      return send(res, 401, { error: 'not paired' })
    }
    const deviceRoute = Object.hasOwn(deviceRoutes, pathname)
    const protocol = deviceRoute ? (isHttps(req, ext) ? 'https:' : 'http:') : undefined
    if (!sameOrigin(req, protocol)) return send(res, 403, { error: 'cross-origin' })
    // 外网的请求都走 cloudflared 那几条共用的连接：按请求记，移除一台手机不会顺带断掉别的手机
    track(dev, via === 'tunnel' ? res : req.socket)

    if (pathname === '/__dshm/boot.js') return send(res, 200, BOOT_JS, 'text/javascript; charset=utf-8')
    if (pathname === '/__dshm/go') {
      if (req.method !== 'GET') return send(res, 405, { error: 'method' })
      const id = url.searchParams.get('s')
      const headers = { 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' }
      if (!id || !/^[A-Za-z0-9._:@%\/-]{1,160}$/.test(id)) return send(res, 302, '', undefined, { ...headers, location: '/' })
      const value = JSON.stringify(id).replace(/</g, '\\u003c')
      const html = `<!doctype html><meta charset="utf-8"><script>
const id = ${value}
try { sessionStorage.setItem('dshm.targetSession', id) } catch {}
location.replace('/#dshm-session=' + encodeURIComponent(id))
</script>`
      return send(res, 200, html, 'text/html; charset=utf-8', headers)
    }
    const host = String(req.headers.host || '').toLowerCase()
    if (pathname === '/__dshm/me') return send(res, 200, { device: dev, live: live.has(dev.id), ...meExtra(dev, { via, host }) })
    if (deviceRoute) {
      if (req.method !== 'POST') return send(res, 405, { error: 'method' })
      if (!isJson(req)) return send(res, 415, { error: 'type' })
      let body
      try { body = await readJson(req, res) } catch { return send(res, 400, { error: 'body' }) }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'body' })
      if (via === 'tunnel' && !allowTunnel()) return send(res, 403, { error: 'tunnel disabled' })
      if (!store.check(cookieOf(req.headers.cookie, COOKIE), { ip, via })) return send(res, 401, { error: 'not paired' })
      const result = await deviceRoutes[pathname]({ dev, body, via, host, ip })
      return send(res, result.status, result.json)
    }
    if (pathname === '/__dshm/logout' && req.method === 'POST') {
      const carrier = via === 'tunnel' ? res : req.socket
      let persistError = ''
      try { store.remove(dev.id, (id) => kick(id, carrier)) } catch (e) { persistError = String((e && e.message) || e); log(`保存设备登出失败：${persistError}`) }
      const clear = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${isHttps(req, ext) ? '; Secure' : ''}`
      return send(res, 200, persistError ? { ok: true, persistError } : { ok: true }, undefined, { 'set-cookie': clear })
    }
    return proxy(req, res, false, via, url)
  }

  async function proxy(req, res, retried, via, parsedUrl) {
    const p = upstream.port()
    if (!p) return send(res, 503, { error: 'DSH is starting' })
    const authHeader = upstream.authHeader?.()
    const credential = !authHeader && getDshCookie()
    const cookie = await credential
    if (res.destroyed || req.socket.destroyed) return
    const bodyless = req.method === 'GET' || req.method === 'HEAD'
    const forwardPath = parsedUrl ? parsedUrl.pathname + parsedUrl.search : req.url
    const r = http.request({ host: '127.0.0.1', port: p, method: req.method, path: forwardPath, headers: upstreamHeaders(req, p, cookie, { authHeader }) }, (up) => {
      if ((up.statusCode === 401 || up.statusCode === 403) && cookie) {
        if (credential === dshCookie) dshCookie = null // 登录 Cookie 失效（比如 DSH 换了密钥）：下次重换
        if (up.statusCode === 401 && bodyless && !retried) { up.resume(); return proxy(req, res, true, via, parsedUrl) }
      }
      respond(req, res, up, p, via)
    })
    r.on('error', (e) => {
      log(`转发失败 ${req.method} ${req.url}: ${e.message}`)
      if (res.headersSent) res.destroy()
      else send(res, 502, { error: 'DSH unreachable' })
    })
    res.on('close', () => { if (!res.writableFinished) r.destroy() })
    if (bodyless) r.end()
    else req.pipe(r)
  }

  function respond(req, res, up, p, via) {
    const code = up.statusCode || 502
    const h = downstreamHeaders(up.headers, p, req.url || '', code)
    const type = String(up.headers['content-type'] || '')
    const gzip = shouldGzip(req, up.headers, via)
    if (gzip) {
      delete h['content-length']
      h['content-encoding'] = 'gzip'
      h.vary = h.vary ? `${h.vary}, Accept-Encoding` : 'Accept-Encoding'
    }

    /** 原样往下流（first：已经读出来的开头部分） */
    function pass(first) {
      res.writeHead(code, h)
      up.on('error', () => res.destroy())
      let sink = res
      if (gzip) {
        // 每块都同步刷出去：流式的接口响应不会被压缩攒住
        sink = zlib.createGzip({ level: 6, flush: zlib.constants.Z_SYNC_FLUSH })
        sink.on('error', () => res.destroy())
        sink.pipe(res)
      }
      if (first && first.length) sink.write(first)
      up.pipe(sink)
    }

    // 首页：插 boot.js
    if (/^text\/html/i.test(type) && !up.headers['content-encoding'] && req.method === 'GET' && wantsPage(req)) {
      const chunks = []
      let size = 0
      const onData = (c) => {
        chunks.push(c)
        size += c.length
        if (size <= MAX_HTML) return
        // 太大了：不插了，攒下的和剩下的原样流式转发（不截断）
        up.off('data', onData)
        up.off('end', onEnd)
        pass(Buffer.concat(chunks))
      }
      const onEnd = () => {
        if (res.headersSent || res.destroyed) return
        delete h['content-length']
        const html = Buffer.from(injectBoot(Buffer.concat(chunks).toString('utf8'), iconVersion()))
        const out = gzip ? zlib.gzipSync(html) : html
        h['content-length'] = out.length
        res.writeHead(code, h)
        res.end(out)
      }
      up.on('data', onData)
      up.on('end', onEnd)
      up.on('error', () => res.destroy())
      return
    }

    // 事件流：空闲时补注释行保活（只在一条事件结束之后插，不会把事件劈开）
    if (/^text\/event-stream/i.test(type) && !up.headers['content-encoding']) {
      res.writeHead(code, { ...h, 'x-accel-buffering': 'no' })
      if (res.socket) res.socket.setNoDelay(true)
      streamEvents(up, res, { now, pingMs })
      return
    }

    pass()
  }

  async function upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    const parsed = parseRequestUrl(req.url)
    if (!parsed) {
      socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
      return
    }
    const via = viaOf(req, extHosts())
    if (via === 'tunnel' && !allowTunnel()) {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
      return
    }
    const dev = !internalPath(req.url || '/') && store.check(cookieOf(req.headers.cookie, COOKIE), { ip: clientIp(req), via })
    if (!dev || !sameOrigin(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
      return
    }
    const p = upstream.port()
    if (!p) return socket.destroy()
    track(dev, socket)
    let counted = false
    let conn
    let beat
    let handshake
    const incoming = new PassThrough()
    const done = () => {
      clearTimeout(handshake)
      clearInterval(beat)
      incoming.destroy()
      conn?.destroy()
      socket.destroy()
      if (counted) {
        counted = false
        const n = (live.get(dev.id) || 1) - 1
        if (n > 0) live.set(dev.id, n)
        else live.delete(dev.id)
      }
    }
    socket.once('close', done)
    socket.once('end', done)
    // Read while credentials are pending so FIN is observed. Bound early frames by stream backpressure.
    socket.pipe(incoming)
    handshake = setTimeout(done, handshakeMs)
    const authHeader = upstream.authHeader?.()
    const credential = !authHeader && getDshCookie()
    const cookie = await credential
    if (socket.destroyed || incoming.destroyed) return
    conn = net.connect(p, '127.0.0.1')
    conn.once('connect', () => {
      let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`
      for (const [k, v] of Object.entries(upstreamHeaders(req, p, cookie, { upgrade: true, authHeader }))) {
        for (const one of Array.isArray(v) ? v : [v]) raw += `${k}: ${one}\r\n`
      }
      conn.write(raw + '\r\n')
      if (head && head.length) conn.write(head)
      for (const s of [conn, socket]) { s.setKeepAlive(true, 30000); s.setNoDelay(true) }
      const tracker = wsTracker()
      let last = now()
      conn.on('data', (c) => {
        tracker.feed(c)
        if (tracker.frames && !counted) {
          counted = true
          live.set(dev.id, (live.get(dev.id) || 0) + 1)
          clearTimeout(handshake)
        } else if (cookie && credential === dshCookie && [401, 403].includes(tracker.statusCode)) {
          dshCookie = null
        }
        last = now()
        if (!socket.write(c)) { conn.pause(); socket.once('drain', () => conn.resume()) }
      })
      conn.on('end', () => socket.end())
      incoming.pipe(conn)
      // DSH 的下行 WebSocket 自己不发心跳：空闲时网关往手机方向插一个 ping（只在帧边界插），
      // 手机浏览器自动回 pong，整条链路就一直有流量，隧道和运营商不会当成死连接掐掉
      beat = setInterval(() => {
        if (now() - last >= wsPingMs - 500 && tracker.atBoundary()) {
          socket.write(PING_FRAME)
          last = now()
        }
      }, wsPingMs)
    })
    conn.on('error', done)
    conn.on('close', done)
  }

  /** start / stop 按调用顺序排队：关的时候等正在开的那次开完再关；同时开两次只会开一个 */
  function queue(fn) {
    const p = ops.then(fn)
    ops = p.catch(() => {})
    return p
  }

  /** 开始监听；端口被占就换一个随机的 */
  function start(want = 0) {
    return queue(() => listenOn(want))
  }

  async function listenOn(want) {
    if (server) return port
    const s = http.createServer({ requestTimeout: 30 * 60 * 1000, headersTimeout: 60 * 1000 }, (req, res) => {
      handle(req, res).catch((e) => {
        log(`网关出错：${e && e.stack || e}`)
        if (!res.headersSent) send(res, 500, { error: 'gateway' })
        else res.destroy()
      })
    })
    s.on('upgrade', (req, socket, head) => { upgrade(req, socket, head).catch(() => socket.destroy()) })
    s.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)) })
    s.on('clientError', (_e, c) => c.destroy())
    const listen = (p) => new Promise((resolve, reject) => {
      const onErr = (e) => { s.off('listening', onOk); reject(e) }
      const onOk = () => { s.off('error', onErr); resolve() }
      s.once('error', onErr)
      s.once('listening', onOk)
      s.listen(p, '0.0.0.0')
    })
    try {
      // Darwin permits a wildcard bind alongside an existing loopback listener.
      // cloudflared connects to loopback and would reach that other service.
      if (want && process.platform === 'darwin') {
        await new Promise((resolve, reject) => {
          const probe = net.createServer()
          probe.once('error', reject)
          probe.listen(want, '127.0.0.1', () => probe.close(resolve))
        })
      }
      await listen(want)
    } catch (e) {
      if (!want || e.code !== 'EADDRINUSE') throw e
      log(`端口 ${want} 被占用，换一个`)
      await listen(0)
    }
    server = s
    port = s.address().port
    return port
  }

  function stop() {
    return queue(closeAll)
  }

  async function closeAll() {
    dshCookie = null
    if (!server) return
    const s = server
    server = null
    port = 0
    for (const c of sockets) c.destroy()
    sockets.clear()
    byDevice.clear()
    live.clear()
    await new Promise((resolve) => s.close(() => resolve()))
  }

  return {
    start,
    stop,
    kick,
    kickAll,
    /** 这台手机现在有没有开着页面（有 WebSocket 连着） */
    online(id) { return live.has(id) },
    get port() { return port },
    get running() { return !!server },
    /** 测试用：清掉缓存的 DSH 登录 Cookie */
    resetUpstreamCookie() { dshCookie = null },
  }
}
