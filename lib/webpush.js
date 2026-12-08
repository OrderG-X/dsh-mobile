import { createECDH, ECDH, createCipheriv, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto'
import fs from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { message } from './push.js'
import { subscriptionId } from './store.js'

const curve = 'prime256v1'
const subject = 'https://github.com/OrderG-X/dsh-mobile'
const tokens = new WeakMap()
const timeOf = (now) => typeof now === 'function' ? now() : now
const maxRetryMs = 24 * 3600 * 1000
const deliveryOptions = {
  approval: { urgency: 'high', ttl: 3600 },
  question: { urgency: 'high', ttl: 3600 },
  done: { urgency: 'normal', ttl: 43200 },
  error: { urgency: 'normal', ttl: 43200 },
  tunnelChanged: { urgency: 'normal', ttl: 86400 },
  test: { urgency: 'high', ttl: 60 },
}

function decode(value, length) {
  if (typeof value !== 'string' || value.length !== Math.ceil(length * 4 / 3)) throw new Error('invalid key')
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length !== length || bytes.toString('base64url') !== value) throw new Error('invalid key')
  return bytes
}

function publicPoint(value) {
  const point = decode(value, 65)
  if (point[0] !== 4) throw new Error('invalid key')
  try { ECDH.convertKey(point, curve) } catch { throw new Error('invalid key') }
  return point
}

export function loadVapid(dir) {
  const file = path.join(dir, 'vapid.json')
  let raw, vapid, rotated = false
  try { raw = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e }
  if (raw !== undefined) {
    try {
      vapid = JSON.parse(raw)
      const ec = createECDH(curve)
      ec.setPrivateKey(decode(vapid.privateKey, 32))
      if (vapid.v !== 1 || !Number.isFinite(vapid.created) || !ec.getPublicKey().equals(publicPoint(vapid.publicKey))) throw new Error('invalid VAPID key')
    } catch { rotated = true }
    if (!rotated) {
      if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o777) !== 0o600) fs.chmodSync(file, 0o600)
      return { vapid, rotated }
    }
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: curve })
  const { x, y, d } = privateKey.export({ format: 'jwk' })
  const publicKey = Buffer.concat([Buffer.from([4]), decode(x, 32), decode(y, 32)]).toString('base64url')
  vapid = { v: 1, publicKey, privateKey: d, created: Date.now() }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomBytes(12).toString('hex') + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(vapid) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally { fs.rmSync(tmp, { force: true }) }
  return { vapid, rotated }
}

export function vapidAuth(endpoint, vapid, { now = Date.now } = {}) {
  const aud = new URL(endpoint).origin
  const at = timeOf(now)
  let cache = tokens.get(vapid)
  if (!cache) { cache = new Map(); tokens.set(vapid, cache) }
  const hit = cache.get(aud)
  if (hit && at >= hit.at && at - hit.at < 3600000) return hit.value
  for (const [origin, token] of cache) if (at - token.at >= 3600000) cache.delete(origin)
  const pub = publicPoint(vapid.publicKey)
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey,
    x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } })
  const part = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const input = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud, exp: Math.floor(at / 1000) + 12 * 3600, sub: subject })
  const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
  const value = `vapid t=${input}.${signature.toString('base64url')}, k=${vapid.publicKey}`
  cache.set(aud, { value, at })
  return value
}

