import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function onPath(name) {
  return (process.env.PATH || '').split(path.delimiter).some((dir) => {
    if (!dir) return false
    const file = path.join(dir, name)
    try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
  })
}

export function createWakeLock({
  log = () => {}, platform = process.platform, pid = process.pid, spawnImpl = spawn, hasBin = onPath, now = Date.now,
} = {}) {
  let command
  let args
  let pipeStdin = false
  if (platform === 'darwin') {
    command = '/usr/bin/caffeinate'
    args = ['-i', '-w', String(pid)]
  } else if (platform === 'linux' && hasBin('systemd-inhibit')) {
    command = 'systemd-inhibit'
    // 阻塞在 stdin 读取上：DSH 正常释放或被 SIGKILL 时管道自动 EOF，systemd-inhibit 随之退出，不会留下孤儿锁
    args = ['--what=idle', '--who=dsh-mobile', '--why=DSH mobile remote access', '--mode=block', 'sh', '-c', 'read _']
    pipeStdin = true
  } else if (platform === 'win32') {
    command = 'powershell.exe'
    const script = [
      "Add-Type -Namespace DshMobile -Name Wake -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
      // Unsigned decimal avoids Windows PowerShell interpreting 0x80000001 as a negative Int32.
      'if ([DshMobile.Wake]::SetThreadExecutionState(2147483649) -eq 0) { exit 1 }',
      `Wait-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue`,
    ].join('; ')
    args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script]
  }

  let child = null
  let broken = false
  const stopping = new WeakSet()

  function dispose() {
    const current = child
    child = null
    if (current) {
      stopping.add(current)
      try { current.stdin?.end() } catch {}
      try { current.kill() } catch (e) { log(`释放防休眠失败：${e.message}`) }
    }
  }

  function setDesired(on) {
    if (!on) return dispose()
    if (child || !command || broken) return
    try {
      const startedAt = now()
      const current = spawnImpl(command, args, { stdio: pipeStdin ? ['pipe', 'ignore', 'ignore'] : 'ignore', windowsHide: true })
      child = current
      const ended = (code) => {
        if (child === current) child = null
        if (!stopping.has(current) && typeof code === 'number' && code !== 0 && now() - startedAt < 5000) {
          broken = true
          log(`防休眠子进程异常退出（code ${code}），已自动停用`)
        }
      }
      current.once('exit', ended)
      current.once('error', (e) => {
        if (child === current) child = null
        if (!stopping.has(current)) broken = true
        log(`防休眠不可用：${e.message}`)
      })
      current.stdin?.on?.('error', () => {})
      current.stdin?.unref?.()
      current.unref?.()
    } catch (e) { broken = true; log(`防休眠不可用：${e.message}`) }
  }

  return { get supported() { return !!command && !broken }, get active() { return !!child }, setDesired, dispose }
}
