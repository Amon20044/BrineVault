import test from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { BrineVault } from '../packages/sdk/index.mjs'

const digest = bytes => hash('sha256', bytes, 'hex')
const bytes = Buffer.from('PAR1hello worldPAR1')
const asset = {id:'asset', size:bytes.length, sha256:digest(bytes), version:2, revision:3}
const raw = [bytes.subarray(0,4),bytes.subarray(4,-4),bytes.subarray(-4)]
const encoded = [raw[0], gzipSync(raw[1]), raw[2]]
const manifest = {
  format:1, size:bytes.length, sha256:asset.sha256,
  parts: raw.map((b,i) => ({
    index:i, offset:[0,4,15][i], length:b.length, stored:encoded[i].length,
    checksum:digest(encoded[i]), sha256:digest(b), codec:i===1?'gzip':'identity'
  }))
}
function fixture(t, override = () => undefined) {
  const requests = []
  const client = new BrineVault({baseUrl:'https://vault.invalid',token:'test-credential'})
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const {pathname,searchParams} = new URL(url)
    const path=pathname.slice('/v1/assets/asset'.length)
    requests.push(path)
    assert.equal(new Headers(options.headers).get('Authorization'),'Bearer test-credential')
    assert.equal(options.redirect,'error')
    assert.equal(options.cache,'no-store')
    if (path.startsWith('/parts/') || path === '/manifest') {
      assert.equal(searchParams.get('version'),'2')
      assert.equal(searchParams.get('revision'),'3')
    }
    const changed = override(path,options)
    if (changed) return changed
    if (!path) return Response.json(asset)
    if (path === '/manifest') return Response.json(manifest)
    if (path.startsWith('/parts/')) return new Response(encoded[Number(path.at(-1))])
    throw Error('unexpected request')
  })
  return { client, requests }
}

test('SDK B01 reads and verifies mixed frames, propagates backpressure',async t => {
  const {client,requests} = fixture(t)
  const reader = client.stream('asset').getReader()
  assert.deepEqual(Buffer.from((await reader.read()).value),raw[0])
  assert.equal(requests.filter(p=>p.startsWith('/parts/')).length,1)
  await reader.cancel()
  const output=[]
  await client.restore('asset',new WritableStream({write: chunk => output.push(chunk)}))
  assert.deepEqual(Buffer.concat(output),bytes)
})
test('SDK C03 random access skips irrelevant parts and pins the object',async t => {
  const {client,requests} = fixture(t)
  const file = await client.openFile('asset')
  assert.deepEqual(Buffer.from(await file.readAt(file.size-4,4)),raw[2])
  assert.deepEqual(requests.filter(p=>p.startsWith('/parts/')),['/parts/2'])
  assert.deepEqual(Buffer.from(await file.readAt(3,5)),bytes.subarray(3,8))
  await assert.rejects(file.readAt(-1,4),{code:'invalid_range'})
})
test('SDK B03 never closes the sink on a bad part', async t => {
  const {client}=fixture(t,p=>p==='/parts/1'?new Response(new Uint8Array(encoded[1].length)):null)
  let closed = false, aborted = false
  await assert.rejects(client.restore('asset', new WritableStream({
    close(){closed=true}, abort(){aborted=true}
  })),{code:'stored_checksum'})
  assert.equal(closed,false)
  assert.equal(aborted,true)
})
test('SDK B04 rejects a hole before any payload read',async t=>{
  const broken = structuredClone(manifest)
  broken.parts[1].offset++
  const {client,requests}=fixture(t,p=>p==='/manifest'?Response.json(broken):null)
  await assert.rejects(client.stream('asset').getReader().read(),{code:'invalid_manifest'})
  assert.equal(requests.some(p=>p.startsWith('/parts/')),false)
})
test('SDK C04 sign-out cancels an interrupted stream and prevents new calls', async t=>{
  const {client}=fixture(t)
  const reader = client.stream('asset').getReader()
  await reader.read()
  client.logout()
  await assert.rejects(reader.read())
  await assert.rejects(client.status('asset'))
})

test('SDK B04 rejects unimplemented dependencies and transformations',async t=>{
  let changed = null
  const {client,requests} = fixture(t,p=>p==='/manifest'?Response.json(changed):null)
  for (const key of ['base','dictionary','encryption']) {
    for (const nested of [false,true]) {
      changed = structuredClone(manifest)
      const target = nested ? changed.parts[0] : changed
      target[key] = 'untrusted'
      await assert.rejects(client.stream('asset').getReader().read(), {code:'invalid_manifest'})
    }
  }
  assert.equal(requests.filter(p=>p.startsWith('/parts/')).length,0)
})

