// 网关 + 配对的脚本测试：起一个假的 DSH（有启动口令 → Cookie、Host/Origin 围栏、事件流、WebSocket），
// 让网关对着它转发。node --test test/
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../lib/store.js'
import { createGateway, COOKIE, upstreamHeaders, downstreamHeaders, phoneCookies, sameOrigin, wsTracker, shouldGzip, internalPath, viaOf, streamEvents } from '../lib/gateway.js'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { BOOT_JS, BOOT_TAG, PAIR_PAGE, injectBoot } from '../lib/pages.js'
import { iconPng } from '../lib/icon.js'

const TOKEN = 'launch-token-xyz'
const BIG_HTML = '<!doctype html><html><head><title>big</title></head><body>' + 'x'.repeat(5 * 1024 * 1024) + '</body></html>'
const TUNNEL = { host: 'a.trycloudflare.com', 'cf-ray': 'x', 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-proto': 'https' }

/** 假 DSH：跟真的一样，没登录 Cookie 一律 401，Host 不是 127.0.0.1 或 Origin 不同源一律 403 */
function fakeDsh() {
  let secret = 'v1'
  const seen = []
  const server = http.createServer((req, res) => {
    const port = server.address().port
    const u = new URL(req.url, 'http://x')
    seen.push({ url: req.url, headers: req.headers })
    if (req.headers.host !== `127.0.0.1:${port}`) { res.writeHead(403); return res.end('host') }
    if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${port}`) { res.writeHead(403); return res.end('origin') }
    if (u.pathname === '/' && u.searchParams.get('token') === TOKEN) {
      res.writeHead(303, { location: './', 'set-cookie': `dsh-auth-abc=${secret}; Path=/; HttpOnly; SameSite=Strict` })
      return res.end()
    }
    if (!String(req.headers.cookie || '').includes(`dsh-auth-abc=${secret}`)) { res.writeHead(401); return res.end('unauthorized') }
    if (u.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end('<!doctype html><html><head><meta charset="utf-8"><title>DSH</title></head><body><div id="root"></div></body></html>')
    }
    if (u.pathname === '/assets/index-AbCd1234.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' })
      return res.end('console.log(1);'.repeat(2000))
    }
    if (u.pathname === '/api/echo') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ headers: req.headers }))
    }
    if (u.pathname === '/api/post') {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('got:' + Buffer.concat(chunks).toString()) })
      return
    }
    if (u.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: hello\n\n')
      return // 之后一直不说话
    }
    if (u.pathname === '/big') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(BIG_HTML)
    }
    if (u.pathname === '/dsh-mobile/panel') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end('{"lan":{"url":"http://x/#pair=SECRET-CODE"}}')
    }
    if (u.pathname === '/redir') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/after`, 'set-cookie': ['dsh-auth-other=1; Path=/', 'pref=dark; Path=/'] })
      return res.end()
    }
    res.writeHead(404)
    res.end()
  })
  server.on('upgrade', (req, socket) => {
    const port = server.address().port
    if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin || !String(req.headers.cookie || '').includes(`dsh-auth-abc=${secret}`)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
      return
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n')
    if (req.url === '/api/quiet') {
      socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69])) // 一帧 "hi"，之后不说话
      return
    }
    socket.on('data', (d) => socket.write('echo:' + d))
  })
  return {
    server,
    seen,
    rotate() { secret = 'v' + (Number(secret.slice(1)) + 1) },
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))),
  }
}

function request(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `192.168.1.5:${port}`, ...headers } }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }))
    })
    r.on('error', reject)
    if (body) r.write(body)
    r.end()
  })
}

