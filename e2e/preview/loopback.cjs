// Test process only. DSH and the phone gateway may listen/connect on loopback only.
// A single artificial interface lets the UI build its normal pairing link without enumerating a real NIC.
const net = require('node:net'), os = require('node:os'), cp = require('node:child_process'), fs = require('node:fs')
const local = new Set(['localhost','127.0.0.1','::1','::ffff:127.0.0.1'])
os.networkInterfaces = () => ({ fixture: [{ family: 'IPv4', address: '127.0.0.1', internal: false }] })
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...args) {
  if (args[0] && typeof args[0] === 'object' && (args[0].port != null || args[0].host)) args[0] = { ...args[0], host: '127.0.0.1' }
  else if (typeof args[0] === 'number') { if (typeof args[1] === 'string') args[1] = '127.0.0.1'; else args.splice(1, 0, '127.0.0.1') }
  return listen.apply(this, args)
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : net._normalizeArgs(args)[0]
  if (options?.host && !local.has(options.host)) throw Error('Preview test: external connections disabled')
  return connect.apply(this, args)
}
for (const method of ['exec','execSync','execFile','execFileSync','spawn','spawnSync']) {
  const original = cp[method]
  cp[method] = function (...args) {
    if ([args[0], ...(Array.isArray(args[1]) ? args[1] : [])].join(' ').includes('DSHM_QA_NO_EXEC') || /cloudflared/i.test(String(args[0]))) {
      fs.appendFileSync(process.env.DSH_MOBILE_QA_BLOCK_LOG, 'blocked fixture process\n')
      throw Error('Preview test: fixture must remain pending and no tunnel may start')
    }
    return original.apply(this, args)
  }
}
require('node:module').syncBuiltinESMExports()