export function encrypt(payload, { p256dh, auth }, { salt = randomBytes(16), ecdh } = {}) {
  const plain = Buffer.from(payload)
  if (plain.length > 3072) throw new Error('payload too large')
  if (!(salt instanceof Uint8Array) || salt.length !== 16) throw new Error('invalid salt')
  if (!ecdh) { ecdh = createECDH(curve); ecdh.generateKeys() }
  const receiver = publicPoint(p256dh)
  const sender = ecdh.getPublicKey()
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender])
  const ikm = hkdfSync('sha256', ecdh.computeSecret(receiver), decode(auth, 16), info, 32)
  const cek = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const record = Buffer.alloc(5)
  record.writeUInt32BE(4096)
  record[4] = sender.length
  return Buffer.concat([salt, record, sender, cipher.update(plain), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
}

export function parseSubscription(raw, { allowHost } = {}) {
  const endpoint = raw?.endpoint
  if (typeof endpoint !== 'string' || endpoint.length > 1024 || !/^https:\/\//i.test(endpoint) || /[\s\\#]/.test(endpoint)) throw new Error('invalid subscription')
  let url
  try { url = new URL(endpoint) } catch { throw new Error('invalid subscription') }
  const host = url.hostname
  const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 1024 ||
      host.length > 253 || isIP(host) || !host.split('.').every((label) => dnsLabel.test(label))) throw new Error('invalid subscription')
  let browser
  if (host === 'fcm.googleapis.com') browser = 'fcm'
  else if (host.endsWith('.push.apple.com')) browser = 'apple'
  else if (host.endsWith('.push.services.mozilla.com')) browser = 'mozilla'
  else if (host.endsWith('.notify.windows.com')) browser = 'wns'
  else if (allowHost?.(host)) browser = 'fcm'
  else throw new Error('invalid subscription')
  const { p256dh, auth } = raw.keys || {}
  try { publicPoint(p256dh); decode(auth, 16) } catch { throw new Error('invalid subscription') }
  return { endpoint: url.href, p256dh, auth, browser }
}

function retryTime(raw, now) {
  if (!raw) return 0
  const delay = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - now
  return delay > 0 ? now + Math.min(delay, maxRetryMs) : 0
}

export async function sendWebPush(sub, payloadObj, { vapid, fetchImpl = globalThis.fetch, now = Date.now,
  ttl = 300, urgency = 'normal', topic, allowHost, log = () => {} }) {
  const parsed = parseSubscription({ endpoint: sub.endpoint, keys: sub.keys ?? sub }, { allowHost })
  if (!Number.isSafeInteger(ttl) || ttl < 0 || !['very-low', 'low', 'normal', 'high'].includes(urgency)) throw new Error('invalid delivery options')
  if (topic !== undefined && (typeof topic !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(topic))) throw new Error('invalid topic')
  const body = encrypt(JSON.stringify(payloadObj), parsed)
  const headers = {
    'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: String(ttl), Urgency: urgency,
    Authorization: vapidAuth(parsed.endpoint, vapid, { now }), ...(topic === undefined ? {} : { Topic: topic }),
  }
  try {
    const response = await fetchImpl(parsed.endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) })
    // Only status and Retry-After are used. Cancel without buffering or logging any provider response bytes.
    await response.body?.cancel().catch(() => {})
    const status = response.status
    if (status === 413) log('Web Push HTTP 413')
    const retryAt = status === 429 || status >= 500 ? retryTime(response.headers?.get('retry-after'), timeOf(now)) : 0
    return { ok: status >= 200 && status < 300, status, gone: status === 404 || status === 410,
      stale: [400, 401, 403].includes(status), retryAt }
  } catch { return { ok: false, status: 0, error: 'network' } }
}