async function setup(t, { authUrl = (base) => `${base}/?token=${TOKEN}`, ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-test-'))
  const dsh = fakeDsh()
  const upPort = await dsh.listen()
  const store = createStore({ dir })
  const logs = []
  const gw = createGateway({
    store,
    upstream: { port: () => upPort, authUrl },
    log: (m) => logs.push(m),
    ...opts,
  })
  const port = await gw.start(0)
  t.after(async () => { await gw.stop(); dsh.server.closeAllConnections(); dsh.server.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  // tunnel：模拟从外网隧道（cloudflared 从本机连进来、带 Cloudflare 的头）配对
  const pair = async ({ tunnel = false } = {}) => {
    const code = store.currentCode().value
    const via = tunnel ? { ...TUNNEL, origin: `https://${TUNNEL.host}` } : { origin: `http://192.168.1.5:${port}` }
    const r = await request(port, { method: 'POST', path: '/__dshm/pair', headers: { 'content-type': 'application/json', ...via, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' }, body: JSON.stringify({ code }) })
    assert.equal(r.status, 200, r.text)
    const c = [].concat(r.headers['set-cookie'])[0].split(';')[0]
    return c
  }
  return { dir, dsh, upPort, store, gw, port, pair, logs }
}

test('没配对：网页给配对页，接口 401', async (t) => {
  const { port } = await setup(t)
  const page = await request(port, { headers: { accept: 'text/html', 'sec-fetch-dest': 'document' } })
  assert.equal(page.status, 200)
  assert.match(page.text, /__dshm\/pair/)
  const api = await request(port, { path: '/api/echo', headers: { accept: 'application/json' } })
  assert.equal(api.status, 401)
})

test('配对码：错的 403、对的换 Cookie 且只能用一次', async (t) => {
  const { port, store } = await setup(t)
  const code = store.currentCode().value
  const hdr = { 'content-type': 'application/json', origin: `http://192.168.1.5:${port}` }
  const bad = await request(port, { method: 'POST', path: '/__dshm/pair', headers: hdr, body: JSON.stringify({ code: 'nope-nope-nope' }) })
  assert.equal(bad.status, 403)
  const ok = await request(port, { method: 'POST', path: '/__dshm/pair', headers: hdr, body: JSON.stringify({ code }) })
  assert.equal(ok.status, 200)
  const sc = [].concat(ok.headers['set-cookie'])[0]
  assert.match(sc, new RegExp(`^${COOKIE}=`))
  assert.match(sc, /HttpOnly/)
  assert.match(sc, /SameSite=Strict/)
  assert.doesNotMatch(sc, /Secure/) // 局域网是明文 HTTP
  const again = await request(port, { method: 'POST', path: '/__dshm/pair', headers: hdr, body: JSON.stringify({ code }) })
  assert.equal(again.status, 403)
  assert.equal(store.list().length, 1)
})

test('配对接口：跨站和非 JSON 拒，试太多次 429', async (t) => {
  const { port, store } = await setup(t)
  const code = store.currentCode().value
  const cross = await request(port, { method: 'POST', path: '/__dshm/pair', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ code }) })
  assert.equal(cross.status, 403)
  const form = await request(port, { method: 'POST', path: '/__dshm/pair', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` })
  assert.equal(form.status, 415)
  for (let i = 0; i < 20; i++) await request(port, { method: 'POST', path: '/__dshm/pair', headers: { 'content-type': 'application/json' }, body: '{"code":"wrong-code-123"}' })
  const limited = await request(port, { method: 'POST', path: '/__dshm/pair', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })
  assert.equal(limited.status, 429)
})

test('配对后：首页插 boot.js，转发时 Host/Origin/Cookie 都换成 DSH 要的', async (t) => {
  const { port, pair, dsh, upPort } = await setup(t)
  const c = await pair()
  const page = await request(port, { headers: { accept: 'text/html', 'sec-fetch-dest': 'document', cookie: `${c}; theme=dark` } })
  assert.equal(page.status, 200)
  assert.ok(page.text.includes(BOOT_TAG))
  assert.ok(page.text.indexOf(BOOT_TAG) < page.text.indexOf('<title>'))
  const echo = await request(port, { path: '/api/echo', headers: { cookie: `${c}; theme=dark; dsh-auth-fake=1`, origin: `http://192.168.1.5:${port}`, referer: `http://192.168.1.5:${port}/x` } })
  assert.equal(echo.status, 200)
  const h = JSON.parse(echo.text).headers
  assert.equal(h.host, `127.0.0.1:${upPort}`)
  assert.equal(h.origin, undefined)
  assert.equal(h.referer, undefined)
  assert.match(h.cookie, /theme=dark/)
  assert.match(h.cookie, /dsh-auth-abc=v1/)
  assert.doesNotMatch(h.cookie, new RegExp(`${COOKIE}=`))
  assert.doesNotMatch(h.cookie, /dsh-auth-fake/)
  assert.equal(h['accept-encoding'], 'identity')
  // 启动口令只用了一次
  assert.equal(dsh.seen.filter((s) => s.url.includes('token=')).length, 1)
  const boot = await request(port, { path: '/__dshm/boot.js', headers: { cookie: c } })
  assert.equal(boot.status, 200)
  assert.match(boot.text, /randomUUID/)
})

test('配对后：跨站请求拒；POST 正文照转', async (t) => {
  const { port, pair } = await setup(t)
  const c = await pair()
  const cross = await request(port, { path: '/api/echo', headers: { cookie: c, origin: 'https://evil.example' } })
  assert.equal(cross.status, 403)
  const site = await request(port, { path: '/api/echo', headers: { cookie: c, 'sec-fetch-site': 'cross-site' } })
  assert.equal(site.status, 403)
  const post = await request(port, { method: 'POST', path: '/api/post', headers: { cookie: c, 'content-type': 'text/plain', origin: `http://192.168.1.5:${port}` }, body: 'hi there' })
  assert.equal(post.text, 'got:hi there')
})

test('重定向改成相对地址，DSH 的登录 Cookie 不给手机，别的 Cookie 照给', async (t) => {
  const { port, pair } = await setup(t)
  const c = await pair()
  const r = await request(port, { path: '/redir', headers: { cookie: c } })
  assert.equal(r.status, 302)
  assert.equal(r.headers.location, '/after')
  assert.deepEqual(r.headers['set-cookie'], ['pref=dark; Path=/'])
})

test('DSH 换了登录密钥：网关自动重换 Cookie', async (t) => {
  const { port, pair, dsh } = await setup(t)
  const c = await pair()
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: c } })).status, 200)
  dsh.rotate()
  const r = await request(port, { path: '/api/echo', headers: { cookie: c } })
  assert.equal(r.status, 200)
  assert.match(JSON.parse(r.text).headers.cookie, /dsh-auth-abc=v2/)
})

test('事件流：空闲时补注释行保活', async (t) => {
  const { port, pair } = await setup(t, { pingMs: 150 })
  const c = await pair()
  const got = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `192.168.1.5:${port}`, cookie: c, accept: 'text/event-stream' } }, (res) => {
      let buf = ''
      res.on('data', (d) => { buf += d })
      setTimeout(() => { r.destroy(); resolve({ type: res.headers['content-type'], buf }) }, 500)
    })
    r.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)))
    r.end()
  })
  assert.match(got.type, /event-stream/)
  assert.ok(got.buf.startsWith('data: hello\n\n'))
  assert.match(got.buf, /: dshm\n\n/)
})

function wsConnect(port, cookie, origin, p = '/api/ws') {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`GET ${p} HTTP/1.1\r\nhost: 192.168.1.5:${port}\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-key: x\r\nsec-websocket-version: 13\r\n${origin ? `origin: ${origin}\r\n` : ''}${cookie ? `cookie: ${cookie}\r\n` : ''}\r\n`)
    })
    let buf = ''
    s.on('data', (d) => {
      buf += d
      if (buf.includes('\r\n\r\n')) resolve({ s, head: buf })
    })
    s.on('error', reject)
    s.on('close', () => resolve({ s, head: buf }))
  })
}

test('WebSocket：配对的能升级，没配对的 401；连着就算在线；移除设备立刻断开', async (t) => {
  const { port, pair, store, gw } = await setup(t)
  const no = await wsConnect(port, '', `http://192.168.1.5:${port}`)
  assert.match(no.head, /401/)
  no.s.destroy()
  const c = await pair()
  const id = store.list()[0].id
  assert.equal(gw.online(id), false)
  const yes = await wsConnect(port, c, `http://192.168.1.5:${port}`)
  assert.match(yes.head, /101/)
  assert.equal(gw.online(id), true)
  const echo = await new Promise((resolve) => { yes.s.once('data', (d) => resolve(String(d))); yes.s.write('ping') })
  assert.equal(echo, 'echo:ping')
  const closed = new Promise((resolve) => yes.s.once('close', resolve))
  store.remove(id)
  gw.kick(id)
  await closed
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(gw.online(id), false)
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: c } })).status, 401)
})

test('设备文件里只存哈希；外网地址换了清掉旧地址的设备', async (t) => {
  const { dir, pair, store } = await setup(t)
  const c = await pair()
  const raw = fs.readFileSync(path.join(dir, 'devices.json'), 'utf8')
  assert.ok(!raw.includes(c.split('.')[1]))
  if (process.platform !== 'win32') assert.equal((fs.statSync(path.join(dir, 'devices.json')).mode & 0o777), 0o600) // Windows 没有这套权限位
  const p2 = store.pair(store.currentCode().value, { ua: 'Android Mobile Chrome/1', host: 'old-words.trycloudflare.com', via: 'tunnel' })
  assert.ok(p2)
  assert.equal(store.list().length, 2)
  assert.equal(store.pruneHosts((h) => h.endsWith('.trycloudflare.com') && h !== 'new-words.trycloudflare.com'), 1)
  assert.equal(store.list().length, 1)
})