test('SDK C03 resume requires matching revision and returns verified suffix only',async t=>{
  const {client} = fixture(t)
  await assert.rejects(client.stream('asset',{startPart:1}).getReader().read(),{code:'invalid_resume'})
  await assert.rejects(client.stream('asset',{startPart:1,expected:{...asset,revision:1}}).getReader().read(),{code:'stale_version'})
  const stream=client.stream('asset',{startPart:1,expected:asset})
  const chunks=[]
  for await(const chunk of stream) chunks.push(chunk)
  assert.deepEqual(Buffer.concat(chunks),bytes.subarray(4))
})

test('SDK B03 recomputes the entire file digest before committing a write',async t=>{
  const sha256=digest('different')
  const {client}=fixture(t,p=>!p?Response.json({...asset,sha256}):p==='/manifest'?Response.json({...manifest,sha256}):null)
  let closed=false
  await assert.rejects(client.restore('asset',new WritableStream({close(){closed=true}})),{code:'whole_checksum'})
  assert.equal(closed,false)
})

test('SDK B04 stops a gzip frame beyond its advertised size',async t=>{
  const expanded = gzipSync(Buffer.alloc(1024*1024))
  const changed = structuredClone(manifest)
  changed.parts[1].stored=expanded.length
  changed.parts[1].checksum=digest(expanded)
  const {client}=fixture(t,p=>p==='/manifest'?Response.json(changed):p==='/parts/1'?new Response(expanded):null)
  const reader = client.stream('asset').getReader()
  await reader.read()
  await assert.rejects(reader.read(),{code:'output_limit'})
})

test('SDK P02 refuses insecure and credential-bearing origins, invalid IDs and stale authority',async t=>{
  for (const baseUrl of ['http://vault.invalid','https://user@vault.invalid','https://vault.invalid/?secret=test']) {
    assert.throws(()=>new BrineVault({baseUrl,token:'test'}),{code:'invalid_origin'})
  }
  const {client}=fixture(t,p=>p==='/parts/1'?Response.json({error:'stale_version'},{status:409}):null)
  await assert.rejects(client.status('../secret'),{code:'invalid_id'})
  const reader = client.stream('asset').getReader()
  await reader.read()
  await assert.rejects(reader.read(),{code:'stale_version',status:409})
})

test('SDK mutations carry scoped credentials, exact upload metadata and a replay key',async t=>{
  const calls=[]
  const client = new BrineVault({baseUrl:'https://vault.invalid',token:'test-credential'})
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const method=opts.method||'GET'
    const u = new URL(url)
    calls.push(method+' '+u.pathname+u.search)
    assert.equal(opts.headers.get('authorization'),'Bearer test-credential')
    if (method==='POST' && u.pathname==='/v1/assets') {
      assert.equal(opts.headers.get('x-bv-name'),encodeURIComponent('हिंदी.txt'))
      assert.equal(opts.headers.get('idempotency-key'),'same-key')
      assert.deepEqual(JSON.parse(opts.headers.get('x-bv-policy')),{database:'fulltext'})
      assert.equal(opts.body,bytes)
    }
    return Response.json({})
  })
  await client.put(bytes,{name:'हिंदी.txt',requestId:'same-key',policy:{database:'fulltext'}})
  await client.list({limit:10,after:'position'})
  await client.reference('asset',{name:'alias'})
  await client.search('one & two',{kind:'metadata'})
  await client.updatePolicy('asset',{ai_search:'off'})
  await client.verify('asset')
  await client.reindex('asset')
  await client.delete('asset')
  assert.deepEqual(calls,[
    'POST /v1/assets','GET /v1/assets?limit=10&after=position','POST /v1/assets/asset/reference',
    'GET /v1/search?q=one+%26+two&kind=metadata','PATCH /v1/assets/asset/policy',
    'POST /v1/assets/asset/verify','POST /v1/assets/asset/reindex','DELETE /v1/assets/asset'
  ])
})

test('SDK P04 edits and deletion can pin the version and policy revision displayed to the user', async t => {
  const client = new BrineVault({baseUrl:'https://vault.invalid',token:'test-credential'})
  const calls = []
  t.mock.method(globalThis,'fetch',async url=>{
    const u = new URL(url)
    calls.push(u.search)
    return Response.json({error:'stale_version'},{status:409})
  })
  for (const op of [
    () => client.updatePolicy('asset',{database:'off'},{expected:asset}),
    () => client.delete('asset',{expected:asset}),
    () => client.verify('asset',{expected:asset}),
    () => client.reindex('asset',{expected:asset})
  ]) await assert.rejects(op(),{code:'stale_version'})
  assert.deepEqual(calls,Array(4).fill('?version=2&revision=3'))
})
