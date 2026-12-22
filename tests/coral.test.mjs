import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,owner} from './helpers.mjs'
import {coralAdapter} from '../examples/coral/adapter.mjs'
import {BrineVault,parquetFooter} from '../packages/sdk/index.mjs'
import {serve} from '../src/server.mjs'
import {readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {randomBytes} from 'node:crypto'

test('P03 P06 S02: live offline model and Cloud-MCPFS pointers are revocable',async t=>{
  const {dir,track}=setup(t)
  const token=randomBytes(32).toString('hex')
  const live=await serve({dir,port:0,credentials:[{token,...owner}]})
  track(live)
  const client=new BrineVault({baseUrl:'http://127.0.0.1:'+live.server.address().port,token})
  let allowed=true
  const coral=coralAdapter({client,orgId:'coral',principal:'owner',authorize:async()=>allowed})
  const input=Buffer.from('automobile driving road travel')
  const ref=await coral.collect(input,{name:'launch',policy:{ai_search:'semantic',processing:'self_hosted',model_context:true}})
  for(let n=0;n<120 && (await client.status(ref.id)).state!=='ready';n++) await wait(25)
  const [hit]=(await client.search('car',{kind:'semantic'})).items
  assert.equal(hit.id,ref.id)
  assert.equal(hit.name,'')
  const [write]=await coral.remember(ref,{writeFile:async(...args)=>[args]},{runId:'session1',expectedVersion:0})
  assert.equal(write[0],'/work/session1/'+ref.id+'.json')
  assert.deepEqual(JSON.parse(write[1]),ref)
  assert.equal(write[2].createParents,true,'a new Cloud-MCPFS drive has no run directory')
  assert.equal(write[2].expectedVersion,0)
  assert.equal((await coral.context(ref)).text,input.toString())
  allowed=false
  await assert.rejects(coral.context(ref),{code:'access_denied'})
  allowed=true
  await client.updatePolicy(ref.id,{ai_search:'off',model_context:false})
  assert.equal((await client.search('car',{kind:'semantic'})).items.length,0)
  await assert.rejects(coral.context(ref),{code:'access_denied'})
  await assert.rejects(coral.remember(ref,{}, {runId:'../bad',expectedVersion:0}))
})
test('B01 C03: Apache Parquet test data stays opaque and footer reads stay bounded',async t=>{
  const {vault:v}=setup(t)
  const file=readFileSync(new URL('../fixtures/parquet/alltypes_plain.parquet',import.meta.url))
  const a=await v.put(owner,[file],{name:'table'})
  assert.equal(a.mediaType,'application/vnd.apache.parquet')
  assert.equal(a.size,a.stored)
  assert.equal(a.sha256,'12a618d20a59ee0967fef45e7ec1ff6d451e724838edc1bbeac780ca15e8fcc4')
  let total=0
  const readAt=async(off,n)=>{total+=n;return file.subarray(off,off+n)}
  const footer=await parquetFooter({size:file.length,readAt})
  assert.equal(footer.length,file.readUInt32LE(file.length-8))
  assert.ok(total<file.length)
  await assert.rejects(parquetFooter({size:file.length,readAt},{maxMetadataBytes:1}))
})
