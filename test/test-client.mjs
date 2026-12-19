/**
 * 前端单测（不用开 DSH、不用浏览器）：
 *   node --test test/test-client.mjs
 *
 *   - lib/sw.js：Service Worker 在 VM 沙箱里收推送 / 点通知 / 续订；PUSH_JS 的 9 种状态和 enable / disable / test / sync
 *   - lib/pages.js：配对页（交接码、网络失败保留配对码重试、配对成功后的推送邀请）和 boot.js（SW 消息桥、连接胶囊）
 *   - lib/client.js：用一个极简 React（带 hooks、effects、按路径保存状态）把桌面四张卡、顶栏弹窗、手机两张卡真实渲染并点按钮
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { swJs, PUSH_JS } from '../lib/sw.js'
import { PAIR_PAGE, BOOT_JS } from '../lib/pages.js'

const tick = () => new Promise((r) => setImmediate(r))
/** VM 沙箱里造的对象原型不同：比较前转成普通 JSON */
const plain = (x) => JSON.parse(JSON.stringify(x))
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await tick() }

// ── 通用：可控定时器 ─────────────────────────────────────────────────────

function fakeTimers() {
  let id = 0
  const queue = new Map()
  const api = {
    setTimeout: (fn, ms = 0) => { queue.set(++id, { fn, ms, every: 0 }); return id },
    clearTimeout: (x) => { queue.delete(x) },
    setInterval: (fn, ms = 0) => { queue.set(++id, { fn, ms, every: ms }); return id },
    clearInterval: (x) => { queue.delete(x) },
    /** 跑一轮当前排着的定时器（可按最大延迟筛） */
    run(maxMs = Infinity) {
      for (const [k, v] of [...queue]) {
        if (v.ms > maxMs) continue
        if (!v.every) queue.delete(k)
        v.fn()
      }
    },
    pending: () => [...queue.values()].map((v) => v.ms),
  }
  return api
}

// ── lib/sw.js：Service Worker ────────────────────────────────────────────

/** 和 SW 里的 MessageChannel 一样：port2 发的消息异步到 port1.onmessage */
class FakeChannel {
  constructor() {
    const port1 = { onmessage: null, closed: false, close() { this.closed = true } }
    const port2 = { postMessage: (data) => queueMicrotask(() => { if (!port1.closed && port1.onmessage) port1.onmessage({ data }) }), close() {} }
    this.port1 = port1
    this.port2 = port2
  }
}

function swSandbox({ clients = [], lang = 'zh-CN', openWindow = null, showNotification = null } = {}) {
  const listeners = {}
  const calls = { skip: 0, claim: 0, shown: [], focused: [], posted: [], opened: [], fetched: [], badge: [], subscribed: [] }
  const self = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn) },
    skipWaiting: () => { calls.skip++ },
    clients: {
      claim: () => { calls.claim++; return Promise.resolve() },
      matchAll: (opts) => { calls.matchAll = opts; return Promise.resolve(clients) },
      openWindow: (u) => { calls.opened.push(u); return Promise.resolve(openWindow ? openWindow(u) : null) },
    },
    registration: {
      showNotification: showNotification || ((title, opts) => { calls.shown.push({ title, opts }); return Promise.resolve() }),
      pushManager: {
        subscribe: (o) => { calls.subscribed.push(o); return Promise.resolve({ toJSON: () => ({ endpoint: 'https://web.push.apple.com/x', keys: {} }) }) },
        getSubscription: () => Promise.resolve(null),
      },
    },
    location: { origin: 'https://dsh.example.com' },
    navigator: { language: lang, setAppBadge: (n) => { calls.badge.push(n); return Promise.resolve() }, clearAppBadge: () => { calls.badge.push(0); return Promise.resolve() } },
  }
  // 350ms 回执等待在单测里缩成 1ms（真定时器），回执本身走微任务，先到
  const ctx = { self, fetch: (u, init) => { calls.fetched.push({ u, init }); return Promise.resolve({ ok: true }) }, console, Promise, JSON, encodeURIComponent,
    MessageChannel: FakeChannel, setTimeout: (fn) => setTimeout(fn, 1), clearTimeout }
  self.self = self
  vm.runInNewContext(swJs('0.6.0'), ctx)
  const fire = async (type, ev = {}) => {
    const waits = []
    const e = { ...ev, waitUntil: (p) => waits.push(p) }
    for (const fn of listeners[type] || []) fn(e)
    await Promise.all(waits)
    return e
  }
  return { listeners, calls, fire }
}

test('swJs：只收推送不拦请求——没有 fetch 监听、不碰 CacheStorage、不加批准按钮，带版本号', () => {
  const src = swJs('0.6.0')
  assert.match(src, /0\.6\.0/)
  assert.doesNotMatch(src, /addEventListener\(\s*['"]fetch['"]/)
  assert.doesNotMatch(src, /\bonfetch\b/)
  assert.doesNotMatch(src, /\bcaches\b/)
  assert.doesNotMatch(src, /\bactions\s*:/)
  for (const s of ['showNotification', 'notificationclick', 'pushsubscriptionchange', 'dshm:session', 'skipWaiting', 'clients.claim', "'/__dshm/icon-192.png'"]) assert.ok(src.includes(s), s)
  assert.notEqual(swJs('0.6.0'), swJs('0.6.1'), '版本号变了脚本就变：浏览器会装新版')
  const { listeners } = swSandbox()
  assert.deepEqual(Object.keys(listeners).sort(), ['activate', 'install', 'notificationclick', 'push', 'pushsubscriptionchange'])
})

test('swJs：install / activate 立即接管', async () => {
  const { calls, fire } = swSandbox()
  await fire('install')
  await fire('activate')
  assert.equal(calls.skip, 1)
  assert.equal(calls.claim, 1)
})

test('swJs：push 不管 payload 解不解得开都弹通知；等批准的要求交互并重新提醒，带图标、会话和角标', async () => {
  const { calls, fire } = swSandbox()
  await fire('push', { data: { json: () => ({ title: 'DSH：等你批准', body: '「重构」要用 bash', kind: 'approval', session: 's/42', url: '/#dshm-session=s%2F42' }) } })
  const a = calls.shown.at(-1)
  assert.equal(a.title, 'DSH：等你批准')
  assert.equal(a.opts.body, '「重构」要用 bash')
  assert.equal(a.opts.icon, '/__dshm/icon-192.png')
  assert.equal(a.opts.requireInteraction, true)
  assert.equal(a.opts.renotify, true)
  assert.equal(a.opts.tag, 'dshm-s/42')
  assert.deepEqual({ ...a.opts.data }, { url: '/#dshm-session=s%2F42', session: 's/42' })
  assert.deepEqual(calls.badge, [1])

  await fire('push', { data: { json: () => ({ title: 'DSH：任务完成', body: 'x', kind: 'done', session: 'abc', url: '/' }) } })
  const d = calls.shown.at(-1)
  assert.equal(d.opts.requireInteraction, undefined)
  assert.equal(d.opts.renotify, false)
  assert.equal(d.opts.data.url, '/#dshm-session=abc', '只有 session 没带进 url 时补上')

  await fire('push', { data: { json: () => { throw new Error('bad') }, text: () => '纯文本' } })
  assert.equal(calls.shown.at(-1).title, 'DSH')
  assert.equal(calls.shown.at(-1).opts.body, '纯文本')

  await fire('push', {})
  assert.equal(calls.shown.at(-1).title, 'DSH')
  assert.ok(calls.shown.at(-1).opts.body.length > 0)

  await fire('push', { data: { json: () => ({ title: 't', url: '//evil.example/x' }) } })
  assert.equal(calls.shown.at(-1).opts.data.url, '/')
  assert.equal(calls.shown.length, 5)
  for (const s of calls.shown) assert.equal(s.opts.actions, undefined)
})

test('swJs：点通知——有同源窗口就聚焦并 postMessage 切会话，没有就开新窗口；只认站内相对路径', async () => {
  const posted = []
  const win = { url: 'https://dsh.example.com/', focused: false, visibilityState: 'visible', focus() { return Promise.resolve(this) },
    postMessage: (m, ports) => { posted.push(m); if (ports && ports[0]) ports[0].postMessage({ ok: true }) }, navigate: () => { throw new Error('有回执就不该刷新页面') } }
  const other = { url: 'https://evil.example/', focus: () => Promise.resolve(null), postMessage: () => { throw new Error('不该发给别的源') } }
  const a = swSandbox({ clients: [other, win] })
  let closed = 0
  await a.fire('notificationclick', { notification: { data: { url: '/#dshm-session=s1', session: 's1' }, close: () => closed++ } })
  assert.equal(closed, 1)
  assert.deepEqual(plain(a.calls.matchAll), { type: 'window', includeUncontrolled: true })
  assert.deepEqual(plain(posted), [{ type: 'dshm:session', session: 's1', url: '/#dshm-session=s1' }])
  assert.deepEqual(a.calls.opened, [])
  assert.ok(a.calls.badge.includes(0), '点开后清角标')

  for (const [bad, want] of [['//evil.example/x', '/'], ['https://evil.example/', '/'], ['/\\evil', '/'], ['javascript:alert(1)', '/'], ['/#dshm-session=ok', '/#dshm-session=ok']]) {
    const b = swSandbox({ clients: [] })
    await b.fire('notificationclick', { notification: { data: { url: bad }, close() {} } })
    assert.deepEqual(b.calls.opened, [want], bad)
  }
})

test('swJs：浏览器换订阅时用旧公钥续上并报给电脑，带上旧 endpoint 和 renew', async () => {
  const { calls, fire } = swSandbox()
  const key = new Uint8Array([4, 1, 2]).buffer
  await fire('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://web.push.apple.com/old', options: { applicationServerKey: key } } })
  assert.equal(calls.subscribed.length, 1)
  assert.equal(calls.subscribed[0].userVisibleOnly, true)
  assert.equal(calls.subscribed[0].applicationServerKey, key)
  assert.equal(calls.fetched.length, 1)
  assert.equal(calls.fetched[0].u, '/__dshm/push/subscribe')
  assert.equal(calls.fetched[0].init.method, 'POST')
  const body = JSON.parse(calls.fetched[0].init.body)
  assert.equal(body.subscription.endpoint, 'https://web.push.apple.com/x')
  assert.equal(body.previousEndpoint, 'https://web.push.apple.com/old')
  assert.equal(body.renew, true)
  assert.equal(body.lang, 'zh')
})

test('swJs：payload 里有孤立代理字符、取值抛错、showNotification 同步抛错，都照样弹出一条通知', async () => {
  const { calls, fire } = swSandbox()
  await fire('push', { data: { json: () => ({ title: '标题', body: 'b', session: 'a\uD800b' }) } })
  const a = calls.shown.at(-1)
  assert.equal(a.title, '标题', 'encodeURIComponent 抛 URIError 也不丢标题')
  assert.equal(a.opts.data.url, '/', '编不了码就不带会话')

  const evil = {}
  Object.defineProperty(evil, 'title', { get() { throw new Error('boom') } })
  await fire('push', { data: { json: () => evil } })
  assert.equal(calls.shown.at(-1).title, 'DSH', '整段解析炸了也兜底弹默认通知')
  assert.ok(calls.shown.at(-1).opts.body.length > 0)
  assert.equal(calls.shown.length, 2)

  let n = 0
  const shown = []
  const flaky = swSandbox({ showNotification: (title, opts) => { n++; if (n === 1) throw new TypeError('bad tag'); shown.push({ title, opts }); return Promise.resolve() } })
  await flaky.fire('push', { data: { json: () => ({ title: 'T', body: 'x', kind: 'approval', session: 's1' }) } })
  assert.equal(n, 2, '第一次同步抛错后用精简参数再弹一次')
  assert.deepEqual(plain(shown), [{ title: 'T', opts: { body: 'x', data: { url: '/#dshm-session=s1', session: 's1' } } }])
})

test('swJs：点通知——窗口没回执（停在配对页）就带它去 /__dshm/go?s=；不能 navigate 就开新窗口', async () => {
  const navigated = []
  const stuck = { url: 'https://dsh.example.com/', focused: true, focus() { return Promise.resolve(this) }, postMessage: () => {}, navigate: (u) => { navigated.push(u); return Promise.resolve(stuck) } }
  const a = swSandbox({ clients: [stuck] })
  await a.fire('notificationclick', { notification: { data: { url: '/#dshm-session=s%2F42', session: 's/42' }, close() {} } })
  assert.deepEqual(navigated, ['/__dshm/go?s=s%2F42'])
  assert.deepEqual(a.calls.opened, [])

  const uncontrolled = { url: 'https://dsh.example.com/', focused: true, focus() { return Promise.resolve(this) }, postMessage: () => {}, navigate: () => Promise.reject(new TypeError('not controlled')) }
  const b = swSandbox({ clients: [uncontrolled] })
  await b.fire('notificationclick', { notification: { data: { url: '/', session: 's1' }, close() {} } })
  assert.deepEqual(b.calls.opened, ['/__dshm/go?s=s1'], 'DSH 首页不归 /__dshm/ 的 SW 管：navigate 被拒就 openWindow')
})

test('swJs：点通知——没有窗口就开 /__dshm/go?s=（主屏冷启动不丢会话）并尽力 postMessage；会话 id 不合规就只用安全的相对地址', async () => {
  const told = []
  const a = swSandbox({ clients: [], openWindow: (u) => ({ url: 'https://dsh.example.com' + u, postMessage: (m) => told.push(m) }) })
  await a.fire('notificationclick', { notification: { data: { url: '/#dshm-session=s%2F42', session: 's/42' }, close() {} } })
  assert.deepEqual(a.calls.opened, ['/__dshm/go?s=s%2F42'])
  assert.deepEqual(plain(told), [{ type: 'dshm:session', session: 's/42', url: '/#dshm-session=s%2F42' }])

  for (const bad of ['a b', '<script>', 'x'.repeat(161), 'a\nb']) {
    const b = swSandbox({ clients: [] })
    await b.fire('notificationclick', { notification: { data: { url: '/#k=1', session: bad }, close() {} } })
    assert.deepEqual(b.calls.opened, ['/#k=1'], JSON.stringify(bad))
  }
})

// ── lib/sw.js：PUSH_JS（window.__dshmPush）─────────────────────────────────

const KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)])
const KEY_B64 = KEY.toString('base64url')
const OTHER_KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)])
const UA = {
  iphone17: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  iphone16_3: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
  wechat: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 MicroMessenger/8.0.50',
}

const ORIGIN = 'https://dsh.example.com'
/**
 * PUSH_JS 的沙箱。reg：我们自己的注册（作用域 /__dshm/、脚本 /__dshm/sw.js）。
 *   rootReg：DSH 官方管着 / 的 SW（getRegistration('/__dshm/') 在我们没注册时会回它）
 *   regsApi：有没有 getRegistrations()；installing：注册后只有一个已经 activated 却不再发 statechange 的 installing worker
 *   fetchStatus：按地址给 HTTP 状态（'net' = 网络错）；unsubscribeFails / unregisterFails：本地退订 / 注销失败
 */
