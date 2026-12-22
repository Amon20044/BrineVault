import test from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { r2Store, s3Store, replica, uploadDirectory, recoverDirectory } from '../tools/replica.mjs'

const golden = new URL('../crates/native/tests/golden/', import.meta.url)
const manifest = readFileSync(new URL('manifest.json', golden))
const root = hash('sha256',manifest,'hex')
const scope = 'a'.repeat(32)
const snapshot = 'b'.repeat(32)
const settings = { scope, snapshot, attempts: 3, timeoutMs: 50, pageSize: 1 }
const fault = status => Object.assign(new Error('provider detail must not leak'), { $metadata: { httpStatusCode: status } })

function binding() {
  const data = new Map()
  const api = {
    async put(key, bytes, options) {
      assert.equal(options.onlyIf.get('If-None-Match'), '*')
      if (data.has(key)) return null
      data.set(key, Uint8Array.from(bytes))
      return { key }
    },
    async get(key) {
      const bytes = data.get(key)
      return bytes && { size: bytes.length, body: new Blob([bytes]).stream() }
    },
    async list({ prefix, cursor, limit }) {
      const keys = [...data.keys()].filter(x=>x.startsWith(prefix)).sort()
      const start = Number(cursor || 0)
      const objects = keys.slice(start, start + limit).map(key=>({key}))
      return { objects, truncated: start + limit < keys.length, cursor: String(start + limit) }
    }
  }
  return { api, data }
}
function aws(api) {
  class PutObjectCommand { constructor(input) { this.input=input } }
  class GetObjectCommand extends PutObjectCommand {}
  class ListObjectsV2Command extends PutObjectCommand {}
  const commands = { PutObjectCommand, GetObjectCommand, ListObjectsV2Command }
  const client = { async send(command,{abortSignal}) {
    assert.ok(abortSignal instanceof AbortSignal)
    const p = command.input
    assert.equal(p.Bucket, 'private-test')
    if (command instanceof GetObjectCommand) {
      const item = await api.get(p.Key)
      if (!item) throw fault(404)
      return { ContentLength: item.size, Body: item.body }
    }
    if (command instanceof ListObjectsV2Command) {
      const page = await api.list({prefix:p.Prefix, cursor:p.ContinuationToken, limit:p.MaxKeys})
      return { Contents:page.objects.map(({key})=>({Key:key})), IsTruncated:page.truncated, NextContinuationToken:page.cursor }
    }
    const result = await api.put(p.Key,p.Body,{onlyIf:new Headers({'If-None-Match':p.IfNoneMatch})})
    if (!result) throw fault(412)
    return result
  }}
  return { client, bucket:'private-test', commands }
}
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(),'bv-replica-'))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  return join(root,'result')
}
for (const profile of ['binding','aws','minio','r2']) {
  test('C01 and R03 provider contract double ' + profile, async t=>{
    const {api,data}=binding()
    const store = profile==='binding'?r2Store(api):s3Store({...aws(api),profile})
    const copy=replica({...settings,store})
    await uploadDirectory(copy,golden,root)
    await uploadDirectory(copy,golden,root)
    assert.equal(data.size,3)
    assert.match([...data.keys()].at(-1),/\/manifest\.json$/)
    const keys=await Array.fromAsync(copy.keys())
    assert.equal(keys.length,3)
    assert.ok(keys.every(k=>k.startsWith('bv/v1/'+scope+'/'+snapshot+'/')))
    const dest=scratch(t)
    await recoverDirectory(copy,dest,root)
    assert.deepEqual(readFileSync(join(dest,'manifest.json')),manifest)
    for (const p of JSON.parse(manifest).parts) assert.equal(hash('sha256',readFileSync(join(dest,'objects',p.key)),'hex'),p.checksum)
    await assert.rejects(recoverDirectory(copy,dest,root))
    assert.deepEqual(readFileSync(join(dest,'manifest.json')),manifest)
  })
}
test('R02 lost acknowledgement and throttling reconcile deterministically', async()=>{
  const {api,data}=binding()
  const put=api.put
  let calls=0
  api.put=async(...args)=>{
    calls++
    if(calls===1) { await put(...args); throw fault(503) }
    if(calls===2) throw fault(429)
    return put(...args)
  }
  await uploadDirectory(replica({...settings,store:r2Store(api)}),golden,root)
  assert.equal(data.size,3)
  assert.equal(calls,4)
})
test('R02 explicit missing and damaged objects leave no completed output', async t=>{
  const {api,data}=binding()
  const copy=replica({...settings,store:r2Store(api)})
  await uploadDirectory(copy,golden,root)
  const first=[...data.keys()][0]
  const dest=scratch(t)
  data.get(first)[0]^=1
  await assert.rejects(recoverDirectory(copy,dest,root),{code:'integrity'})
  assert.ok(!existsSync(dest))
  await assert.rejects(uploadDirectory(copy,golden,root),{code:'integrity'})
  data.delete(first)
  await assert.rejects(recoverDirectory(copy,dest,root),{code:'missing_object'})
  assert.ok(!existsSync(dest))
})
test('P02 unsafe prefixes, untrusted roots, injected listings and looping cursors fail closed',async()=>{
  const {api,data}=binding()
  const store=r2Store(api)
  for(const id of ['../escape','/','x','a'.repeat(31)+'/',null]) assert.throws(()=>replica({...settings,scope:id,store}))
  const copy=replica({...settings,store})
  await assert.rejects(uploadDirectory(copy,golden,'0'.repeat(64)),{code:'integrity'})
  assert.equal(data.size,0)
  api.list=async()=>({objects:[{key:'different/prefix'}],truncated:false})
  await assert.rejects(Array.fromAsync(copy.keys()),{code:'invalid_listing'})
  api.list=async()=>({objects:[],truncated:true,cursor:'same'})
  await assert.rejects(Array.fromAsync(copy.keys()),{code:'invalid_listing'})
})
test('R02 deadlines bound calls and provider messages stay private',async()=>{
  const {api}=binding()
  let calls=0
  api.get=()=>{calls++; return new Promise(()=>{})}
  const copy=replica({...settings,timeoutMs:10,store:r2Store(api)})
  await assert.rejects(copy.recover({manifestSha256:root,sink:{abort(){}}}),{code:'provider_unavailable'})
  assert.equal(calls,3)
  api.get=async()=>{throw fault(403)}
  await assert.rejects(copy.recover({manifestSha256:root,sink:{abort(){}}}),{code:'provider_denied',message:'provider_denied'})
})
test('B04 unsupported transforms, digest changes and key reuse do not commit',async()=>{
  const {api,data}=binding()
  const copy=replica({...settings,store:r2Store(api)})
  const source=JSON.parse(manifest)
  const frames=source.parts.map(p=>readFileSync(new URL('objects/'+p.key,golden)))
  async function write(m) {
    const bytes=Buffer.from(JSON.stringify(m))
    let index=0
    return copy.upload({manifest:bytes,manifestSha256:hash('sha256',bytes,'hex'),readObject:()=>frames[index++]})
  }
  await assert.rejects(write({...source,encryption:'other'}),{code:'invalid_manifest'})
  await assert.rejects(write({...source,sha256:'0'.repeat(64)}),{code:'integrity'})
  source.parts[1].key=source.parts[0].key
  await assert.rejects(write(source),{code:'integrity'})
  assert.ok(![...data.keys()].some(k=>k.endsWith('manifest.json')))
})
test('R02 timeout after an accepted conditional PUT verifies without overwriting',async()=>{
  const {api,data}=binding()
  let writes=0
  const put=api.put
  api.put=async(...args)=>{
    await put(...args)
    if(++writes===1) return new Promise(()=>{})
  }
  await uploadDirectory(replica({...settings,timeoutMs:25,store:r2Store(api)}),golden,root)
  assert.equal(writes,3)
  assert.equal(data.size,3)
})
test('R03 recovery aborts the sink once on disk failure and never calls commit',async()=>{
  const {api}=binding()
  const copy=replica({...settings,store:r2Store(api)})
  await uploadDirectory(copy,golden,root)
  const events=[]
  await assert.rejects(copy.recover({manifestSha256:root,sink:{
    async stage(){events.push('stage'); throw Object.assign(new Error('disk full'),{code:'ENOSPC'})},
    async commit(){events.push('commit')},
    async abort(){events.push('abort')}
  }}),{code:'ENOSPC'})
  assert.deepEqual(events,['stage','abort'])
})
test('C01 an empty export commits a single object and cannot replace a different snapshot', async t=>{
  const {api,data}=binding()
  const copy=replica({...settings,store:r2Store(api)})
  const empty=Buffer.from(JSON.stringify({format:1,size:0,sha256:hash('sha256','','hex'),parts:[]}))
  const digest=hash('sha256',empty,'hex')
  assert.deepEqual(await copy.upload({manifest:empty,manifestSha256:digest}),{size:0,objects:0})
  await assert.rejects(uploadDirectory(copy,golden,root),{code:'snapshot_conflict'})
  assert.equal(data.size,1)
  const dest=scratch(t)
  await recoverDirectory(copy,dest,digest)
  assert.deepEqual(readFileSync(join(dest,'manifest.json')),empty)
})
test('B04 a lying ContentLength cannot expand a streamed object',async t=>{
  const {api}=binding()
  api.get=async()=>({size:1,body:new Blob([manifest]).stream()})
  const dest=scratch(t)
  await assert.rejects(recoverDirectory(replica({...settings,store:r2Store(api)}),dest,root),{code:'integrity'})
  assert.equal(existsSync(dest),false)
})

