import test from 'node:test'
import assert from 'node:assert/strict'
import { createECDH, createDecipheriv, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createStore } from '../lib/store.js'
import { createWebPush, encrypt, loadVapid, parseSubscription, sendWebPush, vapidAuth } from '../lib/webpush.js'

const b64 = (value) => Buffer.from(value, 'base64url')
const encoded = (value) => value.toString('base64url')
const P256 = 'prime256v1'
const host = 'phone.example'
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-webpush-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createStore({ dir })
  const pair = () => store.pair(store.currentCode().value, { via: 'tunnel', host }).device
  return { dir, store, pair }
}
function receiver() {
  const ua = createECDH(P256)
  ua.generateKeys()
  const auth = randomBytes(16)
  const keys = { p256dh: encoded(ua.getPublicKey()), auth: encoded(auth) }
  const raw = (name = 'private-token') => ({ endpoint: 'https://fcm.googleapis.com/' + name, keys })
  return { ua, auth, keys, raw }
}

// Independent receiver: extract and expand with HMAC rather than the sender's HKDF implementation.
function decrypt(wire, ua, auth) {
  assert.equal(wire.readUInt32BE(16), 4096)
  assert.equal(wire[20], 65)
  const sender = wire.subarray(21, 86)
  const hmac = (key, data) => createHmac('sha256', key).update(data).digest()
  const expand = (key, info, length) => hmac(key, Buffer.concat([info, Buffer.from([1])])).subarray(0, length)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), sender])
  const ikm = expand(hmac(auth, ua.computeSecret(sender)), info, 32)
  const prk = hmac(wire.subarray(0, 16), ikm)
  const decipher = createDecipheriv('aes-128-gcm', expand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
    expand(prk, Buffer.from('Content-Encoding: nonce\0'), 12))
  decipher.setAuthTag(wire.subarray(-16))
  const clear = Buffer.concat([decipher.update(wire.subarray(86, -16)), decipher.final()])
  assert.equal(clear.at(-1), 2)
  return clear.subarray(0, -1)
}

test('RFC 8291 Appendix A keys reproduce the exact Section 5 ciphertext and header', () => {
  const as = createECDH(P256)
  as.setPrivateKey(b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'))
  const keys = { auth: 'BTBZMqHH6r4Tts7J_aSIgg', p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4' }
  const body = encrypt('When I grow up, I want to be a watermelon', keys, { salt: b64('DGv6ra1nlYgDCS1FRnbzlw'), ecdh: as })
  const example = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml'
    + 'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT'
    + 'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
  assert.deepEqual(body, b64(example))
  assert.equal(body.length, 144) // 86 header + 41 UTF-8 + delimiter + 16 tag
})

test('independent decryption round-trip, tamper detection, random salt/key, byte limit', () => {
  const { ua, auth, keys } = receiver()
  for (const payload of ['', '完成 🍉', '中'.repeat(1024)]) {
    const wire = encrypt(payload, keys)
    assert.equal(decrypt(wire, ua, auth).toString(), payload)
    assert.notDeepEqual(wire.subarray(0, 86), encrypt(payload, keys).subarray(0, 86))
    wire[86] ^= 1
    assert.throws(() => decrypt(wire, ua, auth))
  }
  assert.throws(() => encrypt('中'.repeat(1024) + 'a', keys), /large/)
})

test('VAPID persists, validates key pairing, rotates corrupt keys, and signs a 12h ES256 JWT cached per origin for 1h', (t) => {
  const { dir } = fixture(t)
  const { vapid, rotated } = loadVapid(dir)
  assert.equal(rotated, false)
  const file = path.join(dir, 'vapid.json')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(loadVapid(dir), { vapid, rotated: false })
  const point = b64(vapid.publicKey)
  assert.equal(point.length, 65)
  assert.equal(point[0], 4)
  assert.equal(b64(vapid.privateKey).length, 32)
  const now = 1234567890123
  const auth = (host, path, offset) => vapidAuth('https://' + host + '/' + path, vapid, { now: now + offset })
  const header = auth('push.example', 'one', 0)
  const [, jwt, key] = /^vapid t=([^,]+), k=(\S+)$/.exec(header)
  assert.equal(key, vapid.publicKey)
  const [h, p, sig] = jwt.split('.')
  assert.deepEqual(JSON.parse(b64(h)), { typ: 'JWT', alg: 'ES256' })
  assert.deepEqual(JSON.parse(b64(p)), { aud: 'https://push.example', exp: Math.floor(now / 1000) + 43200, sub: 'https://github.com/OrderG-X/dsh-mobile' })
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: encoded(point.subarray(1, 33)), y: encoded(point.subarray(33)) }, format: 'jwk' })
  assert.equal(b64(sig).length, 64)
  assert.ok(verify('sha256', Buffer.from(h + '.' + p), { key: pub, dsaEncoding: 'ieee-p1363' }, b64(sig)))
  assert.equal(header, auth('push.example', 'two', 3599999))
  assert.notEqual(header, auth('another.example', 'one', 0))
  assert.notEqual(header, auth('push.example', 'one', 3600000))
  for (const data of ['{', JSON.stringify({ ...vapid, publicKey: receiver().keys.p256dh })]) {
    fs.writeFileSync(file, data)
    const next = loadVapid(dir)
    assert.ok(next.rotated)
    assert.notEqual(next.vapid.publicKey, vapid.publicKey)
  }
})

