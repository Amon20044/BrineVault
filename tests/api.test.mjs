import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setup,owner,collect } from './helpers.mjs'
import { createService } from '../src/server.mjs'
import { BrineVault } from '../packages/sdk/index.mjs'
import { setTimeout as delay } from 'node:timers/promises'
function api(t) {
  const {vault,dir,track}=setup(t)
  const baseUrl='http://127.0.0.1:8787'
  const credentials=[owner,{workspace:'other',principal:'owner'},{workspace:'coral',principal:'outsider'}]
    .map(ctx=>({...ctx,token:randomBytes(32).toString('hex')}))
  const service=createService({dir,credentials})
  track(service)
  t.mock.method(globalThis,'fetch',(url,opts)=>service.fetch(new Request(url,opts)))
  const clients=credentials.map(c=>new BrineVault({baseUrl,token:c.token}))
  const request=(path,headers={},method='GET')=>fetch(baseUrl+'/v1/'+path,{method,headers:{authorization:'Bearer '+credentials[0].token,...headers}})
  return {clients,baseUrl,vault,request}
}
test('D01: 100 concurrent references and retries across worker connections',async t=>{
  const {clients:[client],vault}=api(t)
  const put=(_,i)=>client.put(Buffer.from('CORAL launch'),{name:'brief',requestId:'req-'+i})
  const first=await Promise.all(Array.from({length:100},put))
  const replay=await Promise.all(Array.from({length:100},put))
  assert.equal(new Set(first.map(x=>x.id)).size,100)
  assert.deepEqual(first,replay)
  assert.equal(vault.one('SELECT count(*) n FROM blobs').n,1)
  assert.equal(vault.one('SELECT count(*) n FROM assets').n,100)
  await assert.rejects(client.put(Buffer.from('changed'),{name:'brief',requestId:'req-1'}),{code:'idempotency_conflict'})
})
test('P02 P04 C04: tenant and principal boundaries, indexed lifecycle, logout',async t=>{
  const {clients:[c,...others],baseUrl,vault,request}=api(t)
  assert.equal((await fetch(baseUrl+'/v1/assets')).status,401)
  assert.equal((await request('assets',{origin:'https://invalid.example'})).status,403)
  const bytes=Buffer.from('campaign\r\n'.repeat(120000))
  let a=await c.put(bytes,{name:'brief',policy:{database:'fulltext',processing:'self_hosted'}})
  const copy=await c.reference(a.id,{name:'duplicate'})
  assert.equal(copy.reused,true)
  for(let i=0;i<120 && a.state!=='ready';i++) {await delay(25);a=await c.status(a.id)}
  assert.equal(a.state,'ready')
  assert.equal((await c.search('campaign')).items.length,1)
  assert.equal((await c.list({limit:1})).items.length,1)
  for(const stranger of others) {
    await assert.rejects(stranger.status(a.id),{code:'not_found'})
    await assert.rejects(stranger.reference(a.id,{}),{code:'not_found'})
    assert.deepEqual((await stranger.list({after:a.id})).items,[])
    assert.deepEqual((await stranger.search('campaign')).items,[])
  }
  const reader=c.stream(a.id).getReader()
  await reader.read()
  await c.updatePolicy(a.id,{database:'off'})
  await assert.rejects(reader.read(),{code:'stale_version'})
  assert.equal((await c.search('campaign')).items.length,0)
  assert.deepEqual(await collect(c.stream(a.id)),bytes)
  await c.delete(a.id)
  assert.equal((await c.verify(copy.id)).verified,true)
  vault.grant(owner,'reader')
  await assert.rejects(c.delete(copy.id),{code:'forbidden'})
  vault.grant(owner,'writer',Date.now()-1)
  await assert.rejects(c.status(copy.id),{code:'forbidden'})
  c.logout()
  await assert.rejects(c.list(),{name:'AbortError'})
})
test('C01 C03: raw media seeks, suffix ranges, HEAD and selected Parquet reads',async t=>{
  const {clients:[c],request}=api(t)
  const bytes=Buffer.concat([Buffer.from('PAR1'),Buffer.alloc(2<<20,5),Buffer.from('abc\x03\0\0\0PAR1')])
  const a=await c.put(bytes,{name:'data.parquet'})
  assert.equal(a.stored,a.size)
  const path='assets/'+a.id+'/bytes'
  const end=await request(path,{range:'bytes=-8'})
  assert.equal(end.status,206)
  assert.equal(end.headers.get('content-range'),'bytes '+(a.size-8)+'-'+(a.size-1)+'/'+a.size)
  assert.deepEqual(Buffer.from(await end.arrayBuffer()),bytes.subarray(-8))
  assert.equal((await request(path,{},'HEAD')).headers.get('content-length'),String(bytes.length))
  assert.equal((await request(path,{range:'bytes=9999999-'})).status,416)
  const f=await c.openFile(a.id)
  for(const [offset,length] of [[0,4],[1048574,12],[a.size-8,8]])
    assert.deepEqual(Buffer.from(await f.readAt(offset,length)),bytes.subarray(offset,offset+length))
})

test('D02 P04: revision-bound upload, retry, concurrent changes and independent references',async t=>{
  const {clients:[c,other]}=api(t)
  const a=await c.put(Buffer.from('fresh'),{name:'link',policy:{database:'metadata'}})
  const b=await c.reference(a.id,{name:'snapshot',expected:a})
  const params={name:'link',expected:a,requestId:'refresh1'}
  const updated=await c.replace(a.id,Buffer.from('changed'),params)
  assert.equal(updated.version,2)
  assert.equal(updated.policy.database,'off')
  assert.equal((await c.replace(a.id,Buffer.from('changed'),params)).version,2)
  await assert.rejects(c.replace(a.id,Buffer.from('newer'),{...params,requestId:'refresh2'}),{code:'stale_version'})
  await assert.rejects(c.reference(a.id,{name:'stale',expected:a}),{code:'stale_version'})
  await assert.rejects(other.replace(a.id,Buffer.from('no'),params),{code:'not_found'})
  assert.equal((await c.versions(a.id)).items.length,2)
  assert.equal((await collect(c.stream(b.id))).toString(),'fresh')
  assert.equal((await collect(c.stream(a.id))).toString(),'changed')
})

test('bounded queue sheds excess traffic and recovers when a stalled upload releases the worker',async t=>{
  const {dir,track}=setup(t)
  const token=randomBytes(32).toString('hex')
  assert.throws(()=>createService({dir,queueLimit:-1,credentials:[{token,...owner}]}),{code:'invalid_queue_limit'})
  const api=createService({dir,workers:1,queueLimit:1,indexer:false,credentials:[{token,...owner}]})
  track(api)
  const headers={Authorization:'Bearer '+token,'X-BV-Name':'pending'}
  const at='http://127.0.0.1/v1/assets'
  let writer
  const body=new ReadableStream({start(c){writer=c}})
  const pending=api.fetch(new Request(at,{headers,method:'POST',body,duplex:'half'}))
  const queued=api.fetch(new Request(at,{headers}))
  const shed=await api.fetch(new Request(at,{headers}))
  assert.equal(shed.status,429)
  assert.equal(shed.headers.get('retry-after'),'1')
  writer.enqueue(Buffer.from('hello'))
  writer.close()
  assert.equal((await pending).status,200)
  assert.equal((await queued).status,200)
  assert.equal((await api.fetch(new Request(at,{headers}))).status,200)
})