export function createWebPush({ store, dir = store.dir, log = () => {}, fetchImpl, now = Date.now, activeHosts = () => new Set(), allowHost }) {
  let vapid, keyUnavailable = false, last = null
  const queue = []
  const busy = new Set()

  function keys() {
    if (vapid) return vapid
    try {
      const lostKey = store.listSubs().length > 0 && !fs.existsSync(path.join(dir, 'vapid.json'))
      const loaded = loadVapid(dir)
      if (loaded.rotated || lostKey) store.markAllSubsStale()
      vapid = loaded.vapid
      keyUnavailable = false
    } catch {
      if (!keyUnavailable) log('Web Push signing key unavailable')
      keyUnavailable = true
    }
    return vapid
  }

  function subscribe(dev, body, { host }) {
    const parsed = parseSubscription(body.subscription, { allowHost })
    let previousId
    if (body?.renew === true) {
      const own = store.subsForDevice(dev.id)
      const nextId = subscriptionId(parsed.endpoint)
      if (typeof body.previousEndpoint === 'string' && body.previousEndpoint) {
        previousId = subscriptionId(body.previousEndpoint)
        if (!own.some((s) => s.id === previousId)) throw Object.assign(new Error('revoked'), { status: 410 })
      } else if (!own.some((s) => s.id === nextId)) {
        throw Object.assign(new Error('revoked'), { status: 410 })
      }
    }
    if (!keys()) throw Object.assign(new Error('unavailable'), { status: 503 })
    const sub = store.upsertSub({ ...parsed, deviceId: dev.id, host, lang: /^zh(?:-|$)/i.test(body.lang || '') ? 'zh' : 'en' }, previousId)
    return { ok: true, id: sub.id }
  }

  function unsubscribe(dev, body = {}) {
    if (!Object.hasOwn(body, 'endpoint')) return { ok: true, removed: store.removeSubsByDevice(dev.id) }
    let endpoint
    try { endpoint = new URL(body.endpoint).href } catch { return { ok: true, removed: 0 } }
    const sub = store.subsForDevice(dev.id).find((s) => s.endpoint === endpoint)
    return { ok: true, removed: sub && store.removeSub(sub.id) ? 1 : 0 }
  }

  // All dispatches share six slots. Serialize deliveries to a subscription so backoff and revocation
  // from one request take effect before another starts.
  function pump() {
    while (busy.size < 6) {
      const index = queue.findIndex((job) => !busy.has(job.id))
      if (index < 0) return
      const [job] = queue.splice(index, 1)
      busy.add(job.id)
      job.run().then(job.resolve, job.reject).finally(() => { busy.delete(job.id); pump() })
    }
  }

  function canSend(sub, hosts) {
    return hosts.has(sub.host) && !(sub.retryAt > now()) && !(sub.stale && (sub.fails || 0) >= 3)
  }

  async function batch(kind, info, { deviceId, oldHosts, msg } = {}) {
    const hosts = () => oldHosts ?? activeHosts()
    const eligible = (s) => (!deviceId || s.deviceId === deviceId) && canSend(s, hosts())
    const selected = store.listSubs().filter(eligible)
    if (!selected.length) return false
    const signingKey = keys()
    if (!signingKey) return false
    async function run(selectedSub) {
      const sub = store.listSubs().find((s) => s.id === selectedSub.id)
      if (!sub || sub.deviceId !== selectedSub.deviceId || sub.host !== selectedSub.host || !eligible(sub)) return false
      const session = kind === 'tunnelChanged' || typeof info.session !== 'string' ? '' : info.session.slice(0, 160).toWellFormed()
      const payload = { ...(msg || message(kind, info, sub.lang === 'zh')), kind, session,
        url: kind === 'tunnelChanged' ? '' : session ? '/#dshm-session=' + encodeURIComponent(session) : '/' }
      let result
      try { result = await sendWebPush(sub, payload, { vapid: signingKey, fetchImpl, now, allowHost, log, ...deliveryOptions[kind] }) }
      catch { result = { ok: false, status: 0, error: 'invalid' } }
      // A user could have removed, refreshed or rebound the endpoint while fetch was pending.
      if (!store.listSubs().includes(sub)) return result.ok
      try {
        if (result.gone) store.removeSub(sub.id)
        else if (result.ok) store.updateSub(sub.id, { lastOk: now(), lastError: '', fails: 0, retryAt: 0, stale: false })
        else store.updateSub(sub.id, { lastError: result.status ? 'HTTP ' + result.status : result.error,
          fails: (sub.fails || 0) + 1, retryAt: result.retryAt || 0, stale: !!(sub.stale || result.stale) })
      } catch { log('Web Push subscription update could not be saved') }
      return result.ok
    }
    const results = await Promise.allSettled(selected.map((sub) => new Promise((resolve, reject) => {
      queue.push({ id: sub.id, run: () => run(sub), resolve, reject })
      pump()
    })))
    const sent = results.filter((r) => r.status === 'fulfilled' && r.value).length
    last = { at: now(), kind, ok: sent > 0, sent, total: selected.length }
    if (!sent) { last.error = 'Web Push delivery failed'; log(last.error) }
    return last.ok
  }

  function state(summary, devices = store.list()) {
    const mode = store.state.tunnelMode
    const hosts = activeHosts()
    let reason = mode === 'lan' ? 'lan' : hosts.size ? '' : 'tunnel-off'
    if ((!reason || store.listSubs().length) && !keys()) reason = 'unavailable'
    const all = store.listSubs()
    const active = all.filter((s) => !s.stale && hosts.has(s.host))
    const names = new Map(devices.map((d) => [d.id, d.name]))
    const subs = summary ? [] : all.map(({ id, deviceId, browser, lang, created, lastOk, lastError, stale }) =>
      ({ id, deviceId, deviceName: names.get(deviceId) || '', browser, lang, created, lastOk, lastError, stale }))
    return { available: !reason, reason, mode, count: all.length, activeCount: active.length,
      deviceCount: new Set(active.map((s) => s.deviceId)).size, subs, last }
  }

  return {
    get publicKey() { return keys()?.publicKey || '' },
    subscribe, unsubscribe,
    test: ({ deviceId } = {}) => batch('test', {}, { deviceId }),
    deliver: (kind, info = {}) => batch(kind, info),
    notifyStaleHosts: (hosts, msg) => batch('tunnelChanged', {}, { oldHosts: hosts, msg }),
    hasTargets() {
      const hosts = activeHosts()
      return store.listSubs().some((s) => canSend(s, hosts))
    },
    state,
    get last() { return last },
  }
}
