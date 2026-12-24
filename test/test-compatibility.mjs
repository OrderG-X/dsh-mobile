import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// DSH checks engines.dsh before peers; Mobile does not import any versioned DSH package.
// The actual host validator is exercised separately against the packaged manifest.
test('declaration keeps earlier hosts and admits the 0.4 series without imposing a peer dependency', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.engines?.dsh, '<0.5.0-0')
  assert.ok(!Object.keys(manifest.peerDependencies || {}).some(name => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')))
})