test('配对码 10 分钟过期', async () => {
  let t = 1000
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-test-'))
  const store = createStore({ dir, now: () => t })
  const code = store.currentCode().value
  t += 10 * 60 * 1000 + 1
  assert.equal(store.pair(code, {}), null)
  assert.notEqual(store.currentCode().value, code)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('纯函数', () => {
  assert.equal(phoneCookies('dshm=a.b; x=1; dsh-auth-q=2; y=3'), 'x=1; y=3')
  assert.equal(sameOrigin({ headers: { host: 'a.trycloudflare.com', origin: 'https://a.trycloudflare.com' } }), true)
  assert.equal(sameOrigin({ headers: { host: '192.168.1.5:18765', origin: 'http://192.168.1.5:18765' } }), true)
  assert.equal(sameOrigin({ headers: { host: '192.168.1.5:18765', origin: 'null' } }), false)
  assert.equal(sameOrigin({ headers: { host: 'x' } }), true)
  const up = upstreamHeaders({ headers: { host: 'h', connection: 'keep-alive', 'transfer-encoding': 'chunked', 'sec-fetch-mode': 'cors', 'x-a': '1' } }, 9, 'dsh-auth-z=1')
  assert.deepEqual(up, { 'x-a': '1', host: '127.0.0.1:9', 'accept-encoding': 'identity', cookie: 'dsh-auth-z=1' })
  const ws = upstreamHeaders({ headers: { host: 'h', connection: 'Upgrade', upgrade: 'websocket', origin: 'http://h' } }, 9, '', { upgrade: true })
  assert.deepEqual(ws, { connection: 'Upgrade', upgrade: 'websocket', host: '127.0.0.1:9' })
  const down = downstreamHeaders({ connection: 'close', location: 'http://localhost:9/a', 'set-cookie': ['dsh-auth-1=x'] }, 9)
  assert.deepEqual(down, { location: '/a' })
  assert.equal(injectBoot('<html><head lang="x"><title>t</title>'), `<html><head lang="x">${BOOT_TAG}<title>t</title>`)
  assert.equal(injectBoot('<p>x</p>'), `${BOOT_TAG}<p>x</p>`)
})

test('WebSocket 空闲：网关在帧边界往手机发 ping', async (t) => {
  const { port, pair } = await setup(t, { wsPingMs: 120 })
  const c = await pair()
  const s = net.connect(port, '127.0.0.1')
  const chunks = []
  s.on('data', (d) => chunks.push(d))
  s.write(`GET /api/quiet HTTP/1.1\r\nhost: 192.168.1.5:${port}\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-key: x\r\nsec-websocket-version: 13\r\norigin: http://192.168.1.5:${port}\r\ncookie: ${c}\r\n\r\n`)
  await new Promise((r) => setTimeout(r, 400))
  s.destroy()
  const all = Buffer.concat(chunks)
  const body = all.subarray(all.indexOf('\r\n\r\n') + 4)
  assert.deepEqual([...body.subarray(0, 4)], [0x81, 0x02, 0x68, 0x69])
  assert.deepEqual([...body.subarray(4, 6)], [0x89, 0x00])
})

test('帧边界：长帧、分块、扩展长度都认得；不是 101 就不插', () => {
  const tr = wsTracker()
  tr.feed(Buffer.from('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n\r\n'))
  assert.equal(tr.atBoundary(), true)
  const big = Buffer.concat([Buffer.from([0x82, 126, 0x01, 0x00]), Buffer.alloc(256, 7)])
  tr.feed(big.subarray(0, 3))
  assert.equal(tr.atBoundary(), false)
  tr.feed(big.subarray(3, 100))
  assert.equal(tr.atBoundary(), false)
  tr.feed(Buffer.concat([big.subarray(100), Buffer.from([0x81, 0x00])]))
  assert.equal(tr.atBoundary(), true)
  const no = wsTracker()
  no.feed(Buffer.from('HTTP/1.1 401 Unauthorized\r\n\r\n'))
  assert.equal(no.atBoundary(), false)
  const split = wsTracker()
  split.feed(Buffer.from('HTTP/1.1 101 OK\r\n\r'))
  split.feed(Buffer.from([0x0a, 0x81, 0x01]))
  assert.equal(split.atBoundary(), false)
  split.feed(Buffer.from([0x41]))
  assert.equal(split.atBoundary(), true)
})

test('隧道来的请求：文本 gzip、哈希资源长缓存；局域网不压', async (t) => {
  const { port, pair } = await setup(t)
  const c = await pair({ tunnel: true })
  const lanCookie = await pair()
  const viaTunnel = { cookie: c, 'accept-encoding': 'gzip, br', 'cf-ray': 'x', 'cf-connecting-ip': '1.2.3.4' }
  const raw = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/assets/index-AbCd1234.js', headers: { host: 'a.trycloudflare.com', ...viaTunnel } }, (res) => {
      const chunks = []
      res.on('data', (d) => chunks.push(d))
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject)
  })
  assert.equal(raw.headers['content-encoding'], 'gzip')
  assert.match(raw.headers['cache-control'], /immutable/)
  assert.equal(zlib.gunzipSync(raw.body).toString(), 'console.log(1);'.repeat(2000))
  assert.ok(raw.body.length < 2000)
  const lan = await request(port, { path: '/assets/index-AbCd1234.js', headers: { cookie: lanCookie, 'accept-encoding': 'gzip' } })
  assert.equal(lan.headers['content-encoding'], undefined)
  assert.match(lan.headers['cache-control'], /immutable/)
  const page = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/', headers: { host: 'a.trycloudflare.com', accept: 'text/html', 'sec-fetch-dest': 'document', ...viaTunnel } }, (res) => {
      const chunks = []
      res.on('data', (d) => chunks.push(d))
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject)
  })
  assert.equal(page.headers['content-encoding'], 'gzip')
  assert.ok(zlib.gunzipSync(page.body).toString().includes(BOOT_TAG))
  assert.equal(shouldGzip({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, { 'content-type': 'text/event-stream' }, 'tunnel'), false)
  assert.equal(shouldGzip({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, { 'content-type': 'application/json' }, 'lan'), false)
  assert.equal(shouldGzip({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, { 'content-type': 'application/json' }, 'tunnel'), true)
  assert.equal(shouldGzip({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, { 'content-type': 'image/png' }, 'tunnel'), false)
})

const idOf = (cookie) => cookie.split('=')[1].split('.')[0]

test('插件自己的接口（设置页带配对码）：配好的手机经网关也读不到，WebSocket 也不行', async (t) => {
  const { port, pair, dsh } = await setup(t)
  const c = await pair()
  for (const p of ['/dsh-mobile/panel', '/dsh-mobile/panel?x=1', '/./dsh-mobile/panel', '/a/../dsh-mobile/panel', '/dsh-mobile', '/dsh-mobile/other']) {
    const r = await request(port, { path: p, headers: { cookie: c } })
    assert.equal(r.status, 403, p)
    assert.doesNotMatch(r.text, /SECRET-CODE/)
  }
  const post = await request(port, { method: 'POST', path: '/dsh-mobile/panel', headers: { cookie: c, 'content-type': 'application/json', origin: `http://192.168.1.5:${port}` }, body: '{"action":"newCode"}' })
  assert.equal(post.status, 403)
  assert.equal(dsh.seen.filter((s) => s.url.includes('dsh-mobile')).length, 0, '一个都没转给 DSH')
  const ws = await wsConnect(port, c, `http://192.168.1.5:${port}`, '/dsh-mobile/panel')
  assert.match(ws.head, /401/)
  ws.s.destroy()
  assert.equal(internalPath('/dsh-mobilex'), false)
  assert.equal(internalPath('/plugins/dsh-mobile/client.js'), false)
})

test('凭证只在配对时那条路上有效：局域网配的上不了外网，外网配的也不能拿到局域网用', async (t) => {
  const { port, pair, store } = await setup(t)
  const lan = await pair()
  const tun = await pair({ tunnel: true })
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: lan } })).status, 200)
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: lan, ...TUNNEL } })).status, 401)
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: tun, ...TUNNEL } })).status, 200)
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: tun } })).status, 401)
  const ws = await wsConnect(port, lan, undefined, '/api/ws')
  assert.match(ws.head, /101/)
  ws.s.destroy()
  const channels = Object.fromEntries(store.list().map((d) => [d.id, d.channel]))
  assert.deepEqual(channels, { [idOf(lan)]: 'lan', [idOf(tun)]: 'tunnel' })
})

