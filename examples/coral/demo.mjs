import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {serve} from '../../src/server.mjs'
import {Vault} from '../../src/vault.mjs'
import {BrineVault} from '../../packages/sdk/index.mjs'
import {coralAdapter} from './adapter.mjs'
import {ProjectionFeed} from '../../tools/projections.mjs'

const dir=mkdtempSync(join(tmpdir(),'bv-coral-'))
const owner={workspace:'coral',principal:'member'}
const token=randomBytes(32).toString('hex')
let live,client,v
try {
  live=await serve({dir,port:0,credentials:[{...owner,token}]})
  client=new BrineVault({baseUrl:'http://127.0.0.1:'+live.server.address().port,token})
  const coral=coralAdapter({client,orgId:'coral',principal:owner.principal,authorize:async({orgId})=>orgId==='coral'})
  const original=Buffer.from('Campaign timeline • अभियान\r\n'.repeat(4096))
  const a=await coral.collect(original,{name:'brief.md',policy:{database:'fulltext',processing:'self_hosted'}})
  const b=await coral.collect(original,{name:'board.md'})
  assert.equal((await client.status(b.id)).reused,true)
  for(let n=0;n<100 && (await client.status(a.id)).state!=='ready';n++) await delay(50)
  assert.deepEqual((await client.search('campaign')).items.map(x=>x.id),[a.id])
  await client.updatePolicy(a.id,{database:'off',ai_search:'off'})
  assert.equal((await client.search('campaign')).items.length,0)
  for(const {id} of [a,b]) {
    const chunks=[]
    await client.restore(id,new WritableStream({write:chunk=>{chunks.push(chunk)}}))
    assert.deepEqual(Buffer.concat(chunks),original)
  }
  await client.delete(a.id)
  v=new Vault(dir)
  v.gc()
  assert.equal((await client.verify(b.id)).verified,true)
  assert.equal((await client.list()).items.length,1)
  const feed=new ProjectionFeed(v,{cards:['title']})
  const row={source:'cards',key:'A',allowed:true}
  await feed.apply(owner,{...row,fields:{title:'previous',omitted:'hidden'},checkpoint:1})
  await feed.apply(owner,{...row,fields:{title:'current'},checkpoint:2})
  await v.drain()
  assert.equal(v.search(owner,'previous').items.length,0)
  assert.equal(v.search(owner,'current').items.length,1)
  const edited=await v.put(owner,[Buffer.from('updated source')],{name:'board.md',replace:b.id})
  assert.equal(edited.version,2)
  assert.equal((await client.verify(b.id)).verified,true)
  console.log('PASS · CORAL loopback HTTP, two references, one original, search, revoke, byte-exact restores, delete, GC, row update and version change')
} finally {
  client?.logout()
  await live?.close()
  v?.close()
  rmSync(dir,{recursive:true,force:true})
}