test('subscription host, HTTPS, port, credentials, canonical base64url, and curve validation', () => {
  const { keys } = receiver()
  const parse = (endpoint, opts) => parseSubscription({ endpoint, keys }, opts)
  for (const [host, browser] of [['fcm.googleapis.com', 'fcm'], ['web.push.apple.com', 'apple'], ['eu.push.apple.com', 'apple'],
    ['updates.push.services.mozilla.com', 'mozilla'], ['a.notify.windows.com', 'wns']]) {
    assert.equal(parse('https://' + host + ':443/token').browser, browser)
  }
  for (const endpoint of ['http://fcm.googleapis.com/a', 'https://fcm.googleapis.com:444/a', 'https://u:p@fcm.googleapis.com/a',
    'https://notpush.apple.com/a', 'https://push.services.mozilla.com/a', 'https://fcm.googleapis.com.example/a', 'https://example.org/a',
    'https://fcm.googleapis.com/' + 'x'.repeat(1025)]) assert.throws(() => parse(endpoint))
  for (const ip of ['127.0.0.1', '[::1]']) assert.throws(() => parse('https://' + ip + '/token', { allowHost: () => true }))
  assert.equal(parse('https://fixture.example/a', { allowHost: (h) => h === 'fixture.example' }).endpoint, 'https://fixture.example/a')
  const badPoints = [encoded(Buffer.alloc(64)), encoded(Buffer.alloc(65)), encoded(Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]))]
  for (const patch of [...badPoints.map((p256dh) => ({ p256dh })), { auth: keys.auth + '=' }, { auth: encoded(randomBytes(15)) }]) {
    assert.throws(() => parseSubscription({ endpoint: 'https://fcm.googleapis.com/a', keys: { ...keys, ...patch } }))
  }
})

test('sendWebPush sets headers, encrypts JSON, rejects redirects, discards provider bodies and exceptions', async (t) => {
  const { dir } = fixture(t)
  const { vapid } = loadVapid(dir)
  const { raw, ua, auth } = receiver()
  const sub = raw()
  let canceled = false
  const payload = { title: 'Done', session: '完成' }
  const fetchImpl = async (url, opts) => {
    assert.equal(url, sub.endpoint)
    assert.equal(opts.method, 'POST')
    assert.equal(opts.redirect, 'error')
    assert.ok(opts.signal instanceof AbortSignal)
    assert.deepEqual(JSON.parse(decrypt(opts.body, ua, auth)), payload)
    assert.equal(opts.headers['Content-Encoding'], 'aes128gcm')
    assert.equal(opts.headers['Content-Type'], 'application/octet-stream')
    assert.equal(opts.headers.TTL, '60')
    assert.equal(opts.headers.Urgency, 'high')
    assert.equal(opts.headers.Topic, 'test_1')
    assert.match(opts.headers.Authorization, /^vapid t=/)
    return new Response(new ReadableStream({ cancel() { canceled = true } }, { highWaterMark: 0 }), { status: 201 })
  }
  const sent = await sendWebPush(sub, payload, { vapid, fetchImpl, ttl: 60, urgency: 'high', topic: 'test_1' })
  assert.equal(sent.ok, true)
  assert.equal(canceled, true)
  for (const topic of ['bad topic', 'x'.repeat(33)]) await assert.rejects(sendWebPush(sub, payload, { vapid, topic }), /topic/)
  let attempts = 0
  const redir = await sendWebPush(sub, {}, { vapid, fetchImpl: async (_url, opts) => {
    attempts++
    assert.equal(opts.redirect, 'error')
    throw new Error('redirect to ' + sub.endpoint)
  } })
  assert.equal(attempts, 1)
  assert.deepEqual(redir, { ok: false, status: 0, error: 'network' })
})