test('旧版（0.2.0）配的设备没有来路记录：按配对时的地址补，外网配的照样能从外网用', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-test-'))
  const secret = 'old-secret'
  const hash = crypto.createHash('sha256').update(secret).digest('hex')
  const old = (id, host) => ({ id, name: 'iPhone', hash, ...(host === undefined ? {} : { host }), created: 1, lastSeen: 1, lastIp: '', via: 'lan' })
  fs.writeFileSync(path.join(dir, 'devices.json'), JSON.stringify([old('tun', 'some-words.trycloudflare.com'), old('lan', '192.168.1.5:18765'), old('nohost')]))
  const store = createStore({ dir })
  assert.equal(store.check('tun.' + secret, { via: 'tunnel' }).id, 'tun')
  assert.equal(store.check('tun.' + secret, { via: 'lan' }), null)
  assert.equal(store.check('lan.' + secret, { via: 'lan' }).id, 'lan')
  assert.equal(store.check('lan.' + secret, { via: 'local' }).id, 'lan')
  assert.equal(store.check('lan.' + secret, { via: 'tunnel' }), null)
  assert.equal(store.check('nohost.' + secret, { via: 'lan' }).id, 'nohost')
  assert.equal(store.check('nohost.' + secret, { via: 'tunnel' }), null)
  assert.deepEqual(Object.fromEntries(store.list().map((d) => [d.id, d.channel])), { tun: 'tunnel', lan: 'lan', nohost: 'lan' })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('DSH 的登录服务一开始没好：不把空结果缓存住，好了以后就能用；网关关了再开会重换', async (t) => {
  let ready = false
  const { port, pair, dsh, gw } = await setup(t, { authUrl: (base) => (ready ? `${base}/?token=${TOKEN}` : undefined) })
  const c = await pair()
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: c } })).status, 401)
  ready = true
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: c } })).status, 200)
  assert.equal(dsh.seen.filter((s) => s.url.includes('token=')).length, 1)
  await gw.stop()
  const p2 = await gw.start(0)
  assert.equal((await request(p2, { path: '/api/echo', headers: { cookie: c } })).status, 200)
  assert.equal(dsh.seen.filter((s) => s.url.includes('token=')).length, 2, '关掉时清了缓存，重开后重新换')
})

const listening = (port) => new Promise((r) => { const c = net.connect(port, '127.0.0.1'); c.once('connect', () => { c.destroy(); r(true) }); c.once('error', () => r(false)) })

test('网关启停并发：同时开两次只开一个；开到一半就关，关完不留监听', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-test-'))
  const gw = createGateway({ store: createStore({ dir }), upstream: { port: () => undefined, authUrl: () => undefined } })
  const [a, b] = await Promise.all([gw.start(0), gw.start(0)])
  assert.equal(a, b)
  await gw.stop()
  assert.equal(await listening(a), false)
  const starting = gw.start(0)
  const stopping = gw.stop()
  const p = await starting
  await stopping
  assert.equal(gw.running, false)
  assert.equal(await listening(p), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('外网请求共用 cloudflared 的连接：移除一台手机不会断掉另一台正在进行的请求', async (t) => {
  const { port, pair, gw } = await setup(t)
  const a = await pair({ tunnel: true })
  const b = await pair({ tunnel: true })
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }) // 跟 cloudflared 一样复用同一条连接
  t.after(() => agent.destroy())
  const get = (cookie, p) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, agent, headers: { ...TUNNEL, cookie } }, resolve)
    r.on('error', reject)
    r.end()
  })
  const ra = await get(a, '/api/echo')
  ra.resume()
  await new Promise((r) => ra.on('end', r))
  const rb = await get(b, '/api/events')
  assert.equal(rb.req.reusedSocket, true, 'B 的请求用的是 A 用过的那条连接')
  let closed = false
  rb.on('data', () => {})
  rb.on('close', () => { closed = true })
  rb.on('error', () => {})
  gw.kick(idOf(a))
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(closed, false, 'A 被移除，B 的事件流还在')
  gw.kick(idOf(b))
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(closed, true, '移除 B 才断 B')
})

test('超过 4MB 的首页：不插 boot.js，原样完整转发（不截断）', async (t) => {
  const { port, pair } = await setup(t)
  const c = await pair()
  const r = await request(port, { path: '/big', headers: { cookie: c, accept: 'text/html', 'sec-fetch-dest': 'document' } })
  assert.equal(r.status, 200)
  assert.equal(r.text.length, BIG_HTML.length)
  assert.equal(r.text, BIG_HTML)
  assert.ok(!r.text.includes(BOOT_TAG))
})

test('超过 4MB 的首页走隧道：gzip 后原样完整转发', async (t) => {
  const { port, pair } = await setup(t)
  const c = await pair({ tunnel: true })
  const z = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/big', headers: { ...TUNNEL, cookie: c, accept: 'text/html', 'sec-fetch-dest': 'document', 'accept-encoding': 'gzip' } }, (res) => {
      const chunks = []
      res.on('data', (d) => chunks.push(d))
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject)
  })
  assert.equal(z.headers['content-encoding'], 'gzip')
  assert.equal(zlib.gunzipSync(z.body).toString(), BIG_HTML)
})

