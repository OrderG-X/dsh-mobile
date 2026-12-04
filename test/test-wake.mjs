import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWakeLock } from '../lib/wake.js'
import { createStore } from '../lib/store.js'
import { createMobile } from '../lib/index.js'
import { watchAgents } from '../lib/push.js'

function fakeWake(platform, hasBin = () => true) {
  const kids = []
  const lock = createWakeLock({
    platform, pid: 1234, hasBin,
    spawnImpl(cmd, args, opts) {
      const stdin = Object.assign(new EventEmitter(), { ended: 0, end() { this.ended++ }, unref() {} })
      const c = Object.assign(new EventEmitter(), { cmd, args, opts, stdin, kills: 0, kill() { this.kills++ } })
      kids.push(c)
      return c
    },
  })
  return { lock, kids }
}

test('防休眠子进程按平台启动，幂等释放，旧子进程的退出不影响新锁', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const { lock, kids } = fakeWake(platform)
    assert.equal(lock.supported, true)
    assert.equal(lock.active, false)
    lock.setDesired(true)
    lock.setDesired(true)
    assert.equal(kids.length, 1)
    assert.equal(lock.active, true)
    const [c] = kids
    if (platform === 'darwin') {
      assert.equal(c.cmd, '/usr/bin/caffeinate')
      assert.deepEqual(c.args, ['-i', '-w', '1234'])
    } else if (platform === 'linux') {
      assert.equal(c.cmd, 'systemd-inhibit')
      assert.deepEqual(c.args, ['--what=idle', '--who=dsh-mobile', '--why=DSH mobile remote access', '--mode=block', 'sh', '-c', 'read _'])
      assert.deepEqual(c.opts.stdio, ['pipe', 'ignore', 'ignore'])
    } else {
      assert.equal(c.cmd, 'powershell.exe')
      assert.deepEqual(c.args.slice(0, -1), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command'])
      assert.match(c.args.at(-1), /SetThreadExecutionState\(2147483649\)/)
      assert.match(c.args.at(-1), /Wait-Process -Id 1234/)
    }
    lock.dispose()
    lock.dispose()
    assert.equal(c.kills, 1)
    assert.equal(c.stdin.ended, 1)
    lock.setDesired(true)
    c.emit('exit', 0)
    assert.equal(lock.active, true)
    kids[1].emit('error', new Error('unavailable'))
    assert.equal(lock.active, false)
    assert.equal(lock.supported, false)
  }
  for (const platform of ['linux', 'freebsd']) {
    const { lock, kids } = fakeWake(platform, () => false)
    lock.setDesired(true)
    assert.equal(lock.supported, false)
    assert.equal(lock.active, false)
    assert.equal(kids.length, 0)
  }

  // 容器 / WSL2 等环境子进程快速非 0 退出后应熔断停用，避免反复拉起
  const logs = []
  let now = 1000
  const kids2 = []
  const brokenLock = createWakeLock({
    platform: 'linux', pid: 4321, hasBin: () => true, now: () => now, log: (m) => logs.push(m),
    spawnImpl(cmd, args, opts) {
      const c = Object.assign(new EventEmitter(), { cmd, args, opts, kill() {} })
      kids2.push(c)
      return c
    },
  })
  brokenLock.setDesired(true)
  assert.equal(kids2.length, 1)
  now += 50
  kids2[0].emit('exit', 1)
  assert.equal(brokenLock.active, false)
  assert.equal(brokenLock.supported, false)
  assert.ok(logs.some((m) => m.includes('code 1')))
  brokenLock.setDesired(true)
  assert.equal(kids2.length, 1, '熔断后不再重复拉起')
})

test('running、always、off 遵守总开关和并发主任务计数，停用和退出立即释放', async (t) => {
  const { lock, kids } = fakeWake('darwin')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-wake-'))
  const store = createStore({ dir })
  const mobile = createMobile({ store, upstream: {}, binDir: dir, deps: { createWakeLock: () => lock } })
  t.after(async () => { await mobile.shutdown(); fs.rmSync(dir, { recursive: true, force: true }) })
  await mobile.act({ action: 'tunnelConfig', mode: 'lan' })
  const ctx = new EventEmitter()
  const seedRuns = watchAgents(ctx, mobile.pusher, { info: () => ({}), onRunning: mobile.onRunning })
  const status = (agent, status) => ctx.emit('agent/status', { agent, status })
  const a = {}, b = {}, sub = { session: { header: { origin: 'subagent' } } }
  status(sub, 'running')
  await mobile.act({ action: 'enable', on: true })
  assert.deepEqual(mobile.state().wake, { supported: true, active: false, mode: 'running' })
  seedRuns([Object.assign(a, { status: 'running' }), Object.assign(sub, { status: 'running' })])
  status(a, 'running')
  status(b, 'running')
  assert.equal(kids.length, 1)
  status(a, 'idle')
  assert.equal(lock.active, true)
  ctx.emit('agent/disposed', { agent: b })
  assert.equal(lock.active, false)
  await mobile.act({ action: 'wake', mode: 'always' })
  assert.equal(lock.active, true)
  await mobile.act({ action: 'wake', mode: 'off' })
  status(b, 'running')
  assert.equal(lock.active, false)
  await mobile.act({ action: 'wake', mode: 'running' })
  assert.equal(lock.active, true)
  await mobile.act({ action: 'enable', on: false })
  await mobile.act({ action: 'wake', mode: 'always' })
  assert.equal(lock.active, false)
  assert.equal(createStore({ dir }).state.wakeMode, 'always')
  await mobile.act({ action: 'enable', on: true })
  assert.equal(lock.active, true)
  const closing = mobile.shutdown()
  assert.equal(lock.active, false)
  status(a, 'running')
  await closing
  assert.equal(lock.active, false)
})
