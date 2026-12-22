import test from 'node:test'
import assert from 'node:assert/strict'
import {setup, owner, collect} from './helpers.mjs'
test('D01: reference consent and deletion never mutate the shared original',async t=>{
  const {vault:v}=setup(t)
  const source=Buffer.from('campaign with हिंदी\r\n'.repeat(100))
  const a=await v.put(owner,[source],{name:'plan',policy:{database:'fulltext'}})
  const b=await v.put(owner,[source],{name:'notes'})
  assert.equal(a.reused,false)
  assert.equal(b.reused,true)
  await v.drain()
  assert.deepEqual(v.search(owner,'campaign').items.map(r=>r.id),[a.id])
  v.update(owner,a.id,{database:'off'})
  assert.equal(v.search(owner,'campaign').items.length,0)
  v.remove(owner,a.id)
  v.gc()
  assert.deepEqual(await collect(v.stream(owner,b.id)),source)
})