test('设备配满被挤掉：它开着的 WebSocket 立刻断；全部移除连不在列表里的也断', async (t) => {
  const { port, pair, store, gw } = await setup(t)
  const e = await pair()
  const ws = await wsConnect(port, e, `http://192.168.1.5:${port}`)
  assert.match(ws.head, /101/)
  const closed = new Promise((r) => ws.s.once('close', r))
  for (let i = 0; i < 20; i++) await pair()
  await closed
  assert.equal(store.list().length, 20)
  assert.ok(!store.list().some((d) => d.id === idOf(e)))
  assert.equal((await request(port, { path: '/api/echo', headers: { cookie: e } })).status, 401)

  const x = await pair()
  const ws2 = await wsConnect(port, x, `http://192.168.1.5:${port}`)
  assert.match(ws2.head, /101/)
  const closed2 = new Promise((r) => ws2.s.once('close', r))
  store.remove(idOf(x)) // 已经不在列表里了
  store.removeAll()
  gw.kickAll()
  await closed2
})

test('配对时刚好满了：挤掉的是最久没用的，不是刚配上的这台', () => {
  let now = 1000
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-test-'))
  const store = createStore({ dir, now: () => now })
  const ids = []
  for (let i = 0; i < 20; i++) ids.push(store.pair(store.currentCode().value, {}).device.id)
  const r = store.pair(store.currentCode().value, {}) // 同一毫秒
  assert.deepEqual(r.evicted, [ids[0]])
  assert.ok(store.list().some((d) => d.id === r.device.id))
  now += 1
  assert.ok(store.check(r.cookie, {}))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/assets/ 出错的响应不加一年缓存', async (t) => {
  const { port, pair } = await setup(t)
  const c = await pair()
  const miss = await request(port, { path: '/assets/missing-AbCd1234.js', headers: { cookie: c } })
  assert.equal(miss.status, 404)
  assert.equal(miss.headers['cache-control'], undefined)
  assert.equal(downstreamHeaders({}, 9, '/assets/x-AbCd1234.js', 500)['cache-control'], undefined)
  assert.match(downstreamHeaders({}, 9, '/assets/x-AbCd1234.js', 304)['cache-control'], /immutable/)
})

test('添加到主屏幕：manifest 和图标不用配对就给；首页带上图标标签和手机排版', async (t) => {
  const { port, pair } = await setup(t)
  const man = await request(port, { path: '/__dshm/manifest.webmanifest' })
  assert.equal(man.status, 200)
  assert.match(man.headers['content-type'], /manifest\+json/)
  const m = JSON.parse(man.text)
  assert.equal(m.display, 'standalone')
  assert.equal(m.start_url, '/')
  for (const size of [180, 192, 512]) {
    const r = await new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: `/__dshm/icon-${size}.png`, headers: { host: `192.168.1.5:${port}` } }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }))
    }))
    assert.equal(r.status, 200)
    assert.equal(r.type, 'image/png')
    assert.equal(r.body.subarray(1, 4).toString(), 'PNG')
    assert.equal(r.body.readUInt32BE(16), size) // IHDR 宽
  }
  assert.equal((await request(port, { path: '/__dshm/icon-64.png' })).status, 401) // 别的尺寸不给
  const c = await pair()
  const page = await request(port, { headers: { accept: 'text/html', 'sec-fetch-dest': 'document', cookie: c } })
  assert.ok(page.text.indexOf('rel="manifest" href="/__dshm/manifest.webmanifest"') < page.text.indexOf('<title>'))
  assert.match(page.text, /apple-touch-icon/)
  const boot = await request(port, { path: '/__dshm/boot.js', headers: { cookie: c } })
  assert.match(boot.text, /max-width: 760px/)
  assert.match(boot.text, /data-sidebar-collapsed/)
  new Function(boot.text) // 语法没问题
})

test('自定义主屏图标：数据目录放 icon.png 就用它；不合格或删掉就回到默认（#2）', async (t) => {
  const { dir, port, pair, logs } = await setup(t)
  const getIcon = (size, q = '') => new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: `/__dshm/icon-${size}.png${q}`, headers: { host: `192.168.1.5:${port}` } }, (res) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: Buffer.concat(chunks) }))
  }))
  const versionOf = async () => {
    const c = await pair()
    const page = await request(port, { headers: { accept: 'text/html', 'sec-fetch-dest': 'document', cookie: c } })
    const v = /apple-touch-icon" href="\/__dshm\/icon-180\.png\?v=([^"]+)"/.exec(page.text)
    const man = JSON.parse((await request(port, { path: '/__dshm/manifest.webmanifest' })).text)
    assert.ok(v, '首页的图标地址带版本号')
    assert.ok(man.icons.every((i) => i.src.endsWith(`?v=${v[1]}`)), 'manifest 里的图标和首页同一个版本')
    return v[1]
  }
  const def = await getIcon(180)
  assert.match(def.cache, /max-age=86400/) // 默认图标可以长缓存
  const v0 = await versionOf()

  // 放一张自定义的（随便一个合法的 PNG：拿 512 的默认图标改一个字节当「另一张图」）
  const mine = Buffer.from(iconPng(512))
  mine[mine.length - 20] ^= 1
  const file = path.join(dir, 'icon.png')
  fs.writeFileSync(file, mine)
  for (const size of [180, 192, 512]) {
    const r = await getIcon(size, '?v=whatever')
    assert.equal(r.status, 200)
    assert.ok(r.body.equals(mine), `${size}：给的是自定义那张`)
    assert.equal(r.cache, 'no-cache')
  }
  const v1 = await versionOf()
  assert.notEqual(v1, v0, '换了图标，地址版本跟着变')

  // 不是 PNG：不用，记一句；同一个文件不反复记
  fs.writeFileSync(file, 'not a png at all, just text')
  const bad = await getIcon(180)
  assert.ok(bad.body.equals(def.body), '不是 PNG 就用默认的')
  await getIcon(192)
  assert.equal(logs.filter((m) => m.includes('不是 PNG')).length, 1, logs.join('\n'))

  // 超过 2 MB：不用
  const big = Buffer.concat([mine, Buffer.alloc(2 * 1024 * 1024)])
  fs.writeFileSync(file, big)
  assert.ok((await getIcon(180)).body.equals(def.body), '太大就用默认的')
  assert.ok(logs.some((m) => m.includes('超过 2 MB')))

  // 删掉：回到默认，版本也回去
  fs.rmSync(file)
  assert.ok((await getIcon(180)).body.equals(def.body))
  assert.equal(await versionOf(), v0)
})

test('默认图标：不透明、四角是背景色、中间是白色机身', () => {
  const png = iconPng(64)
  assert.equal(png.readUInt32BE(16), 64)
  // 解出像素看几个点（RGBA、不做行过滤）
  const idat = []
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o)
    const type = png.toString('ascii', o + 4, o + 8)
    if (type === 'IDAT') idat.push(png.subarray(o + 8, o + 8 + len))
    o += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const px = (x, y) => [...raw.subarray(y * (64 * 4 + 1) + 1 + x * 4, y * (64 * 4 + 1) + 1 + x * 4 + 4)]
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) assert.equal(px(x, y)[3], 255)
  const corner = px(0, 0)
  assert.ok(corner[2] > 200 && corner[0] < 120, `左上角是蓝的 ${corner}`)
  assert.deepEqual(px(32, 13).slice(0, 3), [255, 255, 255]) // 机身上边框
})