function pushSandbox({ ua = UA.android, https = true, standalone = false, sw = true, permission = 'default', sub = null, me = null, grant = 'granted', fetchStatus = {},
  rootReg = false, regsApi = true, installing = false, unsubscribeFails = false, unregisterFails = false } = {}) {
  const store = new Map()
  const log = []
  let current = sub
  const root = {
    scope: ORIGIN + '/',
    active: { scriptURL: ORIGIN + '/sw.js', state: 'activated' },
    pushManager: { getSubscription: () => { log.push(['root.getSubscription']); return Promise.resolve({ endpoint: 'root', unsubscribe: () => { log.push(['root.unsubscribe']); return Promise.resolve(true) } }) } },
    unregister: () => { log.push(['root.unregister']); return Promise.resolve(true) },
  }
  const reg = {
    scope: ORIGIN + '/__dshm/',
    active: installing ? null : { scriptURL: ORIGIN + '/__dshm/sw.js', state: 'activated' },
    installing: installing ? { scriptURL: ORIGIN + '/__dshm/sw.js', state: 'activated', addEventListener: () => log.push(['statechange-listen']) } : null,
    pushManager: {
      getSubscription: () => Promise.resolve(current),
      subscribe: (o) => {
        log.push(['subscribe', o])
        current = makeSub(Buffer.from(o.applicationServerKey))
        return Promise.resolve(current)
      },
    },
    unregister: () => { log.push(['unregister']); if (unregisterFails) return Promise.reject(new Error('nope')); registered = false; return Promise.resolve(true) },
  }
  let n = 0
  function makeSub(key) {
    const s = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/' + (++n),
      options: { applicationServerKey: new Uint8Array(key).buffer },
      toJSON: () => ({ endpoint: s.endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: () => {
        log.push(['unsubscribe', s.endpoint])
        if (unsubscribeFails) return Promise.resolve(false)
        if (current === s) current = null
        return Promise.resolve(true)
      },
    }
    return s
  }
  if (sub === 'match') current = makeSub(KEY)
  if (sub === 'other') current = makeSub(OTHER_KEY)
  let registered = !!current
  const Notification = { permission, requestPermission: () => { log.push(['requestPermission']); Notification.permission = grant; return Promise.resolve(grant) } }
  const navigator = { userAgent: ua, language: 'zh-CN', standalone: standalone || undefined }
  if (sw) {
    navigator.serviceWorker = {
      register: (url, opts) => { log.push(['register', url, opts]); registered = true; return Promise.resolve(reg) },
      getRegistration: (scope) => { log.push(['getRegistration', scope]); return Promise.resolve(registered ? reg : rootReg ? root : undefined) },
    }
    if (regsApi) navigator.serviceWorker.getRegistrations = () => { log.push(['getRegistrations']); return Promise.resolve([...(rootReg ? [root] : []), ...(registered ? [reg] : [])]) }
  }
  const meJson = me || { device: { id: 'd1' }, push: { available: true, reason: '', publicKey: KEY_B64, subscribed: true, count: 1, tunnelMode: 'named' } }
  const win = {
    navigator,
    location: { protocol: https ? 'https:' : 'http:', origin: https ? ORIGIN : 'http://192.168.1.5:8848' },
    isSecureContext: https,
    matchMedia: () => ({ matches: standalone }),
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    fetch: (u, init = {}) => {
      log.push(['fetch', u, init.body ? JSON.parse(init.body) : undefined])
      const status = fetchStatus[u] || 200
      if (status === 'net') return Promise.reject(new TypeError('Failed to fetch'))
      const body = u === '/__dshm/me' ? meJson : status === 429 ? { error: 'rate' } : status >= 300 ? { error: 'server' } : { ok: true }
      return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) })
    },
    btoa, atob, Uint8Array, Promise, JSON, Date, Number, String,
    setTimeout, clearTimeout,
  }
  if (sw) { win.PushManager = function () {}; win.Notification = Notification }
  win.window = win
  vm.runInNewContext(PUSH_JS, win)
  return { P: win.__dshmPush, log, store, win, sub: () => current, root, reg, setFetch: (u, st) => { fetchStatus[u] = st } }
}
const names = (log) => log.map((x) => x[0])
const posts = (log, u) => log.filter((x) => x[0] === 'fetch' && x[1] === u).map((x) => x[2])

test('PUSH_JS：沙箱里只挂对象不碰浏览器 API；注册永远用 /__dshm/ 作用域，不用 serviceWorker.ready', () => {
  assert.doesNotMatch(PUSH_JS, /serviceWorker\.ready/)
  assert.match(PUSH_JS, /register\('\/__dshm\/sw\.js', \{ scope: SCOPE, updateViaCache: 'none' \}\)/)
  assert.doesNotMatch(PUSH_JS, /<\/script/i)
  const win = { navigator: {} }
  win.window = win
  vm.runInNewContext(PUSH_JS, win)
  for (const k of ['status', 'enable', 'disable', 'test', 'sync']) assert.equal(typeof win.__dshmPush[k], 'function', k)
})

test('PUSH_JS.status：九种状态都认得出来', async () => {
  const cases = [
    [{ https: false }, 'insecure'],
    [{ ua: UA.wechat }, 'inapp'],
    [{ ua: UA.iphone16_3 }, 'ios-old'],
    [{ ua: UA.iphone17 }, 'ios-home'],
    [{ sw: false }, 'unsupported'],
    [{ permission: 'denied' }, 'denied'],
    [{ sub: 'match', permission: 'granted' }, 'on'],
    [{ sub: 'other', permission: 'granted' }, 'stale'],
    [{ sub: 'match', permission: 'granted', me: { device: { id: 'd1' }, push: { available: true, publicKey: KEY_B64, subscribed: false } } }, 'stale'],
    [{}, 'off'],
    [{ ua: UA.iphone17, standalone: true }, 'off'],
    [{ me: { device: { id: 'd1' }, push: { available: false, reason: 'lan' } } }, 'insecure'],
  ]
  for (const [opts, want] of cases) {
    const { P, log } = pushSandbox(opts)
    const s = await P.status()
    assert.equal(s.state, want, JSON.stringify(opts))
    if (want === 'on' || want === 'off') assert.ok(log.some((x) => x[0] === 'getRegistrations' || (x[0] === 'getRegistration' && x[1] === '/__dshm/')))
  }
  // 传了 /__dshm/me 的 push 段就不再请求
  const { P, log } = pushSandbox({ sub: 'match', permission: 'granted' })
  assert.equal((await P.status({ available: true, publicKey: KEY_B64, subscribed: true })).state, 'on')
  assert.equal(log.filter((x) => x[0] === 'fetch').length, 0)
})

test('PUSH_JS.enable：先要权限，再注册 SW、换掉旧公钥的订阅、订阅并报给电脑，记下设备', async () => {
  const { P, log, store, sub } = pushSandbox({ sub: 'other', permission: 'default' })
  const r = await P.enable({ deviceId: 'd1' })
  assert.deepEqual({ ...r }, { ok: true, state: 'on' })
  const names = log.map((x) => x[0])
  assert.equal(names[0], 'requestPermission', '权限必须在点击的同一拍里要')
  const reg = log.find((x) => x[0] === 'register')
  assert.deepEqual([reg[1], { ...reg[2] }], ['/__dshm/sw.js', { scope: '/__dshm/', updateViaCache: 'none' }])
  assert.ok(names.indexOf('unsubscribe') < names.indexOf('subscribe'), '旧公钥的订阅先退掉')
  const oldEndpoint = log.find((x) => x[0] === 'unsubscribe')[1]
  const s = log.find((x) => x[0] === 'subscribe')[1]
  assert.equal(s.userVisibleOnly, true)
  assert.deepEqual(Buffer.from(s.applicationServerKey), KEY)
  const post = log.find((x) => x[0] === 'fetch' && x[1] === '/__dshm/push/subscribe')
  assert.equal(post[2].subscription.endpoint, sub().endpoint)
  assert.notEqual(post[2].subscription.endpoint, oldEndpoint)
  assert.equal(post[2].lang, 'zh')
  assert.equal(post[2].standalone, false)
  assert.equal(post[2].previousEndpoint, oldEndpoint, '换公钥时告诉电脑旧的是哪条')
  assert.equal(store.get('dshm.push'), 'd1')
  assert.ok(sub())

  const denied = pushSandbox({ grant: 'denied' })
  assert.equal((await denied.P.enable({ deviceId: 'd1' })).error, 'denied')
  assert.equal(denied.log.filter((x) => x[0] === 'subscribe').length, 0, '拒绝了就不订阅')
  assert.equal(posts(denied.log, '/__dshm/push/subscribe').length, 0)
  const env = pushSandbox({ ua: UA.iphone17 })
  assert.equal((await env.P.enable()).error, 'ios-home')
  assert.equal(env.log.length, 0, '环境不行时连权限都不要')
  const http = pushSandbox({ fetchStatus: { '/__dshm/push/subscribe': 403 } })
  const bad = await http.P.enable({ deviceId: 'd1' })
  assert.equal(bad.ok, false)
  assert.equal(http.store.get('dshm.push'), undefined)
})

test('PUSH_JS.disable / test：本地退订 + 注销 SW + 告诉电脑；测试推送 429 报 rate', async () => {
  const { P, log, store } = pushSandbox({ sub: 'match', permission: 'granted' })
  store.set('dshm.push', 'd1')
  const r = await P.disable()
  assert.equal(r.ok, true)
  const names = log.map((x) => x[0])
  assert.ok(names.includes('unsubscribe'))
  assert.ok(names.includes('unregister'))
  assert.ok(log.some((x) => x[0] === 'fetch' && x[1] === '/__dshm/push/unsubscribe'))
  assert.equal(store.has('dshm.push'), false)

  assert.equal((await P.test()).ok, true)
  assert.ok(log.some((x) => x[0] === 'fetch' && x[1] === '/__dshm/push/test'))
  const limited = pushSandbox({ fetchStatus: { '/__dshm/push/test': 429 } })
  assert.equal((await limited.P.test()).error, 'rate')
})

test('PUSH_JS.sync：别的设备留下的标记就清掉并本地退订、绝不重订；本设备 6 小时内只核对一次，公钥换了才悄悄续上', async () => {
  const a = pushSandbox({ sub: 'match', permission: 'granted' })
  a.store.set('dshm.push', 'old-device')
  const r = await a.P.sync('d1')
  assert.equal(r.reset, true)
  assert.equal(a.store.has('dshm.push'), false)
  assert.ok(a.log.some((x) => x[0] === 'unsubscribe'))
  assert.equal(a.log.filter((x) => x[0] === 'subscribe' || x[0] === 'requestPermission').length, 0)

  const none = pushSandbox({ sub: 'match', permission: 'granted' })
  assert.equal((await none.P.sync('d1')).skipped, true, '没开过就什么都不做')
  assert.equal(none.log.length, 0)

  const b = pushSandbox({ sub: 'other', permission: 'granted' })
  b.store.set('dshm.push', 'd1')
  const renewed = await b.P.sync('d1')
  assert.equal(renewed.renewed, true)
  assert.ok(b.log.some((x) => x[0] === 'fetch' && x[1] === '/__dshm/push/subscribe' && x[2].renew === true))
  assert.equal(b.log.filter((x) => x[0] === 'requestPermission').length, 0, '静默核对绝不弹权限')
  const again = await b.P.sync('d1')
  assert.equal(again.skipped, true, '6 小时内不再核对')

  const removedOnDesktop = pushSandbox({ sub: 'match', permission: 'granted', me: { device: { id: 'd1' }, push: { available: true, publicKey: KEY_B64, subscribed: false } } })
  removedOnDesktop.store.set('dshm.push', 'd1')
  await removedOnDesktop.P.sync('d1')
  assert.equal(removedOnDesktop.log.filter((x) => x[0] === 'subscribe').length, 0, '桌面上移除过的不偷偷重订')
})

test('PUSH_JS：只认作用域 /__dshm/ + 脚本 /__dshm/sw.js 的注册，绝不把 DSH 官方管着 / 的 SW 当成自己的去退订、注销', async () => {
  for (const regsApi of [true, false]) {
    const a = pushSandbox({ rootReg: true, regsApi, permission: 'granted' })
    a.store.set('dshm.push', 'd1')
    assert.equal((await a.P.status()).state, 'off', `regsApi=${regsApi}：getRegistration 回的根 SW 不算`)
    const r = await a.P.disable()
    assert.equal(r.ok, true)
    assert.equal(a.log.filter((x) => x[0].startsWith('root.')).length, 0, `regsApi=${regsApi}：根 SW 一根汗毛都不碰`)
    if (!regsApi) assert.ok(a.log.some((x) => x[0] === 'getRegistration' && x[1] === '/__dshm/'), '没有 getRegistrations 时退回 getRegistration 再严格过滤')
  }
  // getRegistrations 里根 SW 排在前面也能精确挑出自己那个
  const b = pushSandbox({ rootReg: true, sub: 'match', permission: 'granted' })
  assert.equal((await b.P.status()).state, 'on')
  await b.P.disable()
  assert.ok(names(b.log).includes('unregister'))
  assert.equal(b.log.filter((x) => x[0].startsWith('root.')).length, 0)
  assert.equal(b.log.filter((x) => x[0] === 'getRegistration').length, 0, '优先用 getRegistrations 精确匹配')
})

test('PUSH_JS.prepare / enable：静默预注册不要权限；enable 第一拍就要权限、复用预注册的 SW 直接订阅（iOS 手势链）', async () => {
  const { P, log, store } = pushSandbox({ permission: 'default' })
  assert.equal(typeof P.prepare, 'function')
  const reg = await P.prepare()
  assert.ok(reg)
  await P.prepare()
  assert.deepEqual(names(log), ['register'], '只注册一次、绝不弹权限')
  assert.deepEqual(plain(log[0].slice(1)), ['/__dshm/sw.js', { scope: '/__dshm/', updateViaCache: 'none' }])

  log.length = 0
  const p = P.enable({ deviceId: 'd1', push: { available: true, publicKey: KEY_B64 } })
  assert.deepEqual(names(log), ['requestPermission'], '点击当拍同步要权限，前面没有任何 await')
  const r = await p
  assert.equal(r.ok, true)
  assert.equal(names(log).filter((x) => x === 'register').length, 0, '复用预注册的 SW，不再注册 / 等激活')
  assert.equal(posts(log, '/__dshm/me').length, 0, '带了 push 段就不再请求 /__dshm/me')
  assert.ok(names(log).indexOf('subscribe') > 0)
  assert.equal(store.get('dshm.push'), 'd1')

  // 环境不行时预注册什么都不做
  const http = pushSandbox({ https: false })
  assert.equal(await http.P.prepare(), null)
  assert.equal(http.log.length, 0)
})

test('PUSH_JS：等激活前先看状态——installing worker 已经 activated 就不空等 10 秒', async () => {
  const { P, log } = pushSandbox({ installing: true, permission: 'granted' })
  const t0 = Date.now()
  const r = await Promise.race([P.enable({ deviceId: 'd1' }), new Promise((ok) => setTimeout(() => ok('slow'), 1000))])
  assert.notEqual(r, 'slow', '错过 statechange 不该卡 10 秒')
  assert.equal(r.ok, true)
  assert.ok(Date.now() - t0 < 1000)
  assert.equal(log.filter((x) => x[0] === 'statechange-listen').length, 0, '已经 activated 就不挂监听')
})

test('PUSH_JS.disable：本地 / 电脑两边分开算，哪边失败都如实报 ok:false', async () => {
  const serverDown = pushSandbox({ sub: 'match', permission: 'granted', fetchStatus: { '/__dshm/push/unsubscribe': 500 } })
  serverDown.store.set('dshm.push', 'd1')
  const a = await serverDown.P.disable()
  assert.deepEqual({ ok: a.ok, localOk: a.localOk, serverOk: a.serverOk }, { ok: false, localOk: true, serverOk: false })
  assert.ok(a.error)
  assert.equal(serverDown.store.has('dshm.push'), false, '本地已经关掉：标记清掉')

  const offline = pushSandbox({ sub: 'match', permission: 'granted', fetchStatus: { '/__dshm/push/unsubscribe': 'net' } })
  const b = await offline.P.disable()
  assert.deepEqual({ ok: b.ok, serverOk: b.serverOk, error: b.error }, { ok: false, serverOk: false, error: 'network' })

  const stuck = pushSandbox({ sub: 'match', permission: 'granted', unsubscribeFails: true, unregisterFails: true })
  stuck.store.set('dshm.push', 'd1')
  const c = await stuck.P.disable()
  assert.deepEqual({ ok: c.ok, localOk: c.localOk, serverOk: c.serverOk, state: c.state }, { ok: false, localOk: false, serverOk: true, state: 'on' })
  assert.equal(stuck.store.get('dshm.push'), 'd1', '本地没关掉：标记留着，状态保持真实')

  const gone = pushSandbox({ sub: 'match', permission: 'granted', fetchStatus: { '/__dshm/push/unsubscribe': 401 } })
  assert.equal((await gone.P.disable()).ok, true, '401：电脑上已经没这台了，也就没订阅可删')
})

