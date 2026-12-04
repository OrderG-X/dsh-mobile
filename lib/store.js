/**
 * 手机端的持久数据：开关状态 + 已配对的设备，外加内存里的一次性配对码。
 *
 *   $DSH_HOME/dsh-mobile/state.json     { enabled, tunnel, lanOnly, port }
 *   $DSH_HOME/dsh-mobile/devices.json   [{ id, name, hash, host, channel, created, lastSeen, lastIp, via }]（0600）
 *
 * 设备凭证 = Cookie `<id>.<secret>`：盘上只存 secret 的 sha256，拿到文件也冒充不了手机。
 * 凭证只在配对时的那条路上有效（channel：局域网 lan / 外网隧道 tunnel）：局域网是明文 HTTP，
 * 在 Wi-Fi 里被人抓到的 Cookie 拿到外网隧道上用不了。没有 channel 的旧凭证（0.2.0）按配对时记下的 host 补：
 * 隧道地址（*.trycloudflare.com）算外网，其他（包括没记 host 的）算局域网。
 * 配对码 128 位随机、10 分钟有效、用一次就作废；同一时间只有一个「当前」配对码，被用掉或过期才换新的。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CODE_TTL_MS = 10 * 60 * 1000
const MAX_DEVICES = 20
const SEEN_SAVE_MS = 60 * 1000

export function dataDir(env = process.env) {
  const home = env.DSH_HOME || path.join(env.HOME || os.homedir(), '.dsh')
  return path.join(home, 'dsh-mobile')
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function writeJson(file, value, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, mode) } catch {}
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')

/** 来路归成两类：外网隧道 / 其余（局域网、本机） */
export const channelOf = (via) => (via === 'tunnel' ? 'tunnel' : 'lan')

/** 是不是外网隧道的地址（快速隧道都是 *.trycloudflare.com）：旧凭证据此认来路，换地址时据此清设备 */
export const isTunnelHost = (host) => String(host || '').toLowerCase().endsWith('.trycloudflare.com')

/** 设备是从哪条路配的：新记录有 channel；旧记录按配对时的 host 补 */
const channelOfDevice = (d) => d.channel || (isTunnelHost(d.host) ? 'tunnel' : 'lan')