test('仅信任本机反代的 HTTPS 头，两代认证都剥离手机提交的网关凭证', () => {
  for (const headers of [{ 'x-forwarded-proto': 'https' }, { forwarded: 'for=client;proto="https"' }, { 'x-forwarded-host': 'device.test' }, { 'cf-ray': 'x' }]) {
    assert.equal(viaOf({ headers, socket: { remoteAddress: '::1' } }), 'tunnel')
    assert.equal(viaOf({ headers, socket: { remoteAddress: '192.168.0.1' } }), 'lan')
  }
  assert.equal(viaOf({ headers: { 'x-forwarded-host': 'device.test', 'x-forwarded-proto': 'http' }, socket: { remoteAddress: '127.0.0.1' } }), 'local')
  const req = { headers: { 'X-Dsh-Mobile-Auth': 'from-phone', cookie: 'pref=1; dsh-auth-1=bad' } }
  for (const upgrade of [true, false]) {
    const legacy = upstreamHeaders(req, 1, 'dsh-auth-x=owned', { upgrade })
    assert.ok(!Object.values(legacy).includes('from-phone'))
    assert.equal(legacy.cookie, 'pref=1; dsh-auth-x=owned')
    const modern = upstreamHeaders(req, 1, 'dsh-auth-x=old', { upgrade, authHeader: { 'x-dsh-mobile-auth': 'from-gateway' } })
    assert.equal(modern['x-dsh-mobile-auth'], 'from-gateway')
    assert.equal(modern.cookie, 'pref=1')
  }
})

test('SSE 慢读端暂停上游，drain 后恢复，等待 drain 时断开会清理心跳和监听', async () => {
  const up = new EventEmitter(), res = new EventEmitter()
  const writes = []
  let pauses = 0, resumes = 0, destroyed = false
  up.pause = () => { pauses++ }
  up.resume = () => { resumes++ }
  up.destroy = () => { destroyed = true }
  res.write = (c) => { writes.push(c); return false }
  streamEvents(up, res, { pingMs: 5 })
  up.emit('data', Buffer.from('data: first\n\n'))
  assert.equal(pauses, 1)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(writes.length, 1)
  res.emit('drain')
  assert.equal(resumes, 1)
  up.emit('data', Buffer.from('data: second\n\n'))
  res.emit('close')
  assert.equal(destroyed, true)
  assert.equal(res.listenerCount('drain'), 0)
  assert.equal(up.listenerCount('data'), 0)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(writes.length, 2)
})

test('只有完整 101 才算在线，TCP 连上但未收完头仍会超时', async (t) => {
  const { port, pair, dsh, gw } = await setup(t, { handshakeMs: 180 })
  const c = await pair()
  dsh.server.removeAllListeners('upgrade')
  const upgrading = once(dsh.server, 'upgrade')
  const first = wsConnect(port, c)
  const [, up] = await upgrading
  up.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(gw.online(idOf(c)), false)
  const incomplete = await first
  assert.doesNotMatch(incomplete.head, /\r\n\r\n/)
  assert.equal(gw.online(idOf(c)), false)
  up.destroy()
  const next = once(dsh.server, 'upgrade')
  const second = wsConnect(port, c)
  const [, complete] = await next
  complete.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n')
  const accepted = await second
  assert.equal(gw.online(idOf(c)), true)
  complete.destroy()
  accepted.s.destroy()
})

test('WS 上游拒绝缓存的旧 Cookie 后，下次重连重新换证', async (t) => {
  const { port, dsh, pair, gw } = await setup(t)
  const c = await pair()
  await request(port, { path: '/api/echo', headers: { cookie: c } })
  const original = dsh.server.listeners('upgrade')[0]
  for (const status of [401, 403]) {
    dsh.rotate()
    dsh.server.removeAllListeners('upgrade')
    dsh.server.once('upgrade', (_req, socket) => socket.end(`HTTP/1.1 ${status} Denied\r\n\r\n`))
    const no = await wsConnect(port, c)
    assert.match(no.head, new RegExp(String(status)))
    assert.equal(gw.online(idOf(c)), false)
    dsh.server.on('upgrade', original)
    const yes = await wsConnect(port, c)
    assert.match(yes.head, /101/)
    const closed = once(yes.s, 'close')
    gw.kick(idOf(c))
    await closed
    no.s.destroy()
  }
  assert.equal(dsh.seen.filter((r) => r.url.includes('?token=')).length, 3)
})

test('手机在 Cookie 等待期断开后不再向上游建立 WS', async (t) => {
  const { port, dsh, pair, gw } = await setup(t)
  const c = await pair()
  dsh.server.removeAllListeners('request')
  const minting = once(dsh.server, 'request')
  let upgrades = 0
  dsh.server.on('upgrade', () => { upgrades++ })
  const s = net.connect(port, '127.0.0.1')
  await once(s, 'connect')
  s.write(`GET /api/ws HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${c}\r\n\r\n`)
  const [, res] = await minting
  const closed = once(s, 'close')
  s.destroy()
  await closed
  await new Promise((r) => setTimeout(r, 20))
  res.writeHead(303, { 'set-cookie': 'dsh-auth-mint=credential' })
  res.end()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(upgrades, 0)
  assert.equal(gw.online(idOf(c)), false)
})