test('PUSH_JS.sync：续订带 previousEndpoint；410 本地退订清标记；403 / 5xx / 网络错不写同步时间，下次把订阅补报上去', async () => {
  const gone = pushSandbox({ sub: 'other', permission: 'granted', fetchStatus: { '/__dshm/push/subscribe': 410 } })
  gone.store.set('dshm.push', 'd1')
  const r410 = await gone.P.sync('d1')
  assert.equal(r410.renewed, false)
  assert.equal(r410.removed, true)
  assert.equal(gone.store.has('dshm.push'), false, '电脑那边已删：本地标记也清掉')
  assert.equal(gone.sub(), null, '新订阅也退掉')
  const body = posts(gone.log, '/__dshm/push/subscribe')[0]
  assert.equal(body.renew, true)
  assert.match(body.previousEndpoint, /^https:\/\/fcm\.googleapis\.com\//)
  assert.equal(body.lang, 'zh')
  assert.equal(body.standalone, false)

  for (const st of [403, 503, 'net']) {
    const x = pushSandbox({ sub: 'other', permission: 'granted', fetchStatus: { '/__dshm/push/subscribe': st } })
    x.store.set('dshm.push', 'd1')
    const r = await x.P.sync('d1')
    assert.equal(r.ok, false, String(st))
    assert.equal(r.renewed, false, String(st))
    assert.equal(x.store.has('dshm.push.at'), false, `${st}：失败不写 6 小时静默时间`)
    const prev = posts(x.log, '/__dshm/push/subscribe')[0].previousEndpoint
    assert.equal(x.store.get('dshm.push.prev'), prev, '记下还没报上去的旧 endpoint')
    // 电脑恢复后：同一个新订阅（公钥已对得上）再报一次，带上旧 endpoint；这次 2xx 才写同步时间
    x.setFetch('/__dshm/push/subscribe', 200)
    const again = await x.P.sync('d1')
    assert.equal(again.renewed, true, String(st))
    const last = posts(x.log, '/__dshm/push/subscribe').at(-1)
    assert.equal(last.previousEndpoint, prev)
    assert.equal(last.subscription.endpoint, x.sub().endpoint)
    assert.equal(x.log.filter((y) => y[0] === 'subscribe').length, 1, '补报不重新订阅')
    assert.ok(Number(x.store.get('dshm.push.at')) > 0)
    assert.equal(x.store.has('dshm.push.prev'), false)
  }

  // /__dshm/me 读不到：不算核对过
  const noMe = pushSandbox({ sub: 'match', permission: 'granted', fetchStatus: { '/__dshm/me': 503 } })
  noMe.store.set('dshm.push', 'd1')
  assert.equal((await noMe.P.sync('d1')).ok, false)
  assert.equal(noMe.store.has('dshm.push.at'), false)
})

// ── lib/pages.js：配对页 ─────────────────────────────────────────────────

const pairScript = () => /<script>([\s\S]*?)<\/script>/.exec(PAIR_PAGE)[1]

function pageEnv({ hash = '', https = false, standalone = false, ua = UA.android, lang = 'zh-CN', fetch, push } = {}) {
  const els = new Map()
  const attrs = {}
  const store = new Map()
  const timers = fakeTimers()
  const calls = { fetch: [], replaced: [], history: [] }
  const loc = { pathname: '/', search: '', hash, protocol: https ? 'https:' : 'http:', replace: (u) => calls.replaced.push(u) }
  const el = (id) => {
    if (!els.has(id)) {
      const a = {}
      els.set(id, { id, textContent: '', hidden: false, disabled: false, value: '', onclick: null, oninput: null, onsubmit: null, attrs: a, setAttribute: (k, v) => { a[k] = String(v) }, removeAttribute: (k) => { delete a[k] }, focus() {} })
    }
    return els.get(id)
  }
  const win = {
    navigator: { language: lang, userAgent: ua, standalone: standalone || undefined, clipboard: { writeText: () => Promise.resolve() } },
    location: loc,
    history: { replaceState: (s, t, u) => { calls.history.push(u); loc.hash = '' } },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    matchMedia: () => ({ matches: standalone }),
    addEventListener: () => {},
    document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v }, removeAttribute: (k) => { delete attrs[k] } }, getElementById: el, title: '' },
    fetch: (u, init = {}) => { calls.fetch.push({ u, body: init.body ? JSON.parse(init.body) : undefined }); return fetch(u, init) },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    Date, Math, JSON, Promise, String, Number,
  }
  win.window = win
  if (push) win.__dshmPush = push
  return { win, el, attrs, store, timers, calls, run: () => vm.runInNewContext(pairScript(), win) }
}
const reply = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) })

test('PAIR_PAGE：单段脚本内联 PUSH_JS，安全区 + 深浅色 + aria-live + 加主屏标签，交接码输入框是数字一次性码', () => {
  assert.equal((PAIR_PAGE.match(/<script/g) || []).length, 1)
  assert.ok(pairScript().includes('window.__dshmPush'))
  for (const s of ['env(safe-area-inset-top)', 'prefers-color-scheme:dark', 'prefers-reduced-motion', 'aria-live="polite"', 'inputmode="numeric"', 'autocomplete="one-time-code"', 'apple-mobile-web-app-capable', 'rel="manifest"', ':focus-visible']) {
    assert.ok(PAIR_PAGE.includes(s), s)
  }
})

test('PAIR_PAGE：主屏 App 打开且没配对 → 6 位交接码表单；输满自动提交 { handoff }', async () => {
  const pushCalls = []
  const env = pageEnv({
    standalone: true,
    fetch: (u) => (u === '/__dshm/me' ? reply(401, { error: 'not paired' }) : reply(200, { ok: true, device: { id: 'd9' } })),
    push: { status: () => { pushCalls.push('status'); return Promise.resolve({ state: 'insecure' }) } },
  })
  env.run()
  await settle()
  assert.equal(env.attrs['data-s'], 'hand')
  assert.equal(env.el('hand').hidden, false)
  assert.match(env.el('t').textContent, /交接码/)
  assert.equal(env.el('help').hidden, false)
  const hc = env.el('hc')
  hc.value = '12a34'
  hc.oninput()
  assert.equal(hc.value, '1234')
  assert.equal(env.calls.fetch.length, 1)
  env.el('hand').onsubmit({ preventDefault() {} })
  assert.match(env.el('msg').textContent, /6 位/)
  hc.value = '123456'
  hc.oninput()
  await settle()
  assert.deepEqual(env.calls.fetch.at(-1), { u: '/__dshm/pair', body: { handoff: '123456' } })
  assert.equal(env.attrs['data-s'], 'ok')
  env.timers.run()
  assert.deepEqual(env.calls.replaced, ['/'])
})

test('PAIR_PAGE：交接码错了留在表单里给提示，网络失败保留输入', async () => {
  let mode = 'bad'
  const env = pageEnv({
    standalone: true,
    fetch: (u) => (u === '/__dshm/me' ? reply(401, {}) : mode === 'bad' ? reply(403, { error: 'expired' }) : Promise.reject(new Error('offline'))),
  })
  env.run()
  await settle()
  env.el('hc').value = '000000'
  env.el('hc').oninput()
  await settle()
  assert.equal(env.attrs['data-s'], 'hand')
  assert.match(env.el('msg').textContent, /不对或已过期/)
  assert.equal(env.el('hc').value, '')
  mode = 'net'
  env.el('hc').value = '654321'
  env.el('hc').oninput()
  await settle()
  assert.match(env.el('msg').textContent, /连不上电脑/)
  assert.equal(env.el('hc').value, '654321')
  assert.equal(env.el('hb').disabled, false)
})

test('PAIR_PAGE：网络失败 → 「重试」用内存里的配对码再发一次，并按局域网给排查要点', async () => {
  let fail = true
  const env = pageEnv({
    hash: '#pair=ABCDEFGH12345678&dshm-session=from-pair',
    fetch: () => (fail ? Promise.reject(new Error('offline')) : reply(200, { ok: true, device: { id: 'd1' } })),
  })
  env.run()
  await settle()
  assert.equal(env.store.get('dshm.targetSession'), 'from-pair')
  assert.deepEqual(env.calls.history, ['/'], '配对码不留在地址栏')
  assert.equal(env.attrs['data-s'], 'network')
  const b1 = env.el('b1')
  assert.equal(b1.hidden, false)
  assert.equal(b1.textContent, '重试')
  assert.equal(env.el('help').hidden, false)
  assert.match(env.el('h1').textContent, /同一个 Wi-Fi/)
  fail = false
  b1.onclick()
  await settle()
  assert.deepEqual(env.calls.fetch.map((x) => x.body), [{ code: 'ABCDEFGH12345678' }, { code: 'ABCDEFGH12345678' }])
  assert.equal(env.attrs['data-s'], 'ok')
  env.timers.run()
  assert.deepEqual(env.calls.replaced, ['/'])
})

test('PAIR_PAGE：HTTPS 配对成功且能推送 → 停下来问「开启任务通知 / 直接进入」，开启成功再进', async () => {
  const enabled = []
  const env = pageEnv({
    hash: '#pair=ABCDEFGH12345678',
    https: true,
    fetch: () => reply(200, { ok: true, device: { id: 'd1' } }),
    push: { status: () => Promise.resolve({ state: 'off' }), enable: (o) => { enabled.push(o); return Promise.resolve({ ok: true }) } },
  })
  env.run()
  await settle()
  assert.equal(env.attrs['data-s'], 'ok')
  assert.equal(env.el('b1').textContent, '开启任务通知')
  assert.equal(env.el('b2').textContent, '直接进入')
  env.timers.run(1000)
  assert.deepEqual(env.calls.replaced, [], '停住等用户选')
  env.el('b1').onclick()
  await settle()
  assert.deepEqual(plain(enabled), [{ deviceId: 'd1' }])
  assert.match(env.el('msg').textContent, /通知已开启/)
  env.timers.run()
  assert.deepEqual(env.calls.replaced, ['/'])
})

test('PAIR_PAGE：iPhone Safari 标签页 → 三步加主屏 + 生成交接码；通知直达的直接进', async () => {
  const env = pageEnv({
    hash: '#pair=ABCDEFGH12345678',
    https: true,
    ua: UA.iphone17,
    fetch: (u) => (u === '/__dshm/handoff' ? reply(200, { code: '123456', expires: Date.now() + 120000 }) : reply(200, { ok: true, device: { id: 'd1' } })),
    push: { status: () => Promise.resolve({ state: 'ios-home' }) },
  })
  env.run()
  await settle()
  assert.equal(env.el('ios').hidden, false)
  assert.match(env.el('i2').textContent, /添加到主屏幕/)
  assert.equal(env.el('b2').textContent, '先直接进入')
  env.el('b1').onclick()
  await settle()
  assert.equal(env.calls.fetch.at(-1).u, '/__dshm/handoff')
  assert.equal(env.el('hv').textContent, '123 456')
  assert.equal(env.el('hcode').hidden, false)
  assert.match(env.el('hcd').textContent, /1:59|2:00/)

  let asked = 0
  const direct = pageEnv({
    hash: '#pair=ABCDEFGH12345678&dshm-session=s1',
    https: true,
    fetch: () => reply(200, { ok: true, device: { id: 'd1' } }),
    push: { status: () => { asked++; return Promise.resolve({ state: 'off' }) } },
  })
  direct.run()
  await settle()
  direct.timers.run()
  assert.equal(asked, 0)
  assert.deepEqual(direct.calls.replaced, ['/'])
})

test('PAIR_PAGE：配对码过期 / 试太多 / 英文', async () => {
  const env = pageEnv({ hash: '#pair=ABCDEFGH12345678', fetch: () => reply(403, { error: 'expired' }) })
  env.run()
  await settle()
  assert.equal(env.attrs['data-s'], 'expired')
  const rate = pageEnv({ hash: '#pair=ABCDEFGH12345678', lang: 'en-US', fetch: () => reply(429, { error: 'rate' }) })
  rate.run()
  await settle()
  assert.equal(rate.attrs['data-s'], 'rate')
  assert.equal(rate.el('t').textContent, 'Too many attempts')
})

// ── lib/pages.js：boot.js ───────────────────────────────────────────────

