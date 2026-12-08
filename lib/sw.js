/**
 * 浏览器原生推送（Web Push）的手机端两件套：
 *
 *   swJs(version)  →  GET /__dshm/sw.js 返回的 Service Worker。作用域收窄在 /__dshm/，
 *                     只管收推送、弹通知、点通知回到对应会话：
 *                     绝不监听 fetch、绝不碰 CacheStorage（不和 DSH 官方将来的 SW 抢地盘，也不会把页面缓存坏）。
 *   PUSH_JS        →  内联进 boot.js 和配对页的一小段脚本，挂 window.__dshmPush：
 *                     status() / enable() / disable() / test() / sync(deviceId)。
 *
 * 两段都只用 ES5 + Promise 写（老 Safari / 安卓 WebView 都能解析），不引任何外部资源。
 * 注册一律带 scope: '/__dshm/'，所以取注册对象只能用 getRegistration('/__dshm/')，
 * 不能用 navigator.serviceWorker.ready（那个等的是管着当前页面 / 的 SW，永远等不到）。
 */

/** Service Worker 本体。version 写进脚本里：插件升级后脚本字节变了，浏览器就会装新版 */
export function swJs(version = '') {
  const v = JSON.stringify(String(version || '').slice(0, 40))
  return `/* dsh-mobile service worker v${String(version || '').replace(/[^\w.+-]/g, '').slice(0, 40)}
 * push only: no fetch handler, no CacheStorage. Scope: /__dshm/ */
'use strict'
var DSHM_SW_VERSION = ${v}
var ICON = '/__dshm/icon-192.png'

self.addEventListener('install', function () { self.skipWaiting() })
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()) })

function str(x, max) { return typeof x === 'string' ? x.slice(0, max || 300) : '' }
function zh() { try { return /^zh/i.test(self.navigator.language || '') } catch (e) { return false } }

/** 只认站内相对路径：/ 开头、不是 //（协议相对）、不带反斜杠和控制字符；别的一律回首页 */
function safeUrl(u) {
  u = str(u, 1000)
  if (u.charAt(0) !== '/' || u.charAt(1) === '/' || /[\\\\\\u0000-\\u001f\\u007f]/.test(u)) return '/'
  return u
}

/** 会话 id 拼进地址：已经带了 dshm-session 就不重复加；编码失败（孤立代理字符）就不带 */
function withSession(url, session) {
  if (!session || url.indexOf('dshm-session=') >= 0) return url
  try {
    return url + (url.indexOf('#') >= 0 ? '&' : '#') + 'dshm-session=' + encodeURIComponent(session)
  } catch (err) { return url }
}

/** 通知点开后能安全拼进 /__dshm/go?s= 的会话 id（和 boot.js / 配对页认的字符集一致） */
var SESSION_RE = /^[A-Za-z0-9._:@%\\/-]{1,160}$/
function okSession(s) { return typeof s === 'string' && SESSION_RE.test(s) ? s : '' }

function fallbackBody() { return zh() ? '电脑上的 DSH 有新动态' : 'Something happened in DSH on your computer' }

/** payload → { title, opts }；任何一步出错都由调用方兜底成一条默认通知 */
function build(e) {
  var d = null
  try { d = e && e.data ? e.data.json() : null } catch (err) {
    try { d = { body: e.data.text() } } catch (err2) { d = null }
  }
  if (!d || typeof d !== 'object') d = {}
  var kind = str(d.kind || d.type || d.event, 40)
  var urgent = kind === 'approval' || kind === 'question' || d.urgent === true
  var session = str(d.session || d.sessionId, 160)
  var url = withSession(safeUrl(d.url || (d.data && d.data.url) || '/'), session)
  var tag = str(d.tag, 120) || (session ? 'dshm-' + session : '')
  var opts = {
    body: str(d.body, 600) || fallbackBody(),
    icon: ICON,
    data: { url: url, session: session },
  }
  if (tag) {
    opts.tag = tag
    opts.renotify = urgent // renotify 必须配 tag，不然 showNotification 直接抛错
  }
  if (urgent) opts.requireInteraction = true
  return { title: str(d.title, 120) || 'DSH', opts: opts }
}

/** showNotification 同步抛错也收成一个被拒的 Promise */
function show(title, opts) {
  return new Promise(function (ok) { ok(self.registration.showNotification(title, opts)) })
}

self.addEventListener('push', function (e) {
  var note = null
  try { note = build(e) } catch (err) { note = null }
  if (!note) note = { title: 'DSH', opts: { body: fallbackBody(), icon: ICON, data: { url: '/', session: '' } } }
  var title = note.title
  var opts = note.opts
  // 不管 payload 解没解开，都必须弹一条：iOS 收到推送却不弹通知，会直接吊销这个订阅
  var shown = show(title, opts).catch(function () {
    return show(title, { body: opts.body, data: opts.data })
  }).catch(function () {
    return show('DSH', { body: fallbackBody() })
  }).catch(function () {})
  var badge = Promise.resolve()
  try { if (self.navigator.setAppBadge) badge = self.navigator.setAppBadge(1).catch(function () {}) } catch (err) {}
  e.waitUntil(Promise.all([shown, badge]))
})

/**
 * 发给窗口并等它回执（boot.js 收到后从 MessageChannel 回 { ok: true }）。
 * 没回执 = 那个窗口没挂 boot.js（比如卡在配对页）。没有 MessageChannel 的老环境：发了就算数，不去刷新人家的页面。
 */
function ask(client, msg, ms) {
  return new Promise(function (ok) {
    var done = false
    var t = 0
    var ch = null
    var finish = function (v) {
      if (done) return
      done = true
      try { clearTimeout(t) } catch (err) {}
      try { if (ch) ch.port1.close() } catch (err) {}
      ok(v)
    }
    try {
      if (typeof MessageChannel !== 'function') { finish(false); return }
      ch = new MessageChannel()
      ch.port1.onmessage = function (ev) { finish(!!(ev && ev.data && ev.data.ok === true)) }
      t = setTimeout(function () { finish(false) }, ms)
      client.postMessage(msg, [ch.port2])
    } catch (err) { finish(false) }
  })
}

/** 让窗口自己走到目标地址：只有本 SW 管着的窗口能 navigate，别的（DSH 首页在 / 下）退回 openWindow */
function navigateTo(win, target) {
  var p = null
  try { p = win && typeof win.navigate === 'function' ? win.navigate(target) : null } catch (err) { p = null }
  if (!p || typeof p.then !== 'function') return self.clients.openWindow(target)
  return p.then(function (w) { return w || self.clients.openWindow(target) }, function () { return self.clients.openWindow(target) })
}

function openAndTell(target, msg) {
  return Promise.resolve(self.clients.openWindow(target)).then(function (w) {
    if (w && msg.session) { try { w.postMessage(msg) } catch (err) {} }
    return w
  })
}

self.addEventListener('notificationclick', function (e) {
  var n = e.notification
  var data = (n && n.data) || {}
  try { n.close() } catch (err) {}
  try { if (self.navigator.clearAppBadge) self.navigator.clearAppBadge().catch(function () {}) } catch (err) {}
  var url = safeUrl(data.url)
  var session = okSession(data.session) // 不先截断：超长的 id 截一半会切到别的会话
  // 有会话就走同作用域的 /__dshm/go?s=：iOS 主屏冷启动会丢 # 后面的东西，查询串不会丢
  var target = url
  if (session) { try { target = '/__dshm/go?s=' + encodeURIComponent(session) } catch (err) { target = url } }
  var msg = { type: 'dshm:session', session: session, url: url }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var origin = self.location.origin
    var best = null
    for (var i = 0; i < list.length; i++) {
      var c = list[i]
      if (!c || typeof c.url !== 'string' || c.url.indexOf(origin + '/') !== 0) continue
      if (c.url.indexOf(origin + '/__dshm/') === 0) continue
      if (!best || c.focused || (c.visibilityState === 'visible' && !best.focused)) best = c
    }
    if (!best || !best.focus) return openAndTell(target, msg)
    return Promise.resolve(best.focus()).then(function (w) {
      var win = w || best
      if (!session) { try { win.postMessage(msg) } catch (err) {} return win }
      // 350ms 没回执：窗口停在配对页之类没挂 boot.js 的地方，直接带它去目标地址
      return ask(win, msg, 350).then(function (acked) { return acked ? win : navigateTo(win, target) })
    }, function () { return openAndTell(target, msg) })
  }).catch(function () {
    return Promise.resolve(self.clients.openWindow(target)).catch(function () {})
  }))
})

// 浏览器自己换了订阅（过期、密钥轮换）：尽量用原来的公钥续上，报给电脑（带上旧 endpoint，电脑好把旧的那条换掉）
self.addEventListener('pushsubscriptionchange', function (e) {
  var old = e.oldSubscription
  var key = old && old.options && old.options.applicationServerKey
  var prev = old && typeof old.endpoint === 'string' ? old.endpoint : ''
  var next = e.newSubscription ? Promise.resolve(e.newSubscription)
    : key ? self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      : self.registration.pushManager.getSubscription()
  e.waitUntil(next.then(function (sub) {
    if (!sub) return null
    var body = { subscription: sub.toJSON(), renew: true, lang: zh() ? 'zh' : 'en' }
    if (prev) body.previousEndpoint = prev
    return fetch('/__dshm/push/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      if (r && r.status === 410) {
        var drop = sub && typeof sub.unsubscribe === 'function'
          ? Promise.resolve().then(function () { return sub.unsubscribe() }).then(function (ok) { return ok !== false }, function () { return false })
          : Promise.resolve(false)
        return drop.then(function (ok) {
          if (ok) return null
          return self.registration && typeof self.registration.unregister === 'function'
            ? Promise.resolve().then(function () { return self.registration.unregister() }).catch(function () {})
            : null
        })
      }
      return null
    })
  }).catch(function () {}))
})
`
}