test('通知直达会话：PAIR_PAGE 和 BOOT_JS 保存并清理 dshm-session，保留其他 hash 参数', async () => {
  const vm = await import('node:vm')
  const makeEnv = (hash) => {
    const store = new Map()
    const replaced = []
    const events = []
    const listeners = new Map()
    const loc = { pathname: '/', search: '', hash, replace: () => {} }
    const win = {
      crypto: { randomUUID: () => 'u' },
      location: loc,
      navigator: { language: 'zh-CN', userAgent: 'Mozilla/5.0' },
      sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
      history: { state: { keep: 1 }, replaceState: (st, _t, url) => { replaced.push({ st, url }); loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '' } },
      CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
      dispatchEvent: (e) => events.push(e),
      addEventListener: (k, fn) => { const a = listeners.get(k) || []; a.push(fn); listeners.set(k, a) },
      matchMedia: () => ({ matches: false }),
      document: {
        documentElement: { setAttribute: () => {}, appendChild: () => {} },
        head: { appendChild: () => {} },
        createElement: () => ({ setAttribute: () => {}, textContent: '' }),
        addEventListener: () => {},
        getElementById: () => ({ textContent: '', hidden: false }),
      },
      fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
    }
    win.window = win
    return { win, store, replaced, events, listeners, loc }
  }

  // BOOT_JS：保留其他 hash 参数和 history.state，支持初始加载与 hashchange
  const b = makeEnv('#keep=1&dshm-session=sess%2F42')
  vm.runInNewContext(BOOT_JS, b.win)
  assert.equal(b.store.get('dshm.targetSession'), 'sess/42')
  assert.equal(b.replaced.at(-1).url, '/#keep=1')
  assert.deepEqual(b.replaced.at(-1).st, { keep: 1 })
  assert.equal(b.events.at(-1)?.type, 'dshm:session')
  assert.equal(b.events.at(-1)?.detail, 'sess/42')

  b.loc.hash = '#dshm-session=next_99'
  for (const fn of b.listeners.get('hashchange') || []) fn()
  assert.equal(b.store.get('dshm.targetSession'), 'next_99')
  assert.equal(b.replaced.at(-1).url, '/')
  assert.equal(b.events.at(-1)?.detail, 'next_99')

  // PAIR_PAGE：配对前先把 dshm-session 存进 sessionStorage；无 #pair= 时先同源查 /__dshm/me 避免跨站通知误弹配对页
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAIR_PAGE)?.[1]
  assert.ok(script)
  const p = makeEnv('#pair=ABCDEFGH12345678&dshm-session=from-pair')
  vm.runInNewContext(script, p.win)
  assert.equal(p.store.get('dshm.targetSession'), 'from-pair')

  const p2 = makeEnv('#dshm-session=from-web-notify')
  let redirected = ''
  p2.loc.replace = (u) => { redirected = u }
  p2.win.fetch = (u) => Promise.resolve({ ok: u === '/__dshm/me', json: () => Promise.resolve({ device: { id: 'd1' } }) })
  vm.runInNewContext(script, p2.win)
  await new Promise((r) => setImmediate(r))
  assert.equal(p2.store.get('dshm.targetSession'), 'from-web-notify')
  assert.equal(redirected, '/')
})

test('internalPath 拦住双斜杠、百分号编码、大小写和反斜杠绕过，WS 非法路径默认拒绝', async (t) => {
  const { port, dsh, pair } = await setup(t)
  const c = await pair()
  const attacks = [
    '//dsh-mobile/panel',
    '/%64sh-mobile/panel',
    '/dsh-mobile%2fpanel',
    '/dsh%2dmobile/panel',
    '/%2564sh-mobile/panel',
    '/dsh-mobile/../dsh-mobile/panel',
    '/DSH-MOBILE/panel',
    '/\\dsh-mobile/panel',
    '/%ZZ/panel',
  ]
  for (const p of attacks) {
    assert.equal(internalPath(p), true, `internalPath should block ${p}`)
    const r = await request(port, { path: p, headers: { cookie: c } })
    assert.ok(r.status === 400 || r.status === 403, `HTTP ${p} got ${r.status}`)
    const s = net.connect(port, '127.0.0.1')
    await once(s, 'connect')
    s.write(`GET ${p} HTTP/1.1\r\nHost: 192.168.1.5:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${c}\r\n\r\n`)
    const [head] = await once(s, 'data')
    assert.match(head.toString(), /^HTTP\/1\.1 (400|401) /, `WS ${p} got ${head.toString().slice(0, 40)}`)
    s.destroy()
  }
  assert.equal(dsh.seen.filter((r) => /dsh-mobile|panel/i.test(r.url)).length, 0)
  // 合法的 %25（如文件名 100%.txt 编码成 100%25.txt）和查询串里的 Windows 路径反斜杠都能正常转给上游
  const okPct = await request(port, { path: '/api/files/100%25.txt', headers: { cookie: c } })
  assert.equal(okPct.status, 404)
  assert.ok(dsh.seen.some((r) => r.url === '/api/files/100%25.txt'))
  const okWinQuery = await request(port, { path: '/api/echo?path=C:\\work\\notes.txt', headers: { cookie: c } })
  assert.equal(okWinQuery.status, 200)
})

test('手机登出在 HTTPS 下清 Secure Cookie，写盘失败仍返回 200 并清 Cookie；自有反代 Host 兜底判为 tunnel；仅 Wi-Fi 拦截外网流量', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-logout-'))
  const store = createStore({ dir })
  const dsh = await fakeDsh()
  let tunnelAllowed = true
  const gw = createGateway({
    store,
    upstream: { port: () => dsh.port, authUrl: () => undefined },
    customHost: () => 'custom.example.org',
    allowTunnel: () => tunnelAllowed,
  })
  const port = await gw.start(0)
  t.after(async () => { await gw.stop(); dsh.server.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  // 模拟 bare nginx proxy_pass 没传 X-Forwarded-Proto，但 Host 是已配置的 custom HTTPS 域名
  const fakeReq = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'custom.example.org' } }
  assert.equal(viaOf(fakeReq, 'custom.example.org'), 'tunnel')
  assert.equal(viaOf(fakeReq, ''), 'local')

  const code = store.currentCode().value
  const pairRes = await request(port, {
    method: 'POST', path: '/__dshm/pair',
    headers: { host: 'custom.example.org', origin: 'https://custom.example.org', 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  assert.equal(pairRes.status, 200)
  const setCookie = String(pairRes.headers['set-cookie'] || '')
  assert.match(setCookie, /;\s*Secure\b/)
  const cookie = setCookie.split(';')[0]

  // 切到「仅同一 Wi-Fi」（allowTunnel=false）后，保留 X-Forwarded-Proto: https 的自有反代请求、配对和 WS 一律 403
  tunnelAllowed = false
  assert.equal((await request(port, { path: '/api/echo', headers: { host: 'custom.example.org', 'x-forwarded-proto': 'https', cookie } })).status, 403)
  assert.equal((await request(port, { method: 'POST', path: '/__dshm/pair', headers: { host: 'custom.example.org', origin: 'https://custom.example.org', 'x-forwarded-proto': 'https', 'content-type': 'application/json' }, body: '{"code":"x"}' })).status, 403)
  const wsBlocked = net.connect(port, '127.0.0.1')
  await once(wsBlocked, 'connect')
  wsBlocked.write(`GET /api/ws HTTP/1.1\r\nHost: custom.example.org\r\nX-Forwarded-Proto: https\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${cookie}\r\n\r\n`)
  const [wsHead] = await once(wsBlocked, 'data')
  assert.match(wsHead.toString(), /^HTTP\/1\.1 403 /)
  wsBlocked.destroy()
  tunnelAllowed = true

  // 制造写盘失败，/__dshm/logout 仍必须清内存、清 Secure Cookie、返回 200 并附带 persistError
  const blocker = path.join(dir, `devices.json.${process.pid}.tmp`)
  fs.mkdirSync(blocker)
  t.after(() => { try { fs.rmdirSync(blocker) } catch {} })
  const out = await request(port, {
    method: 'POST', path: '/__dshm/logout',
    headers: { host: 'custom.example.org', origin: 'https://custom.example.org', cookie },
  })
  assert.equal(out.status, 200)
  assert.ok(JSON.parse(out.text).persistError)
  assert.match(String(out.headers['set-cookie'] || ''), /Max-Age=0.*Secure/)
  assert.equal(store.check(cookie.split('=')[1], { via: 'tunnel' }), null)
})

test('公开 SW 限于插件作用域，设备 API 校验 Cookie、来源、方法、媒体类型与 4096 字节上限', async (t) => {
  const received = []
  const route = '/__dshm/push/subscribe'
  const { port, pair } = await setup(t, {
    swVersion: 'v-test-7',
    meExtra: (dev, { host, via }) => ({ push: { id: dev.id, host, via } }),
    deviceRoutes: { [route]: (args) => { received.push(args); return { status: 201, json: { ok: true } } } },
  })
  const sw = await request(port, { path: '/__dshm/sw.js' })
  assert.equal(sw.status, 200)
  assert.match(sw.text, /v-test-7/)
  assert.equal(sw.headers['content-type'], 'text/javascript; charset=utf-8')
  assert.equal(sw.headers['cache-control'], 'no-cache')
  assert.equal(sw.headers['x-content-type-options'], 'nosniff')
  assert.equal(sw.headers['service-worker-allowed'], undefined)
  const cookie = await pair({ tunnel: true })
  const headers = { ...TUNNEL, cookie, origin: 'https://' + TUNNEL.host, 'content-type': 'application/json; charset=utf-8' }
  const post = (override, body = '{}', method = 'POST') => request(port, { path: route, method, headers: { ...headers, ...override }, body })
  assert.equal((await post({ cookie: '' })).status, 401)
  assert.equal((await post({ origin: 'https://other.example' })).status, 403)
  assert.equal((await post({ origin: 'http://' + TUNNEL.host })).status, 403)
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await post({}, null, 'GET')).status, 405)
  assert.equal((await post({ 'content-type': 'application/json-patch+json' })).status, 415)
  for (const invalid of ['{', 'null', '[]', JSON.stringify({ v: 'x'.repeat(4096) })]) assert.equal((await post({}, invalid)).status, 400)
  assert.equal(received.length, 0)
  assert.equal((await post({}, '{"v":12}')).status, 201)
  const [r] = received
  assert.deepEqual([r.dev.id, r.via, r.host, r.ip, r.body], [cookie.split(/[=.]/)[1], 'tunnel', TUNNEL.host, TUNNEL['cf-connecting-ip'], { v: 12 }])
  const me = JSON.parse((await request(port, { path: '/__dshm/me', headers })).text)
  assert.deepEqual(me.push, { id: r.dev.id, host: r.host, via: r.via })
  assert.equal(me.live, false)
})

