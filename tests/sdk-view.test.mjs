import test from 'node:test'
import assert from 'node:assert/strict'
import { totals, consent, bytes, stateLabel } from '../examples/web/view.mjs'

test('SDK sheet P01 defaults to storage only and requires explicit indexing consent', () => {
  assert.deepEqual(consent({deployment:'server'}),{
    database:'off', ai_search:'off', processing:'local', model_context:false, external_egress:false
  })
  for (const name of [false,true]) for (const inside of [false,true]) for (const ai of [false,true]) {
    for (const deployment of ['device','server']) {
      const p=consent({name,inside,ai,deployment})
      assert.equal(p.database,inside?'fulltext':name?'metadata':'off')
      assert.equal(p.ai_search,ai?(inside?'hybrid':'semantic'):'off')
      assert.equal(p.processing==='self_hosted',deployment==='server' && (ai||inside))
      assert.equal(p.model_context || p.external_egress,false)
    }
  }
})

test('SDK dashboard counts accessible originals once even when the first reference was deleted',()=>{
  const x={size:1024,stored:120,sha256:'hash',derivativeBytes:240,reused:true}
  assert.deepEqual(totals([x,{...x,derivativeBytes:0}]),{physical:120,logical:2048,duplicates:1024,indexes:240})
  assert.deepEqual(totals([x]),{physical:120,logical:1024,duplicates:0,indexes:240})
  assert.equal(bytes(1024),'1 KiB')
  assert.equal(bytes(0),'0 B')
  const choices=['stored','ready','queued','extracting','indexing','revoked','failed','stale','unsupported','provider_unavailable']
  assert.equal(new Set(choices.map(stateLabel)).size,choices.length)
})