function bootEnv({ me, swc = true, push, abort = true } = {}) {
  const timers = fakeTimers()
  const store = new Map()
  const events = []
  const winL = {}
  const docL = {}
  const appended = []
  const swListeners = {}
  let started = 0
  const shadow = () => {
    const mk = () => { const a = {}; return { attrs: a, hidden: true, textContent: '', setAttribute: (k, v) => { a[k] = v }, removeAttribute: (k) => { delete a[k] }, addEventListener: (k, fn) => { a['on' + k] = fn } } }
    const parts = { '.p': mk(), '.t': mk(), '.b': mk() }
    return { innerHTML: '', querySelector: (s) => parts[s], parts }
  }
  let root = null
  const fetchLog = []
  const win = {
    crypto: { randomUUID: () => 'u' },
    location: { pathname: '/', search: '', hash: '', origin: 'https://dsh.example.com', reload: () => fetchLog.push('reload') },
    navigator: { language: 'zh-CN', userAgent: UA.android },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    history: { state: null, replaceState() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    dispatchEvent: (e) => events.push(e),
    addEventListener: (k, fn) => { (winL[k] ||= []).push(fn) },
    matchMedia: () => ({ matches: false }),
    document: {
      visibilityState: 'visible',
      documentElement: { setAttribute() {}, appendChild: (n) => appended.push(n) },
      head: { appendChild() {} },
      createElement: (tag) => (tag === 'dshm-status'
        ? { tag, style: {}, setAttribute() {}, attachShadow: (o) => { root = shadow(); root.mode = o.mode; return root } }
        : { setAttribute() {}, textContent: '' }),
      addEventListener: (k, fn) => { (docL[k] ||= []).push(fn) },
    },
    fetch: (u, init) => { fetchLog.push(u); return me(init) },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
  }
  const aborted = []
  if (abort) win.AbortController = class { constructor() { const sig = { aborted: false }; this.signal = sig; this.abort = () => { sig.aborted = true; aborted.push(sig) } } }
  if (swc) {
    win.navigator.serviceWorker = { addEventListener: (k, fn) => { swListeners[k] = fn }, startMessages: () => { started++ } }
  }
  if (push) win.__dshmPush = push
  win.window = win
  vm.runInNewContext(BOOT_JS, win)
  return { win, timers, store, events, winL, docL, appended, swListeners, started: () => started, pill: () => root && root.parts, fetchLog, aborted }
}

test('BOOT_JS：不碰官方界面的禁区（WebSocket / fetch / EventSource / viewport-fit / 底部固定 / 自动弹权限）', () => {
  assert.doesNotMatch(BOOT_JS, /viewport-fit/)
  assert.doesNotMatch(BOOT_JS, /window\.(WebSocket|fetch|EventSource)\s*=/)
  assert.doesNotMatch(BOOT_JS, /\b(WebSocket|EventSource)\.prototype/)
  assert.doesNotMatch(BOOT_JS, /position:\s*fixed[^}"]*bottom/, '不加底部固定元素')
  assert.match(BOOT_JS, /top:calc\(env\(safe-area-inset-top,0px\) \+ 6px\)/)
  assert.doesNotMatch(BOOT_JS, /data-sidebar-drawer\]?['"]?\s*[,)]\s*\{?\s*\w+\.setAttribute/)
  assert.ok(BOOT_JS.includes(PUSH_JS.trim().slice(0, 60)), '内联 PUSH_JS')
  // requestPermission 只在 enable() 里（用户点了才调）
  const outsideEnable = BOOT_JS.replace(/function askPermission[\s\S]*?\n {2}\}\n/, '')
  assert.doesNotMatch(outsideEnable, /requestPermission/)
  const env = bootEnv({ me: () => reply(200, { device: { id: 'd1' } }) })
  assert.equal(typeof env.win.__dshmPush.status, 'function')
})

test('BOOT_JS：Service Worker 发来的 dshm:session 存进 sessionStorage 并派发事件，乱七八糟的消息不理', () => {
  const env = bootEnv({ me: () => new Promise(() => {}) })
  assert.equal(env.started(), 1)
  const on = env.swListeners.message
  assert.equal(typeof on, 'function')
  const acks = []
  const port = { postMessage: (m) => acks.push(m) }
  on({ data: { type: 'other', session: 'x' }, ports: [port] })
  on({ data: { type: 'dshm:session', session: 'evil' }, origin: 'https://evil.example', ports: [port] })
  on({ data: { type: 'dshm:session', session: 'a\nb' }, ports: [port] })
  on({ data: { type: 'dshm:session', session: 42 }, ports: [port] })
  assert.equal(env.events.length, 0)
  assert.equal(acks.length, 0, '不收的消息不回执（SW 会把窗口带去目标地址）')
  on({ data: { type: 'dshm:session', session: 'sess/42', url: '/#dshm-session=sess%2F42' }, origin: 'https://dsh.example.com', ports: [port] })
  assert.equal(env.store.get('dshm.targetSession'), 'sess/42')
  assert.equal(env.events.at(-1).type, 'dshm:session')
  assert.equal(env.events.at(-1).detail, 'sess/42')
  assert.deepEqual(plain(acks), [{ ok: true }], '收下了立刻从 MessageChannel 回 { ok: true }')
  on({ data: { type: 'dshm:session', session: 'no-port' }, origin: 'https://dsh.example.com' })
  assert.equal(env.events.at(-1).detail, 'no-port', '老 SW 不带端口也照样切')
})

test('BOOT_JS：连接胶囊——连不上显示重试中、恢复后「已重新连接」、401 提示重新配对；首次探测顺手静默核对推送', async () => {
  let mode = 'ok'
  const synced = []
  const env = bootEnv({
    me: () => (mode === 'down' ? Promise.reject(new Error('offline')) : mode === 'gone' ? reply(401, {}) : reply(200, { device: { id: 'd1' }, live: true, push: { publicKey: 'k' } })),
    push: { sync: (id, p) => { synced.push([id, p]); return Promise.resolve({}) } },
  })
  assert.deepEqual(env.timers.pending(), [2500], '打开后等官方界面连上再问')
  env.timers.run()
  await settle()
  assert.deepEqual(synced, [['d1', { publicKey: 'k' }]])
  assert.equal(env.pill(), null, '一切正常时不建胶囊')

  mode = 'down'
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  const pill = env.pill()
  assert.ok(pill, '连不上时才建 Shadow DOM 胶囊')
  assert.equal(env.appended[0].tag, 'dshm-status', '挂在 <html> 上，不进 body')
  assert.match(env.appended[0].style.cssText, /z-index:80/)
  assert.match(env.appended[0].style.cssText, /pointer-events:none/)
  assert.equal(pill['.p'].hidden, false)
  assert.equal(pill['.p'].attrs['data-k'], 'off')
  assert.equal(pill['.t'].textContent, '连不上电脑 · 重试中')
  assert.equal(pill['.b'].hidden, true)
  assert.ok(env.timers.pending().includes(2000), '2 秒后重试')

  mode = 'ok'
  env.timers.run(2000)
  await settle()
  assert.equal(pill['.t'].textContent, '已重新连接')
  assert.ok(env.timers.pending().includes(1500), '1.5 秒后淡出')
  assert.equal(synced.length, 1, '只核对一次')

  mode = 'gone'
  for (const fn of env.winL.online) fn()
  await settle()
  assert.equal(pill['.t'].textContent, '这台手机已被移除')
  assert.equal(pill['.b'].hidden, false)
  assert.equal(pill['.b'].textContent, '重新配对')
  pill['.b'].attrs.onclick()
  assert.equal(env.fetchLog.at(-1), 'reload')
})

test('BOOT_JS：本页连上过之后连续两次看到没连着，才提示「连接已暂停 · 点此刷新」', async () => {
  let live = false
  const env = bootEnv({ me: () => reply(200, { device: { id: 'd1' }, live }) })
  env.timers.run()
  await settle()
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.equal(env.pill(), null, '刚打开时没连上不算')
  live = true
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  live = false
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.equal(env.pill(), null, '只看到一次不提示')
  assert.ok(env.timers.pending().includes(5000))
  env.timers.run(5000)
  await settle()
  assert.equal(env.pill()['.t'].textContent, '连接已暂停')
  assert.equal(env.pill()['.b'].textContent, '点此刷新')
})

test('BOOT_JS：胶囊严格看 /__dshm/me——503 / 没有 device 不算重连，403 外网关了不刷错，超时连读 body 一起算', async () => {
  let mode = 'down'
  const env = bootEnv({
    me: (init) => {
      if (mode === 'down') return Promise.reject(new Error('offline'))
      if (mode === '503') return reply(503, { error: 'x' })
      if (mode === 'nodevice') return reply(200, { error: 'weird' })
      if (mode === '403') return reply(403, { error: 'tunnel disabled' })
      if (mode === 'hang') return Promise.resolve({ ok: true, status: 200, json: () => new Promise(() => {}), init })
      return reply(200, { device: { id: 'd1' }, live: true })
    },
  })
  env.timers.run() // 2.5 秒后第一次探测
  await settle()
  const pill = env.pill()
  assert.equal(pill['.t'].textContent, '连不上电脑 · 重试中')

  mode = '503'
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.equal(pill['.t'].textContent, '连不上电脑 · 重试中', '503 不是「已重新连接」')
  assert.equal(pill['.p'].attrs['data-k'], 'off')

  mode = 'nodevice'
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.equal(pill['.t'].textContent, '连不上电脑 · 重试中', '200 但没有 device 也不算连上')

  mode = '403'
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.equal(pill['.t'].textContent, '外网访问已关闭')
  assert.equal(pill['.p'].attrs['data-k'], 'blocked')
  assert.equal(env.timers.pending().filter((ms) => ms !== 5000 && ms > 16).length, 0, '403 不再定时重试刷错')

  mode = 'hang'
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.ok(env.timers.pending().includes(5000))
  env.timers.run(5000) // 头回来了、body 卡住：5 秒照样判超时并 abort
  await settle()
  assert.equal(env.aborted.length, 1)
  assert.equal(pill['.t'].textContent, '连不上电脑 · 重试中')

  mode = 'ok'
  for (const fn of env.docL.visibilitychange) fn()
  await settle()
  assert.equal(pill['.t'].textContent, '已重新连接')

  // 没有 AbortController 的老浏览器：照样有 5 秒超时
  const old = bootEnv({ abort: false, me: () => new Promise(() => {}) })
  old.timers.run(2500)
  await settle()
  assert.ok(old.timers.pending().includes(5000))
  old.timers.run(5000)
  await settle()
  assert.equal(old.pill()['.t'].textContent, '连不上电脑 · 重试中')
})

test('PAIR_PAGE：5xx / 非 JSON 绝不报「二维码过期」——留着配对码给「重试」；只有 403 + expired 才清码', async () => {
  for (const bad of [() => reply(502, { error: 'bad gateway' }), () => Promise.resolve({ ok: false, status: 500, json: () => Promise.reject(new SyntaxError('html')) }), () => Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new SyntaxError('html')) })]) {
    let n = 0
    const env = pageEnv({ hash: '#pair=ABCDEFGH12345678', fetch: () => (++n === 1 ? bad() : reply(200, { ok: true, device: { id: 'd1' } })) })
    env.run()
    await settle()
    assert.equal(env.attrs['data-s'], 'network')
    assert.equal(env.el('b1').textContent, '重试')
    env.el('b1').onclick()
    await settle()
    assert.deepEqual(env.calls.fetch.map((x) => x.body), [{ code: 'ABCDEFGH12345678' }, { code: 'ABCDEFGH12345678' }], '重试原样再发同一个码')
    assert.equal(env.attrs['data-s'], 'ok')
  }
  const rate = pageEnv({ hash: '#pair=ABCDEFGH12345678', fetch: () => reply(400, { error: 'rate' }) })
  rate.run()
  await settle()
  assert.equal(rate.attrs['data-s'], 'rate', 'error: rate 也算试太多')
  assert.equal(rate.el('b1').textContent, '重试', '码还在：过会儿可以重试')

  const expired = pageEnv({ hash: '#pair=ABCDEFGH12345678', fetch: () => reply(403, { error: 'expired' }) })
  expired.run()
  await settle()
  assert.equal(expired.attrs['data-s'], 'expired')
  assert.equal(expired.el('b1').hidden, true, '真过期了：没有重试按钮')
})

test('PAIR_PAGE：交接码粘贴「482 913」得到 482913 并自动连；5xx 保留输入；复制失败明确提示长按手动复制', async () => {
  assert.match(PAIR_PAGE, /id="hc"[^>]*maxlength="16"/)
  let mode = 'down'
  const env = pageEnv({
    standalone: true,
    fetch: (u) => (u === '/__dshm/me' ? reply(401, {}) : mode === 'down' ? reply(503, { error: 'x' }) : reply(200, { ok: true, device: { id: 'd9' } })),
  })
  env.run()
  await settle()
  const hc = env.el('hc')
  let prevented = 0
  hc.onpaste({ clipboardData: { getData: () => '482 913' }, preventDefault: () => prevented++ })
  await settle()
  assert.equal(prevented, 1)
  assert.equal(hc.value, '482913')
  assert.deepEqual(env.calls.fetch.at(-1), { u: '/__dshm/pair', body: { handoff: '482913' } })
  assert.match(env.el('msg').textContent, /连不上电脑/)
  assert.equal(hc.value, '482913', '5xx 按网络问题处理：输入留着')
  assert.equal(env.el('hb').disabled, false)

  // 浏览器自己把粘贴写进输入框（读不到 clipboardData）：maxlength 16 不会先截掉，oninput 剥掉空格
  hc.value = '482 914'
  hc.onpaste({ clipboardData: null, preventDefault: () => prevented++ })
  hc.oninput()
  mode = 'ok'
  await settle()
  assert.equal(prevented, 1, '读不到剪贴板就不拦默认粘贴')
  assert.deepEqual(env.calls.fetch.at(-1), { u: '/__dshm/pair', body: { handoff: '482914' } })

  // 复制失败（clipboard 拒绝、execCommand 也不行）
  const iphone = pageEnv({
    hash: '#pair=ABCDEFGH12345678', https: true, ua: UA.iphone17,
    fetch: (u) => (u === '/__dshm/handoff' ? reply(200, { code: '482913', expires: Date.now() + 120000 }) : reply(200, { ok: true, device: { id: 'd1' } })),
    push: { status: () => Promise.resolve({ state: 'ios-home' }) },
  })
  iphone.win.navigator.clipboard.writeText = () => Promise.reject(new Error('NotAllowedError'))
  iphone.run()
  await settle()
  iphone.el('b1').onclick()
  await settle()
  assert.equal(iphone.el('hv').textContent, '482 913')
  iphone.el('hcopy').onclick()
  await settle()
  assert.equal(iphone.el('msg').textContent, '复制失败，请长按上方数字手动复制')
  assert.equal(iphone.el('msg').attrs['data-tone'], 'err')
  assert.equal(iphone.el('hcopy').textContent, '复制', '没复制上就别显示「已复制」')
  iphone.win.navigator.clipboard.writeText = () => Promise.resolve()
  iphone.el('hcopy').onclick()
  await settle()
  assert.equal(iphone.el('hcopy').textContent, '已复制')
})

test('PAIR_PAGE：问开不开通知时先静默预注册 SW（不弹权限）', async () => {
  const log = []
  const env = pageEnv({
    hash: '#pair=ABCDEFGH12345678', https: true,
    fetch: () => reply(200, { ok: true, device: { id: 'd1' } }),
    push: { status: () => Promise.resolve({ state: 'off' }), prepare: () => { log.push('prepare'); return Promise.resolve(null) }, enable: () => Promise.resolve({ ok: true }) },
  })
  env.run()
  await settle()
  assert.equal(env.el('b1').textContent, '开启任务通知')
  assert.deepEqual(log, ['prepare'])
})

// ── lib/client.js：极简 React + 真渲染 ───────────────────────────────────

const clientSrc = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const FRAG = Symbol('Fragment')

/** 够用的 React：createElement 记结构；hooks 按组件路径存；effects 在每次渲染后跑；setState 标脏后重渲 */
function createReact() {
  let cur = null
  let app = null
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]))
  const slot = (init) => { const i = cur.i++; if (!(i in cur.slots)) cur.slots[i] = init(); return cur.slots[i] }
  const R = {
    Fragment: FRAG,
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(init) {
      const s = slot(() => ({ v: typeof init === 'function' ? init() : init }))
      if (!s.set) s.set = (v) => { const nv = typeof v === 'function' ? v(s.v) : v; if (!Object.is(nv, s.v)) { s.v = nv; if (app) app.dirty = true } }
      return [s.v, s.set]
    },
    useRef: (v) => slot(() => ({ current: v === undefined ? null : v })),
    useCallback(fn, deps) { const s = slot(() => ({ fn, deps })); if (changed(s.deps, deps)) { s.fn = fn; s.deps = deps } return s.fn },
    useMemo(fn, deps) { const s = slot(() => ({ v: fn(), deps })); if (changed(s.deps, deps)) { s.v = fn(); s.deps = deps } return s.v },
    useEffect(fn, deps) {
      const s = slot(() => ({ fresh: true, deps: undefined, cleanup: null }))
      if (s.fresh || !deps || changed(s.deps, deps)) {
        s.fresh = false
        s.deps = deps
        app.effects.push(() => { if (s.cleanup) s.cleanup(); const c = fn(); s.cleanup = typeof c === 'function' ? c : null })
      }
    },
  }
  function mount(element) {
    const instances = new Map()
    let seen = new Set()
    app = { dirty: false, effects: [], tree: null }
    function node(el, path) {
      if (el == null || typeof el === 'boolean') return null
      if (typeof el === 'string' || typeof el === 'number') return String(el)
      if (Array.isArray(el)) return el.map((c, i) => node(c, `${path}[${c && c.props && c.props.key != null ? `k${c.props.key}` : i}]`))
      const { type, props, children } = el
      if (type === FRAG) return { type: FRAG, props, children: node(children, `${path}/F`) }
      if (typeof type === 'function') {
        const key = `${path}/${type.name || 'C'}`
        let inst = instances.get(key)
        if (!inst) { inst = { slots: [] }; instances.set(key, inst) }
        seen.add(key)
        const prev = cur
        cur = inst
        inst.i = 0
        const out = type(children.length ? { ...props, children: children.length === 1 ? children[0] : children } : props)
        cur = prev
        return node(out, key)
      }
      return { type, props, children: node(children, `${path}/${type}`) }
    }
    const drop = (inst) => { for (const s of inst.slots) if (s && s.cleanup) { s.cleanup(); s.cleanup = null } }
    function render() {
      for (let n = 0; n < 60; n++) {
        app.dirty = false
        seen = new Set()
        app.tree = node(element, 'root')
        for (const [k, inst] of instances) if (!seen.has(k)) { drop(inst); instances.delete(k) }
        for (const fx of app.effects.splice(0)) fx()
        if (!app.dirty) return app.tree
      }
      throw new Error('render loop')
    }
    const self = {
      render,
      get tree() { return app.tree },
      async flush(n = 10) { for (let i = 0; i < n; i++) { await tick(); if (app.dirty) render() } return app.tree },
      unmount() { for (const inst of instances.values()) drop(inst); instances.clear() },
    }
    render()
    return self
  }
  return { R, mount }
}