test('配对和设备接口遇到超限正文会立即返回并关闭连接，无需客户端发完正文', async (t) => {
  const route = '/__dshm/push/subscribe'
  const { port, pair } = await setup(t, { deviceRoutes: { [route]: () => assert.fail('超限请求进入了处理器') } })
  const cookie = await pair()
  for (const path of ['/__dshm/pair', route]) {
    const declared = path === '/__dshm/pair'
    const headers = { cookie, connection: 'keep-alive', 'content-type': 'application/json',
      ...(declared ? { 'content-length': '4097' } : { 'transfer-encoding': 'chunked' }) }
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers })
    req.setTimeout(3000, () => req.destroy(new Error('等待超限响应超时')))
    const response = once(req, 'response')
    const [socket] = await once(req, 'socket')
    const closed = once(socket, 'close')
    req.flushHeaders()
    if (!declared) req.write(Buffer.alloc(4097, 32))
    const [res] = await response
    const chunks = []
    for await (const chunk of res) chunks.push(chunk)
    assert.equal(res.statusCode, 400)
    assert.equal(res.headers.connection, 'close')
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { error: 'body' })
    await closed
  }
})

test('已配对的通知跳转页先保存合法会话再跳转，参数缺失或无效时返回首页', async (t) => {
  const { runInNewContext } = await import('node:vm')
  const { port, pair } = await setup(t)
  const route = '/__dshm/go'
  assert.equal((await request(port, { path: route + '?s=abc' })).status, 401)
  const headers = { cookie: await pair() }
  assert.equal((await request(port, { path: route, method: 'POST', headers })).status, 405)
  for (const session of ['a._:@%/-Z9', 'x'.repeat(160)]) {
    const res = await request(port, { path: route + '?s=' + encodeURIComponent(session), headers })
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /^text\/html/)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.headers['referrer-policy'], 'no-referrer')
    assert.equal(res.headers['x-frame-options'], 'DENY')
    const script = /<script>([\s\S]+)<\/script>/.exec(res.text)[1]
    const calls = []
    const location = { replace: (url) => calls.push(url) }
    runInNewContext(script, { sessionStorage: { setItem: (...args) => calls.push(args) }, location })
    const url = '/#dshm-session=' + encodeURIComponent(session)
    assert.deepEqual(calls, [['dshm.targetSession', session], url])
    runInNewContext(script, { location })
    assert.equal(calls[2], url)
  }
  for (const value of [null, '', 'x'.repeat(161), 'a b', 'a<b', 'a\nb', '新']) {
    const res = await request(port, { path: route + (value === null ? '' : '?s=' + encodeURIComponent(value)), headers })
    assert.equal(res.status, 302)
    assert.equal(res.headers.location, '/')
    assert.equal(res.text, '')
  }
})

test('交接码换独立设备 Cookie；拒绝不同 host/通道，登出清订阅且不影响原设备', async (t) => {
  let enabled = true
  const { port, pair, store } = await setup(t, { allowTunnel: () => enabled })
  const original = await pair({ tunnel: true })
  const owner = store.list()[0]
  const { code } = store.createHandoff(owner.id, { channel: 'tunnel', host: TUNNEL.host })
  const endpoint = '/__dshm/pair'
  const post = (headers) => request(port, { path: endpoint, method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ handoff: code }) })
  assert.match(code, /^\d{6}$/)
  assert.equal((await post({ ...TUNNEL, host: 'b.trycloudflare.com' })).status, 403)
  assert.equal((await post({ host: TUNNEL.host })).status, 403)
  enabled = false
  assert.equal((await post(TUNNEL)).status, 403)
  enabled = true
  const response = await post(TUNNEL)
  assert.equal(response.status, 200)
  const next = response.headers['set-cookie'][0].split(';')[0]
  assert.notEqual(next, original)
  assert.match(response.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Secure/)
  assert.equal((await post(TUNNEL)).status, 403)
  const newId = JSON.parse(response.text).device.id
  store.upsertSub({ deviceId: newId, endpoint: 'https://fcm.googleapis.com/logout' })
  const result = await request(port, { path: '/__dshm/logout', method: 'POST', headers: { ...TUNNEL, cookie: next } })
  assert.equal(result.status, 200)
  assert.deepEqual(store.listSubs(), [])
  assert.deepEqual(createStore({ dir: store.dir }).listSubs(), [])
  assert.equal((await request(port, { path: '/__dshm/me', headers: { ...TUNNEL, cookie: original } })).status, 200)
})
