// Exercise the real SDK and Rust reader against identical offline test frames.
// The default transport is in memory. --browser serves the same vectors on loopback.
import {createServer} from 'node:http'
import { strict as assert } from 'node:assert'
import { createHash, hash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { frames } from '../packages/sdk/protocol.mjs'

const bv = fileURLToPath(new URL('../target/debug/bv', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'bv-interop-'))
const objects = join(dir, 'objects')
const manifest = join(dir, 'manifest.json')
const output = join(dir, 'restored')
const sha = data => hash('sha256', data, 'hex')
let seed = 721903
function next() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  return seed >>> 24
}
const originalFetch = globalThis.fetch
try {
  mkdirSync(objects)
  const plan = { format: 1, size: 0, parts: [] }
  const digest = createHash('sha256')
  const samples = []
  for (let i = 0; i < 1000; i++) {
    const n = [1, 256, (1 << 20) - 1, 1 << 20][i] ?? (1 + next() * 7)
    const sample = Buffer.alloc(n)
    for (let j = 0; j < sample.length; j++) sample[j] = i % 2 ? i % 256 : next()
    if (i === 1) for (let j = 0; j < 256; j++) sample[j] = j
    if (i === 4) Buffer.from('\ufeffहिन्दी\r\n\u0000').copy(sample)
    for (const codec of ['identity', 'gzip']) {
      const bytes = codec === 'identity' ? sample : gzipSync(sample)
      const index = plan.parts.length
      const key = index.toString(16).padStart(32, '0')
      writeFileSync(join(objects, key), bytes)
      plan.parts.push({
        index, offset: plan.size, length: sample.length, stored: bytes.length,
        checksum: sha(bytes), sha256: sha(sample), key, codec
      })
      samples.push(sample)
      plan.size += sample.length
      digest.update(sample)
    }
  }
  plan.sha256 = digest.digest('hex')
  const json = JSON.stringify(plan)
  writeFileSync(manifest, json)
  const run = spawnSync(bv, ['native-restore', manifest, '--objects', objects,
    '--manifest-sha256', sha(json), '--out', output, '--json'], { encoding: 'utf8' })
  if (run.error) throw run.error
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout), { bytes: plan.size, integrity: 'whole' })
  const native = readFileSync(output)
  assert.equal(sha(native), plan.sha256)
  const status = { id: 'asset', version: 1, revision: 1, size: plan.size, sha256: plan.sha256 }
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    if (path === '/v1/assets/asset') return Response.json(status)
    if (path === '/v1/assets/asset/manifest') return Response.json(plan)
    const match = /^\/v1\/assets\/asset\/parts\/(\d+)$/.exec(path)
    assert.ok(match)
    return new Response(readFileSync(join(objects, plan.parts[+match[1]].key)))
  }
  let count = 0
  for await (const { bytes } of frames({ baseUrl: 'https://vault.invalid', token: 'fixture' }, { id: 'asset' })) {
    const { offset, length } = plan.parts[count]
    assert.equal(bytes.length, length)
    assert.ok(samples[count].equals(bytes))
    assert.ok(native.subarray(offset, offset + length).equals(bytes))
    count++
  }
  assert.equal(count, 2000)
  console.log(JSON.stringify({ seed: 721903, frames: count, perCodec: 1000, bytes: plan.size, nativeAndNodeSDK: 'pass' }))
  if(process.argv.includes('--browser')){
    const server=createServer(async(req,res)=>{
      try {
        if(req.headers.host!=='127.0.0.1:8790'||req.headers['sec-fetch-site']==='cross-site') throw Error()
        const url=new URL(req.url,'http://127.0.0.1:8790')
        const path=url.pathname
        res.setHeader('cache-control','no-store')
        if(path==='/') return res.writeHead(200,{'content-type':'text/html'}).end('<title>BrineVault compatibility test</title>Seeded synthetic fixtures')
        if(/^\/sdk\/(?:(?:index|parquet|protocol|worker|gzip)\.mjs|gzip\.wasm)$/.test(path)){
          const bytes=readFileSync(new URL('../packages'+path,import.meta.url))
          return res.writeHead(200,{'content-type':path.endsWith('wasm')?'application/wasm':'text/javascript'}).end(bytes)
        }
        if(req.headers.authorization!=='Bearer fixture') throw Error()
        if(path==='/v1/assets/asset/verify'&&req.method==='POST')
          return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({...status,verified:true}))
        const reply=await globalThis.fetch(url)
        res.writeHead(200,Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()))
      }catch{res.writeHead(404).end()}
    })
    server.listen(8790,'127.0.0.1',()=>console.log('Seeded reader fixtures ready'))
    await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve)})
    server.closeAllConnections()
    server.close()
  }
} finally {
  globalThis.fetch = originalFetch
  rmSync(dir, { recursive: true, force: true })
}
