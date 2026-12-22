// End-to-end recovery drill. Only disposable synthetic samples enter the vault.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Vault } from '../src/vault.mjs'

const bv = fileURLToPath(new URL('../target/debug/bv', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'bv-recovery-'))
const source = join(root, 'source')
const ctx = { workspace: 'coral', principal: 'offline-test' }
const frame = 1 << 20
const mixed = Buffer.concat([Buffer.alloc(frame, 97), Buffer.alloc(frame, 97), Buffer.from('x')])
const samples = [
  Buffer.alloc(0), Buffer.from([0]), Buffer.from('\ufeffCoral\r\nहिन्दी\0'),
  Buffer.alloc(frame - 1, 121), Buffer.alloc(frame, 98), Buffer.alloc(frame + 1, 99), mixed
]
try {
  const vault = new Vault(source, { model: null })
  const exports = []
  try {
    vault.grant(ctx)
    for (const [i, sample] of samples.entries()) {
      const ref = await vault.put(ctx, [sample], { name: 'sample-' + i })
      const dir = join(root, 'export-' + i)
      const { manifestSha256, sha256 } = vault.export(ctx, ref.id, dir)
      assert.equal(sha256, hash('sha256', sample, 'hex'))
      exports.push({ dir, manifestSha256 })
    }
  } finally {
    vault.close()
  }
  rmSync(source, { recursive: true })
  for (const [i, { dir, manifestSha256 }] of exports.entries()) {
    const output = join(root, 'restored-' + i)
    const manifest = join(dir, 'manifest.json')
    const objects = join(dir, 'objects')
    const run = (out, ...extra) => spawnSync(bv,
      ['native-restore', manifest, '--objects', objects, '--manifest-sha256', manifestSha256, '--out', out, '--json', ...extra],
      { encoding: 'utf8' })
    const result = run(output)
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { bytes: samples[i].length, integrity: 'whole' })
    assert.ok(readFileSync(output).equals(samples[i]))
    if (samples[i] !== mixed) continue
    const { parts } = JSON.parse(readFileSync(manifest))
    assert.deepEqual(parts.map(x => x.codec), ['gzip', 'gzip', 'identity'])
    assert.equal(parts[0].key, parts[1].key)
    writeFileSync(join(objects, parts[2].key), 'y')
    assert.equal(run(output + '.bad').status, 1)
    const range = run(output + '.range', '--range', (frame - 1) + ':' + (frame + 1))
    assert.equal(range.status, 0, range.stderr)
    assert.equal(readFileSync(output + '.range', 'utf8'), 'aa')
  }
  console.log(JSON.stringify({ offlineExportsRestored: samples.length, alteredPartRejected: true, unaffectedRangeReadable: true }))
} finally {
  rmSync(root, { recursive: true, force: true })
}