function same(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

/** 从 User-Agent 猜个好认的名字：「iPhone · Safari」「Android · Chrome」 */
export function deviceName(ua = '') {
  const s = String(ua)
  const os =
    /iPhone/.test(s) ? 'iPhone'
      : /iPad/.test(s) ? 'iPad'
        : /Android/.test(s) ? (/Mobile/.test(s) ? 'Android' : 'Android 平板')
          : /Macintosh/.test(s) ? 'Mac'
            : /Windows/.test(s) ? 'Windows'
              : /Linux/.test(s) ? 'Linux' : '设备'
  const app =
    /MicroMessenger/.test(s) ? '微信'
      : /EdgA?\//.test(s) ? 'Edge'
        : /CriOS|Chrome\//.test(s) ? 'Chrome'
          : /FxiOS|Firefox\//.test(s) ? 'Firefox'
            : /Safari\//.test(s) ? 'Safari' : ''
  return app ? `${os} · ${app}` : os
}

/**
 * @param opts.dir   数据目录（测试用临时目录）
 * @param opts.now   时钟（测试可换）
 */
export function createStore({ dir = dataDir(), now = Date.now } = {}) {
  const stateFile = path.join(dir, 'state.json')
  const devicesFile = path.join(dir, 'devices.json')
  const savedState = readJson(stateFile, {}) || {}
  let state = {
    enabled: false, tunnel: false, lanOnly: false, port: 0, wakeMode: 'running',
    tunnelDomain: '', tunnelToken: '', customUrl: '', ...savedState,
    tunnelMode: savedState.tunnelMode ?? (savedState.lanOnly ? 'lan' : 'quick'),
  }
  const saved = readJson(devicesFile, [])
  let devices = Array.isArray(saved) ? saved.filter((d) => d && typeof d.id === 'string' && typeof d.hash === 'string') : []
  let code = null // { value, expires }
  let seenDirty = false
  let seenTimer = null

  function saveDevices() { writeJson(devicesFile, devices) }

  function setState(patch) {
    const next = { ...state, ...patch }
    if (patch.tunnelMode === undefined && typeof patch.lanOnly === 'boolean') {
      if (patch.lanOnly) next.tunnelMode = 'lan'
      else if (next.tunnelMode === 'lan') next.tunnelMode = 'quick'
    }
    writeJson(stateFile, next)
    state = next
    return state
  }

  /** 当前配对码；没有、过期了或用掉了就换一个新的 */
  function currentCode() {
    if (!code || code.expires <= now()) code = { value: crypto.randomBytes(16).toString('base64url'), expires: now() + CODE_TTL_MS }
    return { ...code }
  }

  /** 只读查看当前未过期配对码，不触发新签发（供摘要轮询用） */
  function peekCode() {
    return code && code.expires > now() ? { ...code } : null
  }

  /** 作废当前配对码（「换一个」按钮、关掉手机访问时） */
  function resetCode() { code = null }

  /**
   * 用配对码换一台设备。码不对 / 过期 → null。成功后码立刻作废。
   * @returns { device, cookie, evicted }   evicted：设备太多被挤掉的 id（调用方要断开它们的连接）
   */
  function pair(value, { ua = '', ip = '', via = 'lan', host = '' } = {}) {
    if (!code || code.expires <= now() || typeof value !== 'string' || !same(value, code.value)) return null
    code = null
    const id = crypto.randomBytes(6).toString('base64url')
    const secret = crypto.randomBytes(32).toString('base64url')
    const device = { id, name: deviceName(ua), hash: sha(secret), host: String(host).toLowerCase(), channel: channelOf(via), created: now(), lastSeen: now(), lastIp: ip, via }
    // 设备太多就挤掉最久没用的（不挤刚配上的这台）
    const evicted = devices.slice().sort((a, b) => a.lastSeen - b.lastSeen).slice(0, Math.max(0, devices.length + 1 - MAX_DEVICES)).map((d) => d.id)
    devices = devices.filter((d) => !evicted.includes(d.id))
    devices.push(device)
    saveDevices()
    return { device: publicDevice(device), cookie: `${id}.${secret}`, evicted }
  }

  /** Cookie 值 → 设备（不对、或者不是配对时那条路来的给 null）；顺手记一下最近一次出现 */
  function check(cookie, { ip = '', via = 'lan' } = {}) {
    if (typeof cookie !== 'string') return null
    const dot = cookie.indexOf('.')
    if (dot <= 0) return null
    const id = cookie.slice(0, dot)
    const d = devices.find((x) => x.id === id)
    if (!d || !same(sha(cookie.slice(dot + 1)), d.hash)) return null
    if (channelOf(via) !== channelOfDevice(d)) return null
    const t = now()
    if (t - d.lastSeen > 5000 || d.lastIp !== ip || (via && d.via !== via)) {
      d.lastSeen = t
      d.lastIp = ip
      if (via) d.via = via
      markSeen()
    }
    return publicDevice(d)
  }

  // lastSeen 变得很频繁：攒一会儿再写盘
  function markSeen() {
    seenDirty = true
    if (seenTimer) return
    seenTimer = setTimeout(() => {
      seenTimer = null
      if (seenDirty) { try { saveDevices(); seenDirty = false } catch {} }
    }, SEEN_SAVE_MS)
    if (seenTimer.unref) seenTimer.unref()
  }

  function flush() {
    if (seenTimer) { clearTimeout(seenTimer); seenTimer = null }
    if (seenDirty) { try { saveDevices(); seenDirty = false } catch {} }
  }

  // 撤销立即生效。即使磁盘暂时不可写，也先断开设备，并在 flush 时重试。
  function persistRevocation() {
    try { saveDevices() } catch (error) { markSeen(); throw error }
  }

  function remove(id, kick = () => {}) {
    const before = devices.length
    devices = devices.filter((d) => d.id !== id)
    if (devices.length === before) return false
    kick(id)
    persistRevocation()
    return true
  }

  function pruneHosts(pred, kick = () => {}) {
    const removed = devices.filter((d) => isTunnelHost(d.host) && pred(d.host))
    if (!removed.length) return 0
    const ids = new Set(removed.map((d) => d.id))
    devices = devices.filter((d) => !ids.has(d.id))
    for (const id of ids) kick(id)
    persistRevocation()
    return removed.length
  }

  function removeAll(kickAll = () => {}) {
    const n = devices.length
    devices = []
    kickAll()
    persistRevocation()
    return n
  }

  function rename(id, name) {
    const clean = typeof name === 'string' ? name.replace(/[\s\p{Cc}]+/gu, ' ').trim() : ''
    if (!clean) throw new Error('设备名称不能为空')
    const device = devices.find((d) => d.id === id)
    if (!device) throw new Error('找不到这台设备')
    const next = { ...device, name: Array.from(clean).slice(0, 40).join('').trimEnd() }
    const updated = devices.map((d) => d === device ? next : d)
    writeJson(devicesFile, updated)
    devices = updated
    return publicDevice(next)
  }

  function list() {
    return devices.slice().sort((a, b) => b.lastSeen - a.lastSeen).map(publicDevice)
  }

  return {
    get state() { return { ...state } },
    setState,
    currentCode,
    peekCode,
    resetCode,
    pair,
    check,
    remove,
    removeAll,
    rename,
    pruneHosts,
    list,
    flush,
    dir,
  }
}

function publicDevice(d) {
  return { id: d.id, name: d.name, host: d.host || '', channel: channelOfDevice(d), created: d.created, lastSeen: d.lastSeen, lastIp: d.lastIp, via: d.via }
}