function* walk(n) {
  if (!n || typeof n !== 'object') return
  if (Array.isArray(n)) { for (const c of n) yield* walk(c); return }
  yield n
  yield* walk(n.children)
}
const findAll = (tree, pred) => [...walk(tree)].filter((n) => n.type !== FRAG && pred(n))
const find = (tree, pred) => findAll(tree, pred)[0] || null
const textOf = (n) => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.children) : '')
const button = (tree, re) => find(tree, (n) => n.type === 'button' && re.test(textOf(n)))
const cls = (name) => (n) => typeof n.props.className === 'string' && n.props.className.split(' ').includes(name)

function setGlobal(k, v) { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }) }

/** 装好全局（window / document / fetch …），跑 client.js，挂到假的 ctx 上 */
function loadClient({ phone = false, fetchImpl, push = null, ua = UA.android, baseURI, noDocument = false } = {}) {
  const { R, mount } = createReact()
  const winL = {}
  const replaced = []
  setGlobal('window', {
    __ModuleLoader__: { load: ({ factory }) => { loadClient.mod = factory((id) => (id === 'react' ? R : null)) } },
    addEventListener: (k, fn) => { (winL[k] ||= []).push(fn) },
    removeEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 800,
    __dshmPush: push,
  })
  if (noDocument) {
    delete globalThis.document
  } else {
    const doc = {
      documentElement: { hasAttribute: (k) => phone && k === 'data-dsh-mobile' },
      querySelector: () => ({}),
      createElement: () => ({ dataset: {}, style: {} }),
      head: { appendChild() {} },
      body: {},
      addEventListener() {},
      removeEventListener() {},
      visibilityState: 'visible',
    }
    if (baseURI !== undefined) doc.baseURI = baseURI
    setGlobal('document', doc)
  }
  setGlobal('navigator', { userAgent: ua, language: 'zh-CN', clipboard: { writeText: () => Promise.resolve() } })
  setGlobal('location', { replace: (u) => replaced.push(u), reload: () => replaced.push('reload') })
  setGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  setGlobal('fetch', fetchImpl)
  new Function(clientSrc)()
  const mod = loadClient.mod
  const slots = []
  mod.apply({ slots: { register: (opts, C) => { slots.push({ opts, C }); return () => {} } }, effect: (fn) => fn() })
  const slot = (name) => slots.find((s) => s.opts.name === name)
  return { R, mount, mod, slots, slot, replaced, h: R.createElement }
}

const QR = { size: 25, path: 'M0 0h1v1H0z' }
function desktopState(over = {}) {
  const now = Date.now()
  return {
    pkg: '@orderg-x/dsh-mobile',
    plugin: '0.6.0',
    enabled: true,
    running: true,
    codeExpires: now + 9 * 60000,
    codeTtl: 600000,
    lan: { ip: '192.168.1.5', base: 'http://192.168.1.5:8848', url: 'http://192.168.1.5:8848/#pair=abc', qr: QR },
    tunnel: { on: true, mode: 'quick', state: 'on', base: 'https://a.trycloudflare.com', url: 'https://a.trycloudflare.com/#pair=abc', qr: QR, supported: true, target: 'http://127.0.0.1:8848', portWarning: '' },
    wake: { supported: true, mode: 'running', active: true },
    devices: [
      { id: 'd1', name: 'iPhone · Safari', via: 'tunnel', online: true, lastSeen: now, lastIp: '1.2.3.4', push: 1 },
      { id: 'd2', name: 'iPad · Safari', via: 'lan', online: false, lastSeen: now - 3 * 3600e3, lastIp: '192.168.1.9', push: 0 },
    ],
    push: { url: 'https://api.day.app/KEY', kind: 'bark', done: true, approval: true, last: null },
    webpush: {
      available: true, reason: '', mode: 'quick', count: 2, last: null,
      subs: [
        { id: 's1', deviceId: 'd1', deviceName: 'iPhone · Safari', browser: 'apple', lang: 'zh', created: now, lastOk: now, lastError: '', stale: false },
        { id: 's2', deviceId: 'd1', deviceName: 'iPhone · Safari', browser: 'fcm', lang: 'zh', created: now, lastOk: 0, lastError: 'HTTP 410', stale: true },
      ],
    },
    ...over,
  }
}
function panelFetch(state) {
  const posts = []
  const impl = (url, init = {}) => {
    if (init.method === 'POST') posts.push(JSON.parse(init.body))
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(typeof state === 'function' ? state() : state) })
  }
  return { posts, impl }
}

async function desktopPage(t, state) {
  const net = panelFetch(state)
  const c = loadClient({ fetchImpl: net.impl })
  const Card = c.slot('plugins.bundle.config').C
  const app = c.mount(c.h(Card, { view: 'full' }))
  t.after(() => app.unmount())
  await app.flush()
  return { ...c, app, posts: net.posts }
}

test('client：中英词典键 1:1、都不是空串、占位符一致，代码里用到的键全都有', () => {
  const { mod } = loadClient({ fetchImpl: () => new Promise(() => {}) })
  const { zh, en } = mod.__test
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const k of Object.keys(zh)) {
    assert.ok(typeof zh[k] === 'string' && zh[k].length, `zh.${k}`)
    assert.ok(typeof en[k] === 'string' && en[k].length, `en.${k}`)
    const marks = (s) => (s.match(/%[a-z]/g) || []).sort().join()
    assert.equal(marks(zh[k]), marks(en[k]), `占位符 ${k}`)
  }
  const used = new Set([...clientSrc.matchAll(/\bt\('([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]))
  for (const k of ['step1', 'step2', 'step3']) used.add(k)
  for (const k of ['bark', 'serverchan', 'ntfy', 'feishu', 'wecom', 'dingtalk', 'telegram', 'webhook']) used.add(`kind_${k}`)
  for (const k of ['fcm', 'apple', 'mozilla', 'wns', 'other']) used.add(`br_${k}`)
  for (const k of ['insecure', 'inapp', 'ios_old', 'unsupported', 'denied']) used.add(`st_${k}`)
  for (const k of ['denied', 'dismissed', 'https']) used.add(`phPushErr_${k}`)
  for (const k of used) assert.ok(k in zh, `缺词条 ${k}`)
  assert.ok(used.size > 150)
})

test('client：桌面设置页是四张卡——总览、通知中心、已配对设备、折叠的连接与电源', async (t) => {
  const { app } = await desktopPage(t, desktopState())
  const root = find(app.tree, cls('dmb'))
  const cards = (root.children || []).flat(Infinity).filter((n) => n && typeof n === 'object' && cls('dmb-card')(n))
  assert.deepEqual(cards.map((n) => n.type), ['section', 'section', 'section', 'details'])
  assert.deepEqual(cards.slice(0, 3).map((n) => n.props['aria-label']), ['手机访问', '通知', '已配对设备'])
  assert.equal(cards[3].props.open, undefined, '连接与电源默认折叠')
  assert.match(textOf(cards[3]), /连接与电源/)
  assert.match(textOf(cards[3]), /免费临时隧道 · 防休眠：跑任务时/)
})

test('client：总览卡——脉冲圆点、胶囊摘要、200px 白底二维码 + 倒计时环、三步指引、复制带对勾、换一个', async (t) => {
  const { app, posts } = await desktopPage(t, desktopState())
  const card = find(app.tree, (n) => n.props['aria-label'] === '手机访问')
  const chips = findAll(card, cls('dmb-chip')).map(textOf)
  assert.deepEqual(chips, ['Wi-Fi 和流量', '1 台在线', '推送 1', '防休眠生效中'], '同一台手机两条订阅（一条失效）只算 1 台')
  assert.equal(find(card, cls('dmb-dot')).props['data-pulse'], '')
  const sw = find(card, (n) => n.props.role === 'switch')
  assert.equal(sw.props.checked, true)
  const box = find(card, cls('dmb-qrbox'))
  assert.match(box.props.style.background, /^conic-gradient\(var\(--dmb-accent\) \d+deg, var\(--dmb-line\) \d+deg\)$/)
  const qr = find(card, cls('dmb-qr'))
  assert.equal(find(qr, (n) => n.type === 'rect').props.fill, '#fff')
  assert.equal(find(qr, (n) => n.type === 'path').props.fill, '#111')
  assert.equal(findAll(card, (n) => n.type === 'li').length, 3)
  assert.match(textOf(find(card, cls('dmb-left'))), /^\d:\d\d 后失效 · 只能用一次$/)
  assert.match(textOf(card), /https:\/\/a\.trycloudflare\.com/)
  button(card, /^复制链接$/).props.onClick()
  await app.flush()
  assert.match(textOf(find(app.tree, (n) => n.props['aria-label'] === '手机访问')), /已复制/)
  button(app.tree, /^换一个$/).props.onClick()
  await app.flush()
  assert.equal(posts.at(-1).action, 'newCode')
  sw.props.onChange({ target: { checked: false } })
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, on: posts.at(-1).on }, { action: 'enable', on: false })
})

test('client：二维码过期盖一层「换一个」；端口冲突给警告；关着时只显示说明', async (t) => {
  const { app, posts } = await desktopPage(t, desktopState({ codeExpires: Date.now() - 1000, tunnel: { ...desktopState().tunnel, portWarning: '端口 8848 被占用' } }))
  const over = find(app.tree, cls('dmb-qrover'))
  assert.match(textOf(over), /二维码过期了/)
  button(over, /换一个/).props.onClick()
  await app.flush()
  assert.equal(posts.at(-1).action, 'newCode')
  assert.match(textOf(app.tree), /端口 8848 被占用/)

  const off = await desktopPage(t, desktopState({ enabled: false }))
  const card = find(off.app.tree, (n) => n.props['aria-label'] === '手机访问')
  assert.match(textOf(card), /打开后用手机扫码/)
  assert.equal(find(card, cls('dmb-qrbox')), null)
  assert.equal(find(off.app.tree, (n) => n.type === 'details'), null, '没开时不显示连接与电源')
})

test('client：通知中心——原生推送设备徽标、失效提示、单独移除、只推原生的测试；第三方推送只测 webhook；共用事件开关', async (t) => {
  const { app, posts } = await desktopPage(t, desktopState())
  const wp = find(app.tree, (n) => n.props['data-part'] === 'webpush')
  assert.match(textOf(wp), /浏览器原生推送推荐1 台已开启/)
  const rows = findAll(wp, cls('dmb-item'))
  assert.equal(rows.length, 2)
  assert.match(textOf(rows[0]), /iPhone · Safari.*Safari/)
  assert.match(textOf(rows[1]), /已失效.*到那台手机上重新开启一次/)
  assert.match(textOf(wp), /建议配置固定域名/)
  button(rows[1], /移除/).props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, id: posts.at(-1).id }, { action: 'webpushRemove', id: 's2' })
  button(find(app.tree, (n) => n.props['data-part'] === 'webpush'), /发一条试试/).props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, channel: posts.at(-1).channel }, { action: 'pushTest', channel: 'webpush' })

  const hook = find(app.tree, (n) => n.props['data-part'] === 'webhook')
  assert.match(textOf(hook), /第三方推送Bark/)
  assert.equal(find(hook, (n) => n.type === 'input').props.value, 'https://api.day.app/KEY')
  button(hook, /发一条试试/).props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, channel: posts.at(-1).channel }, { action: 'pushTest', channel: 'webhook' })

  const events = find(app.tree, (n) => n.props['data-part'] === 'events')
  const toggles = findAll(events, (n) => n.props.role === 'switch')
  assert.deepEqual(toggles.map((n) => n.props['aria-label']), ['任务跑完时（跑了 30 秒以上的）', '等你批准或回答时'])
  toggles[1].props.onChange({ target: { checked: false } })
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, approval: posts.at(-1).approval }, { action: 'push', approval: false })
})

test('client：通知中心——局域网给直白提示；什么都没开时不显示事件开关', async (t) => {
  const { app } = await desktopPage(t, desktopState({ push: { url: '', done: true, approval: true }, webpush: { available: false, reason: 'lan', mode: 'lan', count: 0, subs: [] } }))
  const wp = find(app.tree, (n) => n.props['data-part'] === 'webpush')
  assert.match(textOf(wp), /需要外网（https）通道/)
  assert.doesNotMatch(textOf(wp), /还没有设备开启/, '开不了时只给一条提示')
  assert.equal(button(wp, /发一条试试/), null)
  assert.equal(find(app.tree, (n) => n.props['data-part'] === 'events'), null)
})

test('client：已配对设备——设备图标、🔔 原生推送徽标、在线脉冲、改名、移除；「全部移除」要点两次', async (t) => {
  const { app, posts } = await desktopPage(t, desktopState())
  const card = find(app.tree, (n) => n.props['aria-label'] === '已配对设备')
  const rows = findAll(card, (n) => n.props['data-device'])
  assert.deepEqual(rows.map((n) => n.props['data-device']), ['d1', 'd2'])
  assert.ok(find(rows[0], (n) => n.props['aria-label'] === '已开启原生推送'))
  assert.equal(find(rows[1], (n) => n.props['aria-label'] === '已开启原生推送'), null)
  assert.equal(find(rows[0], cls('dmb-dot')).props['data-pulse'], '')
  assert.match(textOf(rows[0]), /在线 · 1\.2\.3\.4/)
  assert.match(textOf(rows[1]), /3 小时前 · 192\.168\.1\.9/)
  // iPad 用平板图标（rect 宽 15），iPhone 用手机图标（宽 11）
  assert.equal(find(rows[0], (n) => n.type === 'rect').props.width, 11)
  assert.equal(find(rows[1], (n) => n.type === 'rect').props.width, 15)

  const all = button(card, /全部移除/)
  assert.equal(all.props['data-tone'], 'danger')
  all.props.onClick()
  await app.flush()
  assert.equal(posts.length, 0, '第一次只是确认')
  const armed = button(find(app.tree, (n) => n.props['aria-label'] === '已配对设备'), /再点一次/)
  assert.equal(armed.props['data-armed'], '')
  armed.props.onClick()
  await app.flush()
  assert.equal(posts.at(-1).action, 'removeAll')

  button(findAll(app.tree, (n) => n.props['data-device'])[1], /^移除$/).props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, id: posts.at(-1).id }, { action: 'remove', id: 'd2' })
  button(findAll(app.tree, (n) => n.props['data-device'])[0], /改名/).props.onClick()
  await app.flush()
  const input = find(findAll(app.tree, (n) => n.props['data-device'])[0], (n) => n.type === 'input')
  input.props.onChange({ target: { value: '我的手机' } })
  await app.flush()
  button(findAll(app.tree, (n) => n.props['data-device'])[0], /保存/).props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, id: posts.at(-1).id, name: posts.at(-1).name }, { action: 'rename', id: 'd1', name: '我的手机' })
})

test('client：连接与电源——外网四选一卡片 + 固定域名表单 + 防休眠三档', async (t) => {
  const { app, posts } = await desktopPage(t, desktopState())
  const details = find(app.tree, (n) => n.type === 'details')
  const modes = findAll(details, cls('dmb-mcard'))
  assert.deepEqual(modes.map((n) => n.props['data-mode']), ['quick', 'named', 'custom', 'lan'])
  assert.equal(modes[0].props['aria-checked'], true)
  modes[1].props.onClick()
  await app.flush()
  const form = find(find(app.tree, (n) => n.type === 'details'), cls('dmb-form'))
  assert.ok(form, '选了固定域名就展开表单')
  assert.equal(findAll(form, (n) => n.type === 'input').length, 2)
  const seg = findAll(find(app.tree, (n) => n.type === 'details'), cls('dmb-segbtn'))
  assert.deepEqual(seg.map(textOf), ['跑任务时', '一直保持', '关闭'])
  seg[1].props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, mode: posts.at(-1).mode }, { action: 'wake', mode: 'always' })
  findAll(find(app.tree, (n) => n.type === 'details'), cls('dmb-mcard'))[3].props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, mode: posts.at(-1).mode }, { action: 'tunnelConfig', mode: 'lan' })
})