test('C01 S3 and R2 streams pin authorization, seek across frames and reject tampering',async t=>{
  for(const profile of ['aws','binding']) {
    const {api,data}=binding()
    const store=profile==='aws'?s3Store({...aws(api),profile}):r2Store(api)
    const copy=replica({...settings,store})
    await uploadDirectory(copy,golden,root)
    const {sha256,size,parts}=JSON.parse(manifest)
    const asset={id:'asset',workspace:'workspace',sha256,size,version:1,revision:1}
    let live=asset
    const reader=await copy.open({manifestSha256:root,authorize:async()=>live})
    assert.equal(Buffer.from(await reader.readAt(3,4)).toString(),'lowo')
    assert.equal(await new Response(reader.stream()).text(),'helloworld')
    const stream=reader.stream().getReader()
    assert.equal(Buffer.from((await stream.read()).value).toString(),'hello')
    live=null
    await assert.rejects(stream.read(),{code:'forbidden'})
    await assert.rejects(copy.open({manifestSha256:root,authorize:async()=>null}),{code:'forbidden'})
    live={...asset,revision:2}
    await assert.rejects(reader.readAt(1,1),{code:'stale_version'})
    live=asset
    const key=[...data.keys()].find(k=>k.endsWith(parts[1].key))
    data.get(key)[0]^=1
    assert.equal(Buffer.from(await reader.readAt(0,5)).toString(),'hello')
    await assert.rejects(reader.readAt(5,1),{code:'integrity'})
    await assert.rejects(reader.readAt(0,11),{code:'invalid_range'})
  }
})

test('EC2 client delegates credentials to the injected SDK and owns a single retry budget',async()=>{
  const {awsStorage}=await import('../tools/aws.mjs')
  const {api}=binding()
  const mock=aws(api)
  let closed=false
  class S3Client {
    constructor(opts){assert.deepEqual(opts,{region:'us-east-1',maxAttempts:1})}
    send(...args){return mock.client.send(...args)}
    destroy(){closed=true}
  }
  const sdk={...mock.commands,S3Client}
  const service=awsStorage({sdk,region:'us-east-1',bucket:mock.bucket})
  try {
    const copy=service.snapshot(settings)
    await uploadDirectory(copy,golden,root)
    assert.equal((await Array.fromAsync(copy.keys())).length,3)
    assert.throws(()=>awsStorage({sdk,region:'https://invalid',bucket:'bad/path'}),{code:'invalid_provider'})
  } finally {service.close()}
  assert.equal(closed,true)
})