test('provider statuses update storage, honor backoff and redact all subscription and signing credentials', async (t) => {
  const { dir, store, pair } = fixture(t)
  const device = pair()
  const { raw, keys } = receiver()
  const logs = []
  let at = Date.UTC(2025, 0, 1), status = 201, retry = '', attempts = 0, authorization
  const { vapid } = loadVapid(dir)
  const webpush = createWebPush({ store, activeHosts: () => new Set([host]), now: () => at, log: (line) => logs.push(line),
    fetchImpl: async (_url, opts) => {
      attempts++
      authorization = opts.headers.Authorization
      return new Response(raw().endpoint + vapid.privateKey, { status, headers: { 'retry-after': retry } })
    } })
  const subscribe = () => webpush.subscribe(device, { subscription: raw(), lang: 'zh' }, { host })
  const { id } = subscribe()
  const row = () => store.listSubs()[0]
  for (status of [400, 401, 403]) {
    assert.equal(await webpush.test(), false)
    assert.ok(row().stale)
    assert.equal(row().id, id)
  }
  assert.equal(row().fails, 3)
  assert.equal(webpush.hasTargets(), false)
  const before = attempts
  assert.equal(await webpush.deliver('done'), false)
  assert.equal(await webpush.notifyStaleHosts(new Set([host])), false)
  assert.equal(attempts, before)
  webpush.subscribe(device, { renew: true, previousEndpoint: raw().endpoint, subscription: raw() }, { host })
  assert.equal(webpush.hasTargets(), true)
  status = 413
  assert.equal(await webpush.test(), false)
  assert.ok(logs.some((v) => v.includes('413')))
  for (status of [429, 500]) {
    retry = status === 429 ? '10' : new Date(at + 10000).toUTCString()
    assert.equal(await webpush.test(), false)
    assert.equal(row().retryAt, at + 10000)
    const was = attempts
    assert.equal(await webpush.test(), false)
    assert.equal(attempts, was)
    at += 10000
  }
  for (retry of ['86401', '9'.repeat(320), new Date(at + 7 * 86400000).toUTCString()]) {
    status = 429
    assert.equal(await webpush.test(), false)
    assert.equal(row().retryAt, at + 86400000)
    subscribe()
    assert.deepEqual([row().retryAt, row().fails, row().stale, row().lastError], [0, 0, false, ''])
  }
  status = 201
  assert.ok(await webpush.deliver('done', { session: 's' }))
  assert.deepEqual([row().lastOk, row().fails, row().stale, row().lastError, row().retryAt], [at, 0, false, '', 0])
  const state = webpush.state(false)
  assert.deepEqual(Object.keys(state.subs[0]).sort(), 'id deviceId deviceName browser lang created lastOk lastError stale'.split(' ').sort())
  const visible = JSON.stringify([state, webpush.state(true), logs, webpush.last])
  for (const secret of [raw().endpoint, keys.auth, keys.p256dh, vapid.privateKey, authorization.split(',')[0].slice(8),
    '"endpoint"', '"p256dh"', '"auth"', '"privateKey"']) assert.ok(!visible.includes(secret))
  for (status of [404, 410]) {
    subscribe()
    assert.equal(await webpush.deliver('done'), false)
    assert.equal(store.listSubs().length, 0)
  }
  subscribe()
  fs.writeFileSync(path.join(dir, 'vapid.json'), 'broken')
  const restarted = createWebPush({ store })
  assert.notEqual(restarted.publicKey, vapid.publicKey)
  assert.equal(row().stale, true)
  assert.ok(createStore({ dir }).listSubs()[0].stale)
})