test('client：插件列表摘要带上推送数；旧版还装着时让路', async (t) => {
  const net = panelFetch(desktopState())
  const c = loadClient({ fetchImpl: net.impl })
  const app = c.mount(c.h(c.slot('plugins.row.config').C, { view: 'summary' }))
  t.after(() => app.unmount())
  await app.flush()
  assert.equal(app.tree, '已开启 · 2 台手机 · 推送 1')

  const old = await desktopPage(t, desktopState({ pkg: 'dsh-mobile' }))
  assert.match(textOf(old.app.tree), /旧版「dsh-mobile」还装着/)
})

test('client：会话顶栏弹窗——320px 同风格浮层：标题 + 通道胶囊 + 开关 → 二维码 + 倒计时环 → 连接状态 → 复制 / 换码 → 推送摘要', async (t) => {
  const net = panelFetch(desktopState())
  const c = loadClient({ fetchImpl: net.impl })
  const head = c.slot('conversation.session.header.utilities')
  assert.equal(head.opts.order, -9)
  const app = c.mount(c.h(head.C, { t: (k) => c.mod.__test.zh[k] ?? k }))
  t.after(() => app.unmount())
  await app.flush()
  const btn = find(app.tree, cls('dmb-hbtn'))
  assert.equal(btn.props['aria-expanded'], false)
  assert.equal(btn.props['data-s'], 'on')
  btn.props.onClick()
  await app.flush()
  const pop = find(app.tree, cls('dmb-pop'))
  assert.ok(pop)
  assert.equal(pop.props.role, 'dialog')
  assert.match(c.mod.__test.zh.popPush, /%n/)
  assert.ok(clientSrc.includes('.dmb-pop{position:fixed;z-index:1100;width:320px'))
  assert.equal(textOf(find(pop, cls('dmb-chip'))), 'Wi-Fi 和流量')
  assert.ok(find(pop, (n) => n.props.role === 'switch'))
  assert.ok(find(pop, cls('dmb-qrbox')))
  assert.ok(find(pop, cls('dmb-left')))
  assert.match(textOf(find(pop, cls('dmb-live'))), /手机已连接：iPhone · Safari/)
  assert.ok(button(pop, /复制链接/))
  assert.ok(button(pop, /换一个/))
  assert.equal(textOf(find(pop, cls('dmb-popfoot'))), '已开推送 1 台 · 管理：插件 → 手机端')
})

// ── 手机端两张卡 ──────────────────────────────────────────────────────────

function phoneFetch({ me, logout = { ok: true }, handoff = { code: '123456', expires: Date.now() + 120000 } } = {}) {
  const log = []
  const impl = (url, init = {}) => {
    log.push(init.method === 'POST' ? `POST ${url}` : `GET ${url}`)
    if (url === '/__dshm/me') return reply(200, me)
    if (url === '/__dshm/logout') return reply(200, logout)
    if (url === '/__dshm/handoff') return reply(200, handoff)
    return reply(404, {})
  }
  return { log, impl }
}
const ME = { device: { id: 'd1', name: 'iPhone · Safari', via: 'tunnel', lastIp: '1.2.3.4' }, live: true, push: { available: true, reason: '', publicKey: 'K', subscribed: true, count: 1, tunnelMode: 'quick' } }
function fakePush(state, { log = [], ios = false } = {}) {
  return {
    log,
    status: (p) => { log.push(['status', p]); return Promise.resolve({ state }) },
    enable: (o) => { log.push(['enable', o]); return Promise.resolve({ ok: true, state: 'on' }) },
    disable: () => { log.push(['disable']); return Promise.resolve({ ok: true }) },
    test: () => { log.push(['test']); return Promise.resolve({ ok: true }) },
    ios: () => ios,
    standalone: () => false,
  }
}
async function phonePage(t, { state = 'on', ios = false, me = ME, ...rest } = {}) {
  const push = fakePush(state, { ios })
  const net = phoneFetch({ me, ...rest })
  const c = loadClient({ phone: true, fetchImpl: (u, i) => { if (u === '/__dshm/logout') push.log.push(['logout']); return net.impl(u, i) }, push })
  const Card = c.slot('plugins.bundle.config').C
  const app = c.mount(c.h(Card, { view: 'full' }))
  t.after(() => app.unmount())
  await app.flush()
  return { ...c, app, push, net }
}

test('client 手机：两张卡——这台手机 + 推送到这台手机；不注册顶栏按钮', async (t) => {
  const { app, slot } = await phonePage(t)
  assert.equal(slot('conversation.session.header.utilities'), undefined)
  const cards = findAll(app.tree, cls('dmb-card'))
  assert.deepEqual(cards.map((n) => n.props['data-part']), ['this-phone', 'phone-push'])
  assert.match(textOf(cards[0]), /iPhone · Safari外网/)
  assert.match(textOf(cards[0]), /已连接 · 1\.2\.3\.4/)
  assert.ok(clientSrc.includes('.dmb-phone button,.dmb-phone .dmb-btn{min-height:44px'))
})

test('client 手机：推送已开——开关、测试通知、临时隧道提示；关掉走 disable', async (t) => {
  const { app, push } = await phonePage(t, { state: 'on' })
  assert.deepEqual(push.log[0], ['status', ME.push], '用 /__dshm/me 的 push 段，不再多问一次')
  const card = find(app.tree, (n) => n.props['data-part'] === 'phone-push')
  assert.match(textOf(card), /推送到这台手机已开启/)
  assert.match(textOf(card), /电脑重启后地址会变/)
  const sw = find(card, (n) => n.props.role === 'switch')
  assert.equal(sw.props.checked, true)
  button(card, /发一条测试通知/).props.onClick()
  await app.flush()
  assert.deepEqual(push.log.at(-1), ['test'])
  assert.match(textOf(find(app.tree, (n) => n.props['data-part'] === 'phone-push')), /已发出/)
  sw.props.onChange({ target: { checked: false } })
  await app.flush()
  assert.ok(push.log.some((x) => x[0] === 'disable'))
})

test('client 手机：推送没开 / 已失效——打开开关调 enable(deviceId, push)', async (t) => {
  for (const state of ['off', 'stale']) {
    const { app, push } = await phonePage(t, { state })
    const card = find(app.tree, (n) => n.props['data-part'] === 'phone-push')
    if (state === 'stale') assert.match(textOf(card), /订阅已失效/)
    const sw = find(card, (n) => n.props.role === 'switch')
    assert.equal(sw.props.checked, false)
    sw.props.onChange({ target: { checked: true } })
    await app.flush()
    const call = push.log.find((x) => x[0] === 'enable')
    assert.deepEqual(call[1], { deviceId: 'd1', push: ME.push })
    assert.match(textOf(find(app.tree, (n) => n.props['data-part'] === 'phone-push')), /通知已开启/)
  }
})

test('client 手机：iOS 标签页——三步加主屏引导（带编号和分享图标），开不了推送的状态都说人话', async (t) => {
  const { app } = await phonePage(t, { state: 'ios-home' })
  const guide = find(app.tree, (n) => n.props['data-part'] === 'ios-home')
  const items = findAll(guide, (n) => n.type === 'li')
  assert.equal(items.length, 3)
  assert.deepEqual(items.map((li) => textOf(find(li, cls('dmb-num')))), ['1', '2', '3'])
  assert.match(textOf(items[0]), /分享/)
  assert.ok(find(items[0], (n) => n.type === 'svg'), '分享图标')
  assert.match(textOf(items[1]), /添加到主屏幕/)
  assert.equal(find(find(app.tree, (n) => n.props['data-part'] === 'phone-push'), (n) => n.props.role === 'switch'), null)

  const want = { insecure: /外网（https）/, inapp: /在浏览器打开/, denied: /通知被拒绝了/, 'ios-old': /iOS 16\.4/, unsupported: /不支持网页通知/ }
  for (const [state, re] of Object.entries(want)) {
    const p = await phonePage(t, { state })
    const note = find(p.app.tree, (n) => n.props['data-state'] === state)
    assert.ok(note, state)
    assert.match(textOf(note), re)
  }
})

test('client 手机：iOS Safari 标签页能生成 6 位主屏交接码（大号等宽 + 倒计时）', async (t) => {
  const { app, net } = await phonePage(t, { state: 'ios-home', ios: true })
  const part = find(app.tree, (n) => n.props['data-part'] === 'handoff')
  assert.ok(part)
  button(part, /生成主屏交接码/).props.onClick()
  await app.flush()
  assert.ok(net.log.includes('POST /__dshm/handoff'))
  const code = find(app.tree, cls('dmb-code'))
  assert.equal(textOf(code), '123 456')
  assert.match(textOf(find(find(app.tree, (n) => n.props['data-part'] === 'handoff'), cls('dmb-left'))), /^[12]:\d\d 内有效 · 只能用一次$/)

  const android = await phonePage(t, { state: 'on', ios: false })
  assert.equal(find(android.app.tree, (n) => n.props['data-part'] === 'handoff'), null, '不是 iOS 标签页就不给交接码')
})

test('client 手机：退出要点两次，先退订本机推送再登出，然后回首页', async (t) => {
  const { app, push, replaced } = await phonePage(t, { state: 'on' })
  const out = () => button(find(app.tree, (n) => n.props['data-part'] === 'this-phone'), /退出|确认/)
  out().props.onClick()
  await app.flush()
  assert.equal(push.log.filter((x) => x[0] === 'disable' || x[0] === 'logout').length, 0)
  assert.match(textOf(out()), /再点一次确认退出/)
  out().props.onClick()
  await app.flush()
  const order = push.log.map((x) => x[0]).filter((x) => x === 'disable' || x === 'logout')
  assert.deepEqual(order, ['disable', 'logout'])
  assert.deepEqual(replaced, ['/'])
})

test('client 手机：读不到连接信息给提示；摘要视图只说一句', async (t) => {
  const c = loadClient({ phone: true, fetchImpl: () => reply(401, {}), push: fakePush('off') })
  const app = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
  t.after(() => app.unmount())
  await app.flush()
  assert.match(textOf(app.tree), /读不到这台手机的连接信息/)
  const sum = c.mount(c.h(c.slot('plugins.row.config').C, { view: 'summary' }))
  assert.equal(sum.tree, '这台手机已连接')
})

// ── 三路审查回归：手机推送状态、退出超时、轮询竞态、草稿、单选键盘、冷启动直达、台数、复制、对比度 ──

test('client 手机：开 / 关推送后立刻重读 /__dshm/me，按最新 push 段刷新开关、失效提示和测试按钮', async (t) => {
  // 本地有订阅、电脑那边不认（subscribed:false）→ stale；跟真的 status() 一样只看传进来的 push 段
  let subscribed = false
  let local = true
  const log = []
  const push = {
    ...fakePush('off', { log }),
    status: (p) => { log.push(['status', p]); return Promise.resolve({ state: !local ? 'off' : p && p.subscribed ? 'on' : 'stale' }) },
    enable: (o) => { log.push(['enable', o]); subscribed = true; local = true; return Promise.resolve({ ok: true, state: 'on' }) },
    disable: () => { log.push(['disable']); subscribed = false; local = false; return Promise.resolve({ ok: true, localOk: true, serverOk: true }) },
    prepare: () => { log.push(['prepare']); return Promise.resolve(null) },
  }
  const meCalls = []
  const c = loadClient({ phone: true, push, fetchImpl: (u) => { if (u === '/__dshm/me') { meCalls.push(u); return reply(200, { ...ME, push: { ...ME.push, subscribed } }) } return reply(404, {}) } })
  const app = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
  t.after(() => app.unmount())
  await app.flush()
  const card = () => find(app.tree, (n) => n.props['data-part'] === 'phone-push')
  assert.match(textOf(card()), /订阅已失效/)
  assert.ok(log.some((x) => x[0] === 'prepare'), '显示开关时静默预注册 SW')
  assert.equal(button(card(), /发一条测试通知/), null)

  find(card(), (n) => n.props.role === 'switch').props.onChange({ target: { checked: true } })
  await app.flush(20)
  assert.equal(meCalls.length, 2, '开启后重读 /__dshm/me')
  const on = textOf(card())
  assert.match(on, /推送到这台手机已开启/)
  assert.match(on, /通知已开启/)
  assert.doesNotMatch(on, /订阅已失效/, '不再「已开启」和「已失效」同时出现')
  assert.ok(button(card(), /发一条测试通知/), '测试按钮出来了')
  assert.equal(find(card(), (n) => n.props.role === 'switch').props.checked, true)

  find(card(), (n) => n.props.role === 'switch').props.onChange({ target: { checked: false } })
  await app.flush(20)
  assert.equal(meCalls.length, 3, '关闭后也重读')
  assert.match(textOf(card()), /推送到这台手机未开启/)
  assert.equal(button(card(), /发一条测试通知/), null)
})

test('client 手机：关推送失败如实报错、开关保持真实状态可重试', async (t) => {
  const push = { ...fakePush('on'), disable: () => Promise.resolve({ ok: false, localOk: false, serverOk: true, error: 'unsubscribe', state: 'on' }) }
  const c = loadClient({ phone: true, push, fetchImpl: phoneFetch({ me: ME }).impl })
  const app = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
  t.after(() => app.unmount())
  await app.flush()
  const card = () => find(app.tree, (n) => n.props['data-part'] === 'phone-push')
  find(card(), (n) => n.props.role === 'switch').props.onChange({ target: { checked: false } })
  await app.flush(20)
  const note = find(card(), (n) => n.props.role === 'status')
  assert.equal(note.props['data-tone'], 'err')
  assert.equal(textOf(note), '没关成功：unsubscribe，请重试')
  const sw = find(card(), (n) => n.props.role === 'switch')
  assert.equal(sw.props.checked, true, '还开着就显示开着')
  assert.equal(sw.props.disabled, false, '可以再点一次重试')
})

test('client 手机：退出请求 6 秒超时就放弃并提示重试，不会卡在「正在退出…」', async (t) => {
  const realST = globalThis.setTimeout
  setGlobal('setTimeout', (fn, ms, ...a) => realST(fn, ms === 6000 ? 1 : ms, ...a))
  t.after(() => setGlobal('setTimeout', realST))
  let signal = null
  const push = fakePush('on')
  const c = loadClient({ phone: true, push, fetchImpl: (u, init = {}) => {
    if (u === '/__dshm/me') return reply(200, ME)
    if (u === '/__dshm/logout') { signal = init.signal; return new Promise(() => {}) }
    return reply(404, {})
  } })
  const app = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
  t.after(() => app.unmount())
  await app.flush()
  const part = () => find(app.tree, (n) => n.props['data-part'] === 'this-phone')
  button(part(), /退出这台手机/).props.onClick()
  await app.flush()
  button(part(), /再点一次确认退出/).props.onClick()
  await app.flush()
  await new Promise((r) => realST(r, 30))
  await app.flush()
  assert.ok(signal && signal.aborted, '超时后 abort 掉请求')
  assert.match(textOf(part()), /退出没成功，请重试/)
  assert.doesNotMatch(textOf(part()), /正在退出/)
  assert.deepEqual(c.replaced, [], '没退成就不跳走')
})