/**
 * 手机页面里的推送桥：window.__dshmPush。
 * 只在被调用时才碰浏览器 API；加载时除了挂对象什么都不做（配对页 / boot.js 的单测在极简沙箱里跑它）。
 *
 * 取注册对象一律走 findOwnReg()：只认作用域正好是 <origin>/__dshm/、脚本是 /__dshm/sw.js 的那个。
 * getRegistration('/__dshm/') 在没有我们自己的注册时会回管着 / 的那个（DSH 官方的 SW），
 * 盲信它去退订 / 注销会把官方的 SW 误杀。
 */
export const PUSH_JS = `;(function () {
  if (typeof window === 'undefined' || window.__dshmPush) return
  var SCOPE = '/__dshm/'
  var SCRIPT = '/__dshm/sw.js'
  var FLAG = 'dshm.push'
  var SYNC_AT = 'dshm.push.at'
  var PENDING = 'dshm.push.prev'
  var SYNC_EVERY = 6 * 3600 * 1000
  function nav() { try { return window.navigator || {} } catch (e) { return {} } }
  function ls(k, v) {
    try {
      var s = window.localStorage
      if (!s) return null
      if (v === undefined) return s.getItem(k)
      if (v === null) s.removeItem(k)
      else s.setItem(k, String(v))
    } catch (e) {}
    return null
  }
  function ua() { return String(nav().userAgent || '') }
  function ios() {
    var n = nav()
    return /iPhone|iPad|iPod/.test(ua()) || (n.platform === 'MacIntel' && n.maxTouchPoints > 1)
  }
  /** iOS 版本：优先 OS 17_2，iPadOS 桌面版 UA 只有 Version/17.2 */
  function iosVersion() {
    var m = /(?:iPhone|iPad|iPod)[^)]*? OS (\\d+)_(\\d+)/.exec(ua()) || /Version\\/(\\d+)\\.(\\d+)/.exec(ua())
    return m ? Number(m[1]) + Number(m[2]) / 100 : 0
  }
  function inapp() { return /MicroMessenger|\\bQQ\\/|Weibo|DingTalk|AliApp|Lark|Feishu|FBAN|FBAV|Instagram|\\bLine\\//i.test(ua()) }
  function standalone() {
    try { if (nav().standalone === true) return true } catch (e) {}
    try { return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) } catch (e) { return false }
  }
  function secure() {
    try { return window.isSecureContext === true && window.location.protocol === 'https:' } catch (e) { return false }
  }
  function sw() { var n = nav(); return n.serviceWorker || null }
  function supported() { return !!(sw() && window.PushManager && window.Notification) }
  function lang() { return /^zh/i.test(nav().language || '') ? 'zh' : 'en' }
  function noop() {}
  function timeout(p, ms) {
    return new Promise(function (ok, no) {
      var t = 0
      try { t = setTimeout(function () { no(new Error('timeout')) }, ms) } catch (e) {}
      p.then(function (v) { try { clearTimeout(t) } catch (e) {} ok(v) }, function (e) { try { clearTimeout(t) } catch (x) {} no(e) })
    })
  }
  function post(path, body) {
    return fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) {
        return r.json().then(
          function (j) { return { ok: !!r.ok && !!(j && typeof j === 'object'), status: r.status, body: j && typeof j === 'object' ? j : {} } },
          function () { return { ok: false, status: r.status, body: {} } }
        )
      })
  }
  function me() {
    return fetch('/__dshm/me', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('me ' + r.status)
      return r.json()
    })
  }
  function b64u(buf) {
    if (!buf) return ''
    var bytes = new Uint8Array(buf.buffer ? buf.buffer.slice(buf.byteOffset || 0, (buf.byteOffset || 0) + buf.byteLength) : buf)
    var s = ''
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
    return btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')
  }
  function unb64u(s) {
    s = String(s || '').replace(/-/g, '+').replace(/_/g, '/')
    while (s.length % 4) s += '='
    var bin = atob(s)
    var out = new Uint8Array(bin.length)
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  function keyOf(sub) {
    try { return b64u(sub && sub.options && sub.options.applicationServerKey) } catch (e) { return '' }
  }
  function endsWith(s, tail) { return typeof s === 'string' && s.length >= tail.length && s.slice(s.length - tail.length) === tail }
  function origin() { try { return String(window.location.origin || '') } catch (e) { return '' } }
  /** 是不是我们自己的注册：作用域正好是 <origin>/__dshm/，现有的每个 worker 都是 <origin>/__dshm/sw.js */
  function own(reg) {
    try {
      if (!reg || typeof reg.scope !== 'string') return false
      var o = origin()
      if (!o || o === 'null' || reg.scope !== o + SCOPE) return false
      var want = o + SCRIPT
      var ws = [reg.active, reg.waiting, reg.installing]
      var seen = 0
      for (var i = 0; i < ws.length; i++) {
        if (!ws[i]) continue
        seen++
        if (String(ws[i].scriptURL || '') !== want) return false
      }
      return seen > 0
    } catch (e) { return false }
  }
  /** 优先在 getRegistrations() 里精确找；没有这个 API 或没找到，再用 getRegistration('/__dshm/') 并严格过滤 */
  function findOwnReg() {
    var c = sw()
    if (!c) return Promise.resolve(null)
    var first = Promise.resolve(null)
    try {
      if (typeof c.getRegistrations === 'function') {
        first = Promise.resolve(c.getRegistrations()).then(function (list) {
          for (var i = 0; list && i < list.length; i++) if (own(list[i])) return list[i]
          return null
        }, function () { return null })
      }
    } catch (e) {}
    return first.then(function (r) {
      if (r || typeof c.getRegistration !== 'function') return r || null
      return Promise.resolve(c.getRegistration(SCOPE)).then(function (x) { return own(x) ? x : null }, function () { return null })
    }).catch(function () { return null })
  }
  function subscription(reg) {
    if (!reg || !reg.pushManager) return Promise.resolve(null)
    return Promise.resolve(reg.pushManager.getSubscription()).then(function (s) { return s || null }, function () { return null })
  }
  /** 等它真正激活（pushManager.subscribe 要一个 active 的 worker）。先看一眼状态再挂监听：已经 activated 就别空等 10 秒 */
  function waitActive(reg) {
    if (!reg || reg.active) return Promise.resolve(reg)
    var w = reg.installing || reg.waiting
    if (!w || w.state === 'activated') return Promise.resolve(reg)
    return timeout(new Promise(function (ok) {
      var check = function () { if (w.state === 'activated' || w.state === 'redundant') ok(reg) }
      try { w.addEventListener('statechange', check) } catch (e) { ok(reg) }
      check()
    }), 10000).then(function () { return reg }, function () { return reg })
  }
  /** 不需要网络就能判断的环境问题（按先后：先能改的、再是浏览器能力） */
  function envState() {
    if (!secure()) return 'insecure'
    if (inapp()) return 'inapp'
    if (ios()) {
      var v = iosVersion()
      if (v && v < 16.04) return 'ios-old'
      if (!standalone()) return 'ios-home'
    }
    if (!supported()) return 'unsupported'
    try { if (window.Notification.permission === 'denied') return 'denied' } catch (e) {}
    return ''
  }
  /**
   * 静默预注册（绝不弹权限）：设置页 / 配对页一显示「开启」按钮就调，把 /__dshm/sw.js 注册好、等它激活、存在内存里。
   * 用户一点开启，enable() 直接拿这个注册去 subscribe，中间不再隔着注册 / 激活的等待，iOS 的点击手势链不会断。
   */
  var prepared = null
  function forget() { prepared = null }
  function prepare() {
    if (prepared) return prepared
    try {
      if (envState() || typeof sw().register !== 'function') return Promise.resolve(null)
    } catch (e) { return Promise.resolve(null) }
    var p
    try {
      p = Promise.resolve(sw().register('/__dshm/sw.js', { scope: SCOPE, updateViaCache: 'none' })).then(waitActive)
    } catch (e) { p = Promise.reject(e) }
    var mine = p.then(function (reg) { return reg || null }, function () {
      if (prepared === mine) prepared = null
      return null
    })
    prepared = mine
    return mine
  }
  function info(push) {
    if (push && typeof push === 'object') return Promise.resolve({ push: push })
    return me().then(function (j) { return j || {} }, function () { return {} })
  }
  function result(state, extra) {
    var r = { state: state, ios: ios(), standalone: standalone(), secure: secure(), lang: lang() }
    try { r.permission = window.Notification ? window.Notification.permission : '' } catch (e) { r.permission = '' }
    if (extra) for (var k in extra) r[k] = extra[k]
    return r
  }
  /**
   * 状态：insecure | inapp | ios-old | ios-home | unsupported | denied | on | stale | off
   * push：/__dshm/me 里的 push 段（传了就不再请求一次）
   */
  function status(push) {
    try {
      var env = envState()
      if (env) return Promise.resolve(result(env))
      return info(push).then(function (j) {
        var p = (j && j.push) || {}
        if (p.available === false && (p.reason === 'lan' || p.reason === 'tunnel-off')) return result('insecure', { push: p })
        if (p.available === false) return result('unsupported', { push: p })
        return findOwnReg().then(subscription).then(function (sub) {
          if (!sub) return result('off', { push: p })
          var match = !p.publicKey || keyOf(sub) === p.publicKey
          var known = p.subscribed !== false && p.stale !== true
          return result(match && known ? 'on' : 'stale', { push: p, keyMatch: match })
        })
      }).catch(function () { return result('off') })
    } catch (e) {
      return Promise.resolve(result('unsupported'))
    }
  }
  /** 申请权限必须在点击的同一拍里调用（iOS 等过一次异步就不认这次点击了） */
  function askPermission() {
    try {
      var N = window.Notification
      if (N.permission === 'granted') return Promise.resolve('granted')
      return new Promise(function (ok) {
        var p = N.requestPermission(function (x) { ok(x) })
        if (p && p.then) p.then(ok, function () { ok('default') })
      })
    } catch (e) { return Promise.resolve('default') }
  }
  function enable(opts) {
    opts = opts || {}
    var env = envState()
    if (env) return Promise.resolve({ ok: false, error: env, state: env })
    // 第一件事：同一拍里要权限（在任何 await 之前），再复用预注册好的 SW（没预注册就现在开始，和权限弹窗并行）
    var perm = askPermission()
    var ready = prepare()
    return perm.then(function (p) {
      if (p !== 'granted') return { ok: false, error: p === 'denied' ? 'denied' : 'dismissed', state: p === 'denied' ? 'denied' : 'off' }
      return info(opts.push).then(function (j) {
        var p2 = (j && j.push) || {}
        var deviceId = opts.deviceId || (j && j.device && j.device.id) || ''
        if (!p2.publicKey) return { ok: false, error: p2.available === false ? (p2.reason || 'unavailable') : 'nokey', state: 'off' }
        var prev = ''
        return ready.then(function (reg) {
          if (!reg || !reg.pushManager) throw new Error('register')
          return subscription(reg).then(function (old) {
            if (old && keyOf(old) !== p2.publicKey) {
              prev = old.endpoint || ''
              return Promise.resolve().then(function () { return old.unsubscribe() }).catch(noop).then(function () { return null })
            }
            return old
          }).then(function (old) {
            return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(p2.publicKey) })
          })
        }).then(function (sub) {
          var body = { subscription: sub.toJSON(), lang: lang(), standalone: standalone() }
          if (prev) body.previousEndpoint = prev
          return post('/__dshm/push/subscribe', body).then(function (r) {
            if (!r.ok) return { ok: false, error: (r.body && r.body.error) || ('http ' + r.status), state: 'off' }
            if (deviceId) ls(FLAG, deviceId)
            ls(PENDING, null)
            ls(SYNC_AT, Date.now())
            return { ok: true, state: 'on' }
          })
        }, function (e) {
          forget() // 预注册的那个可能已经被注销了：下次重新注册
          return { ok: false, error: (e && e.name === 'NotAllowedError') ? 'denied' : 'subscribe', detail: String((e && e.message) || e), state: 'off' }
        })
      })
    }).catch(function (e) { return { ok: false, error: 'failed', detail: String((e && e.message) || e), state: 'off' } })
  }
  /**
   * 本地退订 + 注销自己的 SW（只动 findOwnReg 找到的那个）。
   * 结果：{ ok, endpoint, error }；退订失败但注销成功也算本地已关（注销会让订阅一起失效）
   */
  function local() {
    return findOwnReg().then(function (reg) {
      if (!reg) { forget(); return { ok: true, endpoint: '' } }
      var readSub = !reg.pushManager
        ? Promise.resolve({ ok: true, sub: null })
        : Promise.resolve().then(function () { return reg.pushManager.getSubscription() }).then(
            function (s) { return { ok: true, sub: s || null } },
            function () { return { ok: false, sub: null } }
          )
      return readSub.then(function (got) {
        var sub = got.sub
        var endpoint = sub ? sub.endpoint : ''
        var undo = !got.ok
          ? Promise.resolve(false)
          : sub
            ? Promise.resolve().then(function () { return sub.unsubscribe() }).then(function (x) { return x !== false }, function () { return false })
            : Promise.resolve(true)
        return undo.then(function (unsubscribed) {
          var gone = reg.unregister
            ? Promise.resolve().then(function () { return reg.unregister() }).then(function (x) { return x === true }, function () { return false })
            : Promise.resolve(false)
          return gone.then(function (unregistered) {
            forget()
            var ok = unsubscribed || unregistered
            return { ok: ok, endpoint: endpoint, error: ok ? '' : 'unsubscribe' }
          })
        })
      })
    }).catch(function () { return { ok: false, endpoint: '', error: 'local' } })
  }
  /** 关推送：本地和电脑两边分开算，哪边没成就如实报 { ok: false, localOk, serverOk, error } */
  function disable() {
    var server = post('/__dshm/push/unsubscribe', {}).then(function (r) { return r }, function () { return { ok: false, status: 0 } })
    return Promise.all([local(), server]).then(function (x) {
      var l = x[0] || {}
      var s = x[1] || {}
      var localOk = !!l.ok
      var serverOk = (!!s.ok && s.body && s.body.ok === true) || s.status === 401 // 401：这台手机已经不在电脑上了，那边也就没订阅可删
      if (localOk) { ls(FLAG, null); ls(SYNC_AT, null); ls(PENDING, null) }
      if (localOk && serverOk) return { ok: true, localOk: true, serverOk: true, server: true, state: 'off' }
      var error = !localOk ? (l.error || 'local') : s.status ? ((s.body && s.body.error) || ('http ' + s.status)) : 'network'
      return { ok: false, localOk: localOk, serverOk: serverOk, server: serverOk, error: error, state: localOk ? 'off' : 'on' }
    })
  }
  function test() {
    return post('/__dshm/push/test', {}).then(function (r) {
      return r.ok ? { ok: true } : { ok: false, error: r.status === 429 ? 'rate' : ((r.body && r.body.error) || ('http ' + r.status)) }
    }, function () { return { ok: false, error: 'network' } })
  }
  /** 把（续订出来的）订阅报给电脑：2xx 才记同步时间；410 = 电脑那边已删掉这台的订阅 → 本地也退掉、清标记 */
  function report(sub, prev) {
    var body = { subscription: sub.toJSON(), renew: true, lang: lang(), standalone: standalone() }
    if (prev) body.previousEndpoint = prev
    return post('/__dshm/push/subscribe', body).then(function (r) {
      if (r.ok) {
        ls(PENDING, null)
        ls(SYNC_AT, Date.now())
        return { ok: true, renewed: true }
      }
      if (r.status === 410) {
        return Promise.resolve().then(function () { return sub.unsubscribe() }).then(
          function (ok) {
            if (ok === false) return { ok: false, renewed: false, removed: false, error: 'unsubscribe' }
            ls(FLAG, null); ls(SYNC_AT, null); ls(PENDING, null)
            return { ok: true, renewed: false, removed: true }
          },
          function () { return { ok: false, renewed: false, removed: false, error: 'unsubscribe' } }
        )
      }
      if (prev) ls(PENDING, prev)
      return { ok: false, renewed: false, status: r.status, error: (r.body && r.body.error) || ('http ' + r.status) }
    }, function () {
      if (prev) ls(PENDING, prev)
      return { ok: false, renewed: false, error: 'network' }
    })
  }
  /**
   * 打开页面时静默核对（成功核对过才 6 小时内不再来）：
   *   - 标记是别的设备留下的（这台手机重配过）：清掉标记、本地退订，绝不自动重订
   *   - 电脑换了推送公钥、权限还在：用新公钥悄悄续上，带 previousEndpoint 报给电脑
   *   - 上次续订没报上去（网络 / 5xx）：这次把现有订阅再报一遍
   *   - 电脑那边没这条订阅了（桌面上被移除）：不动，由设置页提示「已失效」
   */
  var syncing = null
  function sync(deviceId, push) {
    if (syncing) return syncing
    var p = run(deviceId, push)
    syncing = p.then(function (r) { syncing = null; return r }, function () { syncing = null; return { ok: false } })
    return syncing
  }
  function run(deviceId, push) {
    try {
      var flag = ls(FLAG)
      if (!flag || !deviceId) return Promise.resolve({ ok: true, skipped: true })
      if (flag !== deviceId) {
        ls(FLAG, null)
        ls(SYNC_AT, null)
        ls(PENDING, null)
        return local().then(function () { return { ok: true, reset: true } })
      }
      var pending = ls(PENDING) || ''
      var at = Number(ls(SYNC_AT) || 0)
      if (!pending && at && Date.now() - at < SYNC_EVERY) return Promise.resolve({ ok: true, skipped: true })
      if (envState()) return Promise.resolve({ ok: true, skipped: true })
      var done = function (r) { if (r && r.ok) ls(SYNC_AT, Date.now()); return r }
      var fresh = push && typeof push === 'object' ? Promise.resolve({ push: push }) : me().then(function (j) { return j || {} }, function () { return null })
      return fresh.then(function (j) {
        if (!j) return { ok: false, renewed: false, error: 'me' }
        var p = j.push || {}
        if (!p.publicKey) return { ok: true, skipped: true }
        return findOwnReg().then(function (reg) {
          return subscription(reg).then(function (sub) {
            if (!sub) { ls(PENDING, null); return done({ ok: true }) }
            if (keyOf(sub) === p.publicKey) return pending ? report(sub, pending) : done({ ok: true })
            if (window.Notification.permission !== 'granted') return done({ ok: true })
            var prev = sub.endpoint || pending
            return Promise.resolve().then(function () { return sub.unsubscribe() }).catch(noop).then(function () {
              return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(p.publicKey) })
            }).then(function (next) { return report(next, prev) }, function () {
              if (prev) ls(PENDING, prev)
              return { ok: false, renewed: false, error: 'subscribe' }
            })
          })
        })
      }).catch(function () { return { ok: false, renewed: false } })
    } catch (e) { return Promise.resolve({ ok: false, renewed: false }) }
  }
  window.__dshmPush = { status: status, enable: enable, disable: disable, test: test, sync: sync, prepare: prepare, env: envState, ios: ios, standalone: standalone }
})();
`