test('six global send slots, device/host selection, an old 410 cannot delete a rebound subscription', async (t) => {
  const { store, pair } = fixture(t)
  const { raw } = receiver()
  const devices = [pair(), pair(), pair(), pair()]
  const received = []
  let pending = 0, peak = 0
  const gate = Promise.withResolvers()
  const webpush = createWebPush({ store, activeHosts: () => new Set([host]), fetchImpl: async (url) => {
    received.push(url)
    peak = Math.max(peak, ++pending)
    await gate.promise
    pending--
    return new Response(null, { status: url.endsWith('/0') ? 410 : 201 })
  } })
  const subscribe = (i, d, h) => webpush.subscribe(d, { subscription: raw(String(i)) }, { host: h })
  for (let i = 0; i < 9; i++) subscribe(i, devices[Math.floor(i / 3)], host)
  subscribe(9, devices[3], 'inactive.example')
  const all = webpush.deliver('approval')
  const one = webpush.test({ deviceId: devices[2].id })
  assert.equal(pending, 6)
  subscribe(0, devices[3], 'inactive.example')
  gate.resolve()
  assert.deepEqual(await Promise.all([all, one]), [true, true])
  assert.equal(peak, 6)
  assert.equal(received.length, 12)
  assert.ok(received.every((v) => !v.endsWith('/9')))
  assert.equal(store.listSubs().find((s) => s.endpoint.endsWith('/0')).deviceId, devices[3].id)
  assert.equal(webpush.unsubscribe(devices[0], { endpoint: raw('0').endpoint }).removed, 0)
  assert.equal(webpush.unsubscribe(devices[3], { endpoint: raw('0').endpoint }).removed, 1)
  assert.equal(webpush.unsubscribe(devices[3], {}).removed, 1)
})

test('failed registration stays inactive; a provider acceptance still counts if saving lastOk must be retried', async (t) => {
  const { dir, store, pair } = fixture(t)
  const dev = pair()
  const { raw } = receiver()
  const issues = []
  const wp = createWebPush({ store, activeHosts: () => new Set([host]), log: (s) => issues.push(s),
    fetchImpl: async () => new Response(null, { status: 201 }) })
  const register = () => wp.subscribe(dev, { subscription: raw() }, { host })
  const tmp = path.join(dir, 'push-subs.json.' + process.pid + '.tmp')
  fs.mkdirSync(tmp)
  assert.throws(register, /EISDIR|EPERM|EACCES/)
  assert.equal(wp.hasTargets(), false)
  fs.rmdirSync(tmp)
  register()
  fs.mkdirSync(tmp)
  assert.equal(await wp.test(), true)
  assert.equal(issues.length, 1)
  assert.ok(store.listSubs()[0].lastOk)
  fs.rmdirSync(tmp)
  store.flush()
  assert.deepEqual(createStore({ dir }).listSubs(), store.listSubs())
})