test('client：旧轮询不覆盖刚保存的状态，同一时刻最多一个 GET 在途', async (t) => {
  const realSI = globalThis.setInterval
  const realCI = globalThis.clearInterval
  const intervals = new Map()
  let iid = 0
  setGlobal('setInterval', (fn) => { intervals.set(++iid, fn); return iid })
  setGlobal('clearInterval', (x) => { intervals.delete(x) })
  t.after(() => { setGlobal('setInterval', realSI); setGlobal('clearInterval', realCI) })
  const s1 = desktopState()
  const s2 = desktopState({ wake: { supported: true, mode: 'always', active: true } })
  const gets = []
  const impl = (url, init = {}) => {
    if (init.method === 'POST') return reply(200, s2)
    return new Promise((resolve) => gets.push((st) => resolve({ ok: true, status: 200, json: () => Promise.resolve(st) })))
  }
  const c = loadClient({ fetchImpl: impl })
  const app = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
  t.after(() => app.unmount())
  const tickAll = () => { for (const fn of [...intervals.values()]) fn() }
  assert.equal(gets.length, 1)
  gets[0](s1)
  await app.flush()
  tickAll()
  assert.equal(gets.length, 2)
  tickAll()
  tickAll()
  assert.equal(gets.length, 2, '上一个 GET 还没回来就不再发')
  const seg = () => findAll(find(app.tree, (n) => n.type === 'details'), cls('dmb-segbtn'))
  seg()[1].props.onClick() // 保存「一直保持」
  await app.flush()
  assert.equal(seg()[1].props['aria-checked'], true)
  gets[1](s1) // 保存之前发出的那个旧轮询这才回来
  await app.flush()
  assert.equal(seg()[1].props['aria-checked'], true, '旧轮询结果作废，不把刚保存的改回去')
  tickAll()
  assert.equal(gets.length, 3, '旧的回来后轮询照常')
  gets[2](s2)
  await app.flush()
  assert.equal(seg()[1].props['aria-checked'], true)
})

test('client：外网表单草稿——正在输入的域名 / 网址不被后台刷新冲掉，保存成功后才跟服务器同步', async (t) => {
  let cur = desktopState({ tunnel: { ...desktopState().tunnel, mode: 'named', domain: 'a.example.com', hasToken: true, customUrl: 'https://old.example.com' } })
  const { app, posts } = await desktopPage(t, () => cur)
  const details = () => find(app.tree, (n) => n.type === 'details')
  const input = (label) => find(details(), (n) => n.type === 'input' && n.props['aria-label'] === label)
  const refresh = async () => { findAll(details(), cls('dmb-segbtn'))[1].props.onClick(); await app.flush() } // 借一次保存拿到最新状态
  assert.equal(input('域名').props.value, 'a.example.com')
  input('域名').props.onChange({ target: { value: 'b.example.com' } })
  await app.flush()
  cur = { ...cur, tunnel: { ...cur.tunnel, domain: 'c.example.com' } } // 服务器上的值变了
  await refresh()
  assert.equal(input('域名').props.value, 'b.example.com', '没保存的草稿不被冲掉')
  cur = { ...cur, tunnel: { ...cur.tunnel, domain: 'b.example.com' } }
  button(find(details(), cls('dmb-form')), /^保存$/).props.onClick()
  await app.flush()
  assert.deepEqual({ action: posts.at(-1).action, mode: posts.at(-1).mode, domain: posts.at(-1).domain }, { action: 'tunnelConfig', mode: 'named', domain: 'b.example.com' })
  cur = { ...cur, tunnel: { ...cur.tunnel, domain: 'd.example.com' } }
  await refresh()
  assert.equal(input('域名').props.value, 'd.example.com', '保存后不再是草稿：跟着服务器走')

  findAll(details(), cls('dmb-mcard'))[2].props.onClick() // 自有网址
  await app.flush()
  assert.equal(input('网址').props.value, 'https://old.example.com')
  input('网址').props.onChange({ target: { value: 'https://new.example.com' } })
  await app.flush()
  cur = { ...cur, tunnel: { ...cur.tunnel, customUrl: 'https://other.example.com' } }
  await refresh()
  assert.equal(input('网址').props.value, 'https://new.example.com')
})

test('client：外网四选一和防休眠三档——aria-checked 跟高亮一致，方向键切换焦点和选中（首尾循环）', async (t) => {
  const { app, posts } = await desktopPage(t, desktopState())
  const details = () => find(app.tree, (n) => n.type === 'details')
  const modes = () => findAll(details(), cls('dmb-mcard'))
  modes()[1].props.onClick()
  await app.flush()
  assert.deepEqual(modes().map((n) => n.props['aria-checked']), [false, true, false, false], '点了固定域名：读屏和高亮说的是同一个')
  assert.deepEqual(modes().map((n) => n.props['data-on']), [undefined, '', undefined, undefined])
  assert.deepEqual(modes().map((n) => n.props.tabIndex), [-1, 0, -1, -1], '只有选中的那个进 Tab 顺序')
  const focused = []
  const ev = (key) => ({ key, preventDefault: () => focused.push('prevent'), currentTarget: { parentNode: { querySelector: (sel) => ({ focus: () => focused.push(sel) }) } } })
  modes()[1].props.onKeyDown(ev('ArrowRight'))
  await app.flush()
  assert.deepEqual(focused, ['prevent', '[data-key="custom"]'])
  assert.equal(modes()[2].props['aria-checked'], true)
  assert.ok(find(details(), (n) => n.props['aria-label'] === '网址'), '选中自有网址就展开表单')
  focused.length = 0
  modes()[0].props.onKeyDown(ev('ArrowUp'))
  await app.flush()
  assert.deepEqual(focused, ['prevent', '[data-key="lan"]'], '第一个往上回到最后一个')
  assert.deepEqual({ action: posts.at(-1).action, mode: posts.at(-1).mode }, { action: 'tunnelConfig', mode: 'lan' })
  focused.length = 0
  modes()[0].props.onKeyDown(ev('Tab'))
  assert.deepEqual(focused, [], '别的键不管')

  const seg = () => findAll(details(), cls('dmb-segbtn'))
  assert.deepEqual(seg().map((n) => n.props.tabIndex), [0, -1, -1])
  assert.equal(seg()[0].props.disabled, undefined, '忙的时候不 disabled（不然焦点会丢），改用 aria-disabled')
  seg()[0].props.onKeyDown(ev('ArrowLeft'))
  await app.flush()
  assert.equal(focused.at(-1), '[data-key="off"]')
  assert.deepEqual({ action: posts.at(-1).action, mode: posts.at(-1).mode }, { action: 'wake', mode: 'off' })
  seg()[0].props.onKeyDown(ev('ArrowDown'))
  await app.flush()
  assert.equal(focused.at(-1), '[data-key="always"]')
  assert.deepEqual({ action: posts.at(-1).action, mode: posts.at(-1).mode }, { action: 'wake', mode: 'always' })
  const n = posts.length
  seg()[2].props.onKeyDown(ev('ArrowRight'))
  await app.flush()
  assert.equal(focused.at(-1), '[data-key="running"]', '最后一个往右回到第一个')
  assert.equal(posts.length, n, '回到当前档位不重复保存')
})

test('client：冷启动通知直达——切过去后复检两次，宿主把选中切回空白会话就再切；用户自己点了立刻收手', async () => {
  const { mod } = loadClient({ phone: true, fetchImpl: () => new Promise(() => {}) })
  const { consumeTargetSession, currentSessionOf } = mod.__test
  const store = new Map()
  setGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) })
  const docL = {}
  setGlobal('document', { ...globalThis.document, addEventListener: (k, fn) => { (docL[k] ||= []).push(fn) }, removeEventListener: (k, fn) => { docL[k] = (docL[k] || []).filter((f) => f !== fn) } })
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const ready = { list: { getSnapshot: () => ({ phase: 'ready' }), subscribe: () => () => {} } }

  // 读得到当前会话：被宿主恢复顶回空白会话就再切
  store.set('dshm.targetSession', 's/42')
  let current = 'blank'
  const opened = []
  let snap = { phase: 'loading' }
  const subs = []
  consumeTargetSession({ openSession: (id) => { opened.push(id); current = id }, getCurrentSessionId: () => current },
    { list: { getSnapshot: () => snap, subscribe: (fn) => { subs.push(fn); return () => {} } } }, { recheck: [15, 40] })
  assert.deepEqual(opened, [], '会话列表 ready 之前不动')
  snap = { phase: 'ready' }
  subs.forEach((fn) => fn())
  assert.deepEqual(opened, ['s/42'])
  assert.equal(store.get('dshm.targetSession'), 's/42', '第一次切过去先别清目标')
  current = 'blank' // 宿主启动恢复把选中切回了空白会话
  await wait(25)
  assert.deepEqual(opened, ['s/42', 's/42'], '复检发现被顶掉就再切一次')
  await wait(30)
  assert.deepEqual(opened, ['s/42', 's/42'], '已经在目标上就不重复切')
  assert.equal(store.has('dshm.targetSession'), false, '复检窗口结束才清目标')
  assert.equal((docL.pointerdown || []).length + (docL.keydown || []).length, 0, '监听收干净')

  // 读不到当前会话（官方没公开）：每次复检原样再切一次
  store.set('dshm.targetSession', 'abc')
  const blind = []
  consumeTargetSession({ openSession: (id) => blind.push(id) }, ready, { recheck: [5, 10] })
  await wait(25)
  assert.deepEqual(blind, ['abc', 'abc', 'abc'])
  assert.equal(store.has('dshm.targetSession'), false)

  // 用户在复检窗口里点了别的会话：立刻收手、清目标
  store.set('dshm.targetSession', 'mine')
  const mine = []
  consumeTargetSession({ openSession: (id) => mine.push(id) }, ready, { recheck: [15, 30] })
  assert.equal(docL.pointerdown.length, 1)
  docL.pointerdown[0]({ isTrusted: true })
  assert.equal(store.has('dshm.targetSession'), false)
  await wait(40)
  assert.deepEqual(mine, ['mine'], '不和用户抢')

  // 服务被换掉（cancel）：不再切，目标留给下一个 uiWorkspace
  store.set('dshm.targetSession', 'keep')
  const kept = []
  const cancel = consumeTargetSession({ openSession: (id) => kept.push(id) }, ready, { recheck: [10, 20] })
  cancel()
  await wait(30)
  assert.deepEqual(kept, ['keep'])
  assert.equal(store.get('dshm.targetSession'), 'keep')

  // openSession 抛错：目标保留、不抛出
  store.set('dshm.targetSession', 'x')
  assert.doesNotThrow(() => consumeTargetSession({ openSession: () => { throw new Error('not ready') } }, ready, { recheck: [5] }))
  await wait(15)
  assert.equal(store.get('dshm.targetSession'), 'x')

  // 可选探测：方法 / 属性 / 对象都认，抛错的跳过，什么都没有就 undefined
  assert.equal(currentSessionOf({ activeSessionId: 'p' }), 'p')
  assert.equal(currentSessionOf({ getSelectedSessionId: () => ({ id: 'q' }) }), 'q')
  assert.equal(currentSessionOf({ get currentSessionId() { throw new Error('private') }, selectedSessionId: 'r' }), 'r')
  assert.equal(currentSessionOf({ openSession() {} }), undefined)
  assert.equal(currentSessionOf(null), undefined)
})

test('client：推送台数按手机算——优先 deviceCount，否则未失效订阅按 deviceId 去重；摘要没明细时看设备', async (t) => {
  const { pushCountOf } = loadClient({ fetchImpl: () => new Promise(() => {}) }).mod.__test
  assert.equal(pushCountOf({ webpush: { deviceCount: 3, count: 9, subs: [] } }), 3)
  assert.equal(pushCountOf({ webpush: { count: 4, subs: [{ deviceId: 'a' }, { deviceId: 'a' }, { deviceId: 'b', stale: true }, { deviceId: 'c' }] } }), 2)
  assert.equal(pushCountOf({ webpush: { count: 3, subs: [] }, devices: [{ push: 2 }, { push: 0 }, { push: 1 }] }), 2, '摘要模式没有订阅明细')
  assert.equal(pushCountOf({ webpush: { count: 0, subs: [] }, devices: [{ push: 1 }] }), 0)
  assert.equal(pushCountOf(null), 0)

  const { app } = await desktopPage(t, desktopState({ webpush: { ...desktopState().webpush, deviceCount: 3 } }))
  assert.match(textOf(find(app.tree, (n) => n.props['aria-label'] === '手机访问')), /推送 3/)
  assert.match(textOf(find(app.tree, (n) => n.props['data-part'] === 'webpush')), /3 台已开启/)
})

test('client：交接码 / 链接复制失败给明确提示，不假装「已复制」；交接码在 iOS 上可长按选中', async (t) => {
  assert.match(clientSrc, /\.dmb-code\{[^}]*-webkit-user-select:all/)
  const { app, mod } = await phonePage(t, { state: 'ios-home', ios: true })
  navigator.clipboard.writeText = () => Promise.reject(new Error('NotAllowedError'))
  assert.equal(await mod.__test.copyText('1'), false, 'clipboard 拒绝、execCommand 也不行 → false')
  button(find(app.tree, (n) => n.props['data-part'] === 'handoff'), /生成主屏交接码/).props.onClick()
  await app.flush()
  const part = () => find(app.tree, (n) => n.props['data-part'] === 'handoff')
  button(part(), /^复制$/).props.onClick()
  await app.flush()
  assert.match(textOf(part()), /复制失败，请长按上方数字手动复制/)
  assert.ok(button(part(), /^复制$/), '没复制上：按钮不变成「已复制」')
  navigator.clipboard.writeText = () => Promise.resolve()
  button(part(), /^复制$/).props.onClick()
  await app.flush()
  assert.ok(button(part(), /已复制/))
  assert.doesNotMatch(textOf(part()), /复制失败/)

  const desk = await desktopPage(t, desktopState())
  navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))
  button(desk.app.tree, /^复制链接$/).props.onClick()
  await desk.app.flush()
  const card = find(desk.app.tree, (n) => n.props['aria-label'] === '手机访问')
  assert.match(textOf(card), /复制失败，请手动选中上方链接复制/)
  assert.doesNotMatch(textOf(card), /已复制/)
})

test('client：浅色下绿 / 黄 / 蓝胶囊文字对比度 ≥ 4.5:1，深色沿用亮色', () => {
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const over = (fg, pct) => fg.map((c) => c * pct + 255 * (1 - pct)) // 胶囊底色：color-mix(色 pct, transparent) 叠在白卡片上
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  for (const [ink, base, pct, name] of [['#147a3c', '#34c759', 0.15, 'ok'], ['#9a5a00', '#ff9f0a', 0.16, 'warn'], ['#2f4de0', '#4D6BFE', 0.14, 'accent']]) {
    assert.ok(clientSrc.includes(`--dmb-${name}-ink:${ink}`), name)
    assert.ok(ratio(hex(ink), over(hex(base), pct)) >= 4.5, `${name} ${ratio(hex(ink), over(hex(base), pct)).toFixed(2)}`)
    assert.match(clientSrc, new RegExp(`\\.dmb-chip\\[data-tone=${name === 'warn' ? 'wait\\],\\.dmb-chip\\[data-tone=warn' : name}\\]\\{[^}]*color:var\\(--dmb-${name}-ink\\)`))
  }
  assert.match(clientSrc, /@media \(prefers-color-scheme:dark\)\{\.dmb\{--dmb-ok-ink:var\(--dmb-ok\)/)
  assert.match(clientSrc, /light-dark\(#147a3c,var\(--dmb-ok\)\)/)
})

test('client：页面已开着时收到 dshm:session（SW postMessage）——立刻切、同样复检，切不了就把目标留给后到的 uiWorkspace', async () => {
  const { mod } = loadClient({ phone: true, fetchImpl: () => new Promise(() => {}) })
  const store = new Map()
  setGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) })
  const winL = {}
  window.addEventListener = (k, fn) => { (winL[k] ||= []).push(fn) }
  window.removeEventListener = () => {}
  const opened = []
  let current = 'blank'
  const ws = { openSession: (id) => { opened.push(id); current = id }, getCurrentSessionId: () => current }
  const give = {}
  mod.apply({ slots: { register: () => () => {} }, effect: (fn) => fn(), inject: (deps, cb) => { give[deps[0]] = cb } })
  give.sessions({ sessions: { list: { getSnapshot: () => ({ phase: 'ready' }), subscribe: () => () => {} } }, effect: () => {} })
  const fire = (id) => winL['dshm:session'].forEach((fn) => fn({ detail: id }))
  fire('early')
  assert.deepEqual(opened, [])
  assert.equal(store.get('dshm.targetSession'), 'early', 'uiWorkspace 还没到：先存着')
  give.uiWorkspace({ uiWorkspace: ws, effect: () => {} })
  assert.deepEqual(opened, ['early'], 'uiWorkspace 一到就接手')
  fire('s/7')
  assert.deepEqual(opened, ['early', 's/7'], '已经开着：立刻切，不等')
  assert.equal(store.get('dshm.targetSession'), 's/7', '切完先别清，复检要用')
  current = 'blank' // 宿主启动恢复顶回空白会话
  await new Promise((r) => setTimeout(r, 1000))
  assert.equal(opened.filter((x) => x === 's/7').length, 2, '复检时再切回来')
  assert.equal(current, 's/7')
  assert.equal(store.has('dshm.targetSession'), false)
})

test('复核边界：SW 精确脚本匹配、无 MessageChannel/navigate=null 兜底、410 本地退订、200 HTML 与冷启动等待期交互取消', async (t) => {
  // 1) /other/__dshm/sw.js 绝不被当成自己的 SW；getSubscription 失败 + unregister 失败返回 localOk:false；200 HTML 退订报 serverOk:false
  {
    const env = pushSandbox({ permission: 'granted', sub: 'match' })
    env.win.navigator.serviceWorker.getRegistrations = () => Promise.resolve([{
      scope: ORIGIN + '/__dshm/',
      active: { scriptURL: ORIGIN + '/other/__dshm/sw.js', state: 'activated' },
      pushManager: { getSubscription: async () => ({ endpoint: 'https://fcm.googleapis.com/x', unsubscribe: async () => true }) },
      unregister: async () => true,
    }])
    env.win.navigator.serviceWorker.getRegistration = () => Promise.resolve(null)
    const st = await env.win.__dshmPush.status({ available: true, publicKey: KEY_B64, subscribed: true })
    assert.equal(st.state, 'off', '子路径 /other/__dshm/sw.js 不算自己的 SW')

    const ownBroken = {
      scope: ORIGIN + '/__dshm/',
      active: { scriptURL: ORIGIN + '/__dshm/sw.js', state: 'activated' },
      pushManager: { getSubscription: async () => { throw new Error('idb') } },
      unregister: async () => false,
    }
    const env2 = pushSandbox({ permission: 'granted', sub: 'match' })
    env2.win.navigator.serviceWorker.getRegistrations = () => Promise.resolve([ownBroken])
    env2.win.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new Error('html') } })
    const dis = await env2.win.__dshmPush.disable()
    assert.equal(dis.ok, false)
    assert.equal(dis.localOk, false, '读订阅失败且注销失败不得报本地成功')
    assert.equal(dis.serverOk, false, '200 HTML 不得报服务端退订成功')

    // 410 时本地退订失败不得报已清理
    const env3 = pushSandbox({ permission: 'granted', sub: 'other', unsubscribeFails: true, fetchStatus: { '/__dshm/push/subscribe': 410 } })
    env3.win.localStorage.setItem('dshm.push', 'd1')
    env3.win.localStorage.setItem('dshm.push.prev', 'https://fcm.googleapis.com/old')
    const sr = await env3.win.__dshmPush.sync('d1')
    assert.equal(sr.ok, false)
    assert.equal(sr.removed, false)
  }

  // 2) SW：缺 MessageChannel 时走 navigate，navigate 返回 null 时退回 openWindow；pushsubscriptionchange 收到 410 本地退订，退订失败兜底注销 SW
  {
    const opened = []
    let unsubbed = 0
    let unregistered = 0
    let unsubOk = true
    const listeners = {}
    const sandbox = {
      self: null,
      location: { origin: ORIGIN },
      navigator: { language: 'zh-CN' },
      registration: {
        showNotification: async () => {},
        unregister: async () => { unregistered++; return true },
        pushManager: {
          subscribe: async () => ({ endpoint: 'https://fcm.googleapis.com/new', toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/new', keys: {} }), unsubscribe: async () => { unsubbed++; return unsubOk } }),
        },
      },
      clients: {
        matchAll: async () => [{ url: ORIGIN + '/', focused: true, focus: async () => ({ navigate: async () => null, postMessage: () => {} }) }],
        openWindow: async (u) => { opened.push(u); return null },
      },
      fetch: async () => ({ ok: false, status: 410 }),
      addEventListener: (k, fn) => { listeners[k] = fn },
      setTimeout, clearTimeout, URL, Promise, encodeURIComponent,
    }
    sandbox.self = sandbox
    vm.runInNewContext(swJs('0.6.0'), sandbox)
    let p1
    listeners.notificationclick({ notification: { close() {}, data: { session: 's1', url: '/#dshm-session=s1' } }, waitUntil: (p) => { p1 = p } })
    await p1
    assert.deepEqual(opened, ['/__dshm/go?s=s1'], '无 MessageChannel 且 navigate=null 时退回 openWindow(/__dshm/go)')
    let p2
    listeners.pushsubscriptionchange({ oldSubscription: { endpoint: 'https://fcm.googleapis.com/old', options: { applicationServerKey: new Uint8Array([1]) } }, waitUntil: (p) => { p2 = p } })
    await p2
    assert.equal(unsubbed, 1, 'SW 续订收到 410 时本地退订')
    assert.equal(unregistered, 0)
    unsubOk = false
    let p3
    listeners.pushsubscriptionchange({ oldSubscription: { endpoint: 'https://fcm.googleapis.com/old', options: { applicationServerKey: new Uint8Array([1]) } }, waitUntil: (p) => { p3 = p } })
    await p3
    assert.equal(unregistered, 1, 'SW 收到 410 且退订返回 false 时兜底 unregister')
  }

  // 3) 冷启动等待会话列表期间用户交互：立刻取消稍后自动跳转并清目标
  {
    const { consumeTargetSession } = loadClient({ phone: true, fetchImpl: () => new Promise(() => {}) }).mod.__test
    const store = new Map([['dshm.targetSession', 'from-push']])
    setGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) })
    const docL = {}
    document.addEventListener = (k, fn) => { (docL[k] ||= []).push(fn) }
    document.removeEventListener = () => {}
    let subCb = null
    const opened = []
    consumeTargetSession(
      { openSession: (id) => opened.push(id) },
      { list: { getSnapshot: () => ({ phase: 'loading' }), subscribe: (cb) => { subCb = cb; return () => {} } } },
      { recheck: [10] },
    )
    for (const fn of docL.pointerdown || []) fn({ isTrusted: true })
    assert.equal(store.has('dshm.targetSession'), false, '等待期间用户交互立即清目标')
    if (subCb) subCb()
    assert.deepEqual(opened, [], '随后列表 ready 也不再劫持用户选择')
  }

  // 4) 离线胶囊：201 带 device 不算恢复；PAIR_PAGE：200 HTML 不误判成功
  {
    const env = bootEnv({ me: () => Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ device: { id: 'd1' } }) }) })
    env.winL.offline.forEach((fn) => fn())
    env.winL.online.forEach((fn) => fn())
    await settle()
    assert.doesNotMatch(env.pill()['.t'].textContent, /已重新连接/, '201 不算有效 /__dshm/me')

    const pEnv = pageEnv({
      hash: '#pair=ABCDEFGH12345678',
      fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error('html')) }),
    })
    pEnv.run()
    await settle()
    assert.equal(pEnv.attrs['data-s'], 'network', '200 HTML 进 network 重试态，不误判配对成功')
  }

  // 5) 忙碌态下方向键不移动焦点 + 保存中继续输入不丢草稿
  {
    const hold = loadClient({
      fetchImpl: (u, init) => init && init.method === 'POST' ? new Promise(() => {}) : reply(200, desktopState()),
    })
    const app = hold.mount(hold.h(hold.slot('plugins.bundle.config').C, { view: 'full' }))
    t.after(() => app.unmount())
    await app.flush()
    let focused = false
    const modes = findAll(app.tree, (n) => n.props.role === 'radio' && n.props['data-mode'])
    modes[0].props.onClick() // quick -> busy
    await app.flush()
    const modesBusy = findAll(app.tree, (n) => n.props.role === 'radio' && n.props['data-mode'])
    modesBusy[0].props.onKeyDown({
      key: 'ArrowRight',
      preventDefault() {},
      currentTarget: { parentNode: { querySelector: () => ({ focus() { focused = true } }) } },
    })
    assert.equal(focused, false, '保存中按方向键不移动焦点')
  }
})

// ── 子路径反代基址与普通反代 /__dshm/me 回归 ──────────────────────────────

const CLIENT_GLOBALS = ['window', 'document', 'navigator', 'location', 'sessionStorage', 'fetch']
function withRestoredGlobals(t) {
  const saved = CLIENT_GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)])
  t.after(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc)
      else delete globalThis[k]
    }
  })
}

async function capturePanelRequests(t, opts, { triggerPost = false, checkHeader = false } = {}) {
  const urls = []
  const c = loadClient({
    ...opts,
    fetchImpl: (url, init = {}) => {
      urls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(desktopState()) })
    },
  })
  const fullApp = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
  try {
    await fullApp.flush()
    if (triggerPost) {
      button(fullApp.tree, /^换一个$/).props.onClick()
      await fullApp.flush()
    }
  } finally {
    fullApp.unmount()
  }

  const sumApp = c.mount(c.h(c.slot('plugins.row.config').C, { view: 'summary' }))
  try {
    await sumApp.flush()
  } finally {
    sumApp.unmount()
  }

  const headStart = urls.length
  if (checkHeader) {
    const head = c.slot('conversation.session.header.utilities')
    const headApp = c.mount(c.h(head.C, { t: (k) => c.mod.__test.zh[k] ?? k }))
    try {
      await headApp.flush()
      find(headApp.tree, cls('dmb-hbtn')).props.onClick()
      await headApp.flush()
    } finally {
      headApp.unmount()
    }
  }
  return { c, urls, headStart }
}

test('client：子路径反代下全量 GET、POST、?summary=1 与顶栏按钮均带前缀路径（非完整 URL）', async (t) => {
  withRestoredGlobals(t)
  const { urls, headStart } = await capturePanelRequests(
    t,
    { baseURI: 'http://nas.test:5666/app/Harness/dsh/' },
    { triggerPost: true, checkHeader: true },
  )
  const gets = urls.filter((r) => r.method === 'GET').map((r) => r.url)
  assert.ok(gets.includes('/app/Harness/dsh/dsh-mobile/panel'), `全量 GET 应走子路径，实际：${JSON.stringify(gets)}`)
  assert.ok(gets.includes('/app/Harness/dsh/dsh-mobile/panel?summary=1'), `summary GET 应走子路径，实际：${JSON.stringify(gets)}`)
  for (const u of gets) {
    assert.ok(u.startsWith('/app/Harness/dsh/dsh-mobile/panel'))
    assert.doesNotMatch(u, /^https?:\/\//)
  }

  const post = urls.find((r) => r.method === 'POST')
  assert.ok(post, '点击换一个应发出 POST')
  assert.equal(post.url, '/app/Harness/dsh/dsh-mobile/panel')
  assert.equal(post.body.action, 'newCode')

  // 顶栏按钮：收起态发 ?summary=1，点开后发全量
  const headUrls = urls.slice(headStart).map((r) => r.url)
  assert.equal(headUrls[0], '/app/Harness/dsh/dsh-mobile/panel?summary=1')
  assert.ok(headUrls.includes('/app/Harness/dsh/dsh-mobile/panel'))
})

test('client：根路径、index.html、双斜杠开头、about:blank、无 document、dsh-app://app/ 路径推导', async (t) => {
  withRestoredGlobals(t)
  const cases = [
    ['根路径', { baseURI: 'http://nas.test:5666/' }, '/dsh-mobile/panel'],
    ['index.html 结尾', { baseURI: 'http://nas.test:5666/app/Harness/dsh/index.html' }, '/app/Harness/dsh/dsh-mobile/panel'],
    ['双斜杠开头折叠单斜杠', { baseURI: 'http://nas.test:5666//evil.example/dsh/' }, '/evil.example/dsh/dsh-mobile/panel'],
    ['多斜杠根路径折叠', { baseURI: 'http://nas.test:5666///' }, '/dsh-mobile/panel'],
    ['about:blank', { baseURI: 'about:blank' }, '/dsh-mobile/panel'],
    ['无 document', { noDocument: true }, '/dsh-mobile/panel'],
    ['桌面版 dsh-app://app/', { baseURI: 'dsh-app://app/' }, '/dsh-mobile/panel'],
  ]
  for (const [label, opts, want] of cases) {
    const { urls } = await capturePanelRequests(t, opts)
    const gets = urls.map((r) => r.url)
    assert.ok(gets.includes(want), `${label}: 期望包含 ${want}，实际 ${JSON.stringify(gets)}`)
    assert.ok(gets.includes(`${want}?summary=1`), `${label}: 期望包含 ${want}?summary=1，实际 ${JSON.stringify(gets)}`)
    for (const u of gets) assert.ok(!u.startsWith('//'), `${label}: 绝不能出现协议相对路径 ${u}`)
  }
})

test('client：子路径普通反代（不经手机网关）下 /__dshm/me 返回 404 / 200 HTML / 200 无关 JSON 都保持桌面端，不误显手机界面也不报错', async (t) => {
  withRestoredGlobals(t)
  const meResponses = [
    ['404', () => reply(404, { error: 'not found' })],
    ['200 HTML', () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('Unexpected token <')) })],
    ['200 无关 JSON', () => reply(200, { ok: true, service: 'nas-portal' })],
  ]
  for (const [label, meReply] of meResponses) {
    const requested = []
    const c = loadClient({
      phone: false,
      baseURI: 'http://nas.test:5666/app/Harness/dsh/',
      fetchImpl: (url) => {
        requested.push(url)
        if (url === '/__dshm/me') return meReply()
        if (url.startsWith('/app/Harness/dsh/dsh-mobile/panel')) return reply(200, desktopState())
        return reply(404, {})
      },
    })
    assert.ok(c.slot('conversation.session.header.utilities'), `${label}: 普通反代应注册桌面顶栏按钮`)
    const app = c.mount(c.h(c.slot('plugins.bundle.config').C, { view: 'full' }))
    try {
      await app.flush()
      assert.ok(find(app.tree, (n) => n.props['aria-label'] === '手机访问'), `${label}: 应渲染桌面设置页`)
      assert.equal(find(app.tree, (n) => n.props['data-part'] === 'this-phone'), null, `${label}: 不得误显示手机端界面`)
      assert.equal(find(app.tree, (n) => n.props['data-tone'] === 'err'), null, `${label}: 不应出现错误提示`)
      assert.ok(!requested.some((u) => u.includes('/__dshm/')), `${label}: 非手机网关不应请求 /__dshm/*`)
    } finally {
      app.unmount()
    }
  }

  // 真手机网关（有 data-dsh-mobile）仍固定请求根路径 /__dshm/*
  const push = fakePush('ios-home', { ios: true })
  const net = phoneFetch({ me: ME })
  const p = loadClient({ phone: true, baseURI: 'http://nas.test:5666/app/Harness/dsh/', fetchImpl: net.impl, push })
  const pApp = p.mount(p.h(p.slot('plugins.bundle.config').C, { view: 'full' }))
  try {
    await pApp.flush()
    button(find(pApp.tree, (n) => n.props['data-part'] === 'handoff'), /生成主屏交接码/).props.onClick()
    await pApp.flush()
    assert.ok(net.log.includes('GET /__dshm/me'))
    assert.ok(net.log.includes('POST /__dshm/handoff'))
  } finally {
    pApp.unmount()
  }
})