test('renewal requires an owned previous endpoint and persists its rotation atomically', (t) => {
  const { dir, store, pair } = fixture(t)
  const dev = pair(), other = pair()
  const { raw } = receiver()
  const wp = createWebPush({ store })
  const old = raw('old'), next = raw('next')
  const register = (device, subscription, fields) => wp.subscribe(device, { subscription, ...fields }, { host })
  const rotate = (device) => register(device, next, { renew: true, previousEndpoint: old.endpoint })
  const revoked = { message: 'revoked', status: 410 }
  assert.throws(() => register(dev, next, { renew: true }), revoked)
  const { id } = register(dev, old)
  register(other, raw('other'))
  assert.throws(() => rotate(other), revoked)
  store.updateSub(id, { stale: true, fails: 4, retryAt: Date.now() + 10000, lastError: 'HTTP 403' })
  assert.equal(register(dev, old, { renew: true, previousEndpoint: old.endpoint }).id, id)
  const [reset] = createStore({ dir }).subsForDevice(dev.id)
  assert.deepEqual([reset.stale, reset.fails, reset.retryAt, reset.lastError], [false, 0, 0, ''])
  const blocker = path.join(dir, 'push-subs.json.' + process.pid + '.tmp')
  fs.mkdirSync(blocker)
  assert.throws(() => rotate(dev), /EISDIR|EPERM|EACCES/)
  assert.deepEqual(store.subsForDevice(dev.id), [reset])
  fs.rmdirSync(blocker)
  assert.ok(rotate(dev).ok)
  assert.throws(() => rotate(dev), revoked)
  assert.deepEqual(createStore({ dir }).subsForDevice(dev.id).map((s) => s.endpoint), [next.endpoint])
  assert.ok(register(dev, next, { renew: true }).ok)
  // 同一设备还有其他订阅时，省略 previousEndpoint 绝不能凭空复活/注册被删的新端点
  assert.throws(() => register(dev, raw('resurrect'), { renew: true }), revoked)
})

test('state.deviceCount and activeCount exclude subscriptions on inactive hosts', (t) => {
  const { store, pair } = fixture(t)
  const dev1 = pair()
  const dev2 = pair()
  const { raw } = receiver()
  let active = new Set([host])
  const wp = createWebPush({ store, activeHosts: () => active })
  wp.subscribe(dev1, { subscription: raw('h1') }, { host })
  wp.subscribe(dev2, { subscription: raw('h2') }, { host: 'old.example.com' })
  const s = wp.state(false, store.list())
  assert.equal(s.count, 2)
  assert.equal(s.activeCount, 1)
  assert.equal(s.deviceCount, 1)
  active = new Set()
  assert.equal(wp.state(true, store.list()).deviceCount, 0)
})

test('every notification kind sends its delivery urgency and TTL to the provider', async (t) => {
  const { store, pair } = fixture(t)
  const { raw } = receiver()
  const headers = []
  const wp = createWebPush({ store, activeHosts: () => new Set([host]), fetchImpl: async (_url, init) => {
    headers.push([init.headers.Urgency, init.headers.TTL])
    return new Response(null, { status: 201 })
  } })
  wp.subscribe(pair(), { subscription: raw() }, { host })
  for (const kind of ['approval', 'question', 'done', 'error']) assert.ok(await wp.deliver(kind))
  assert.ok(await wp.notifyStaleHosts(new Set([host])))
  assert.ok(await wp.test())
  assert.deepEqual(headers, [['high', '3600'], ['high', '3600'], ['normal', '43200'], ['normal', '43200'],
    ['normal', '86400'], ['high', '60']])
})

test('native payload uses subscription language, encoded session link and no link or session in the last tunnel notice', async (t) => {
  const { store, pair } = fixture(t)
  const dev = pair()
  const { raw, ua, auth } = receiver()
  const payloads = []
  let active = new Set([host])
  const wp = createWebPush({ store, activeHosts: () => active, fetchImpl: async (_url, init) => {
    payloads.push(JSON.parse(decrypt(init.body, ua, auth)))
    return new Response(null, { status: 201 })
  } })
  wp.subscribe(dev, { subscription: raw(), lang: 'zh-CN' }, { host })
  const session = 'a/b?新'
  assert.ok(await wp.deliver('approval', { title: '编译', session, tool: '测试' }))
  assert.equal(payloads[0].title, 'DSH：等你批准')
  assert.equal(payloads[0].url, '/#dshm-session=' + encodeURIComponent(session))
  assert.equal(payloads[0].session, session)
  active = new Set()
  assert.equal(await wp.deliver('done', { session }), false)
  assert.ok(await wp.notifyStaleHosts(new Set([host])))
  assert.equal(payloads.length, 2)
  assert.equal(payloads[1].kind, 'tunnelChanged')
  assert.equal(payloads[1].url, '')
  assert.equal(payloads[1].session, '')
  assert.match(payloads[1].body, /重新扫码/)
})
