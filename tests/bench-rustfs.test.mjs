import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {workload, exercise, endpoint, checkedDigest} from '../scripts/bench-rustfs.mjs'

test('RustFS transport is restricted to loopback, an immutable image and generated credentials',()=>{
  assert.equal(endpoint('127.0.0.1:50123\n'),'http://127.0.0.1:50123')
  for(const x of ['0.0.0.0:9000','127.0.0.1:0','localhost:9000','127.0.0.1:65536','127.0.0.1:9000/abc'])
    assert.throws(()=>endpoint(x))
  for(const x of [undefined, 'latest', 'sha256:1234', 'sha256:'+'g'.repeat(64)])
    assert.throws(()=>checkedDigest(x))
  const yaml=readFileSync(new URL('../compose.rustfs.yaml',import.meta.url),'utf8')
  assert.ok(yaml.includes('rustfs/rustfs@'+checkedDigest('sha256:2b7ab5b97481d4670de29826b09999ec809ad94e1825cec39642023477742620')))
  assert.match(yaml,/pull_policy: never/)
  assert.match(yaml,/host_ip: 127\.0\.0\.1/)
  assert.ok(!yaml.includes('9001'))
})
function double() {
  const objects=new Map()
  function call(method,key,data,range) {
    if (method==='PUT') { objects.set(key,Buffer.from(data)); return {code:200,body:Buffer.alloc(0)} }
    if (method==='DELETE') { objects.delete(key); return {code:204,body:Buffer.alloc(0)} }
    const bytes=objects.get(key)
    if (range) {
      const [a,b]=range
      return {code:206,body:bytes.subarray(a,b+1),contentRange:'bytes '+a+'-'+b+'/'+bytes.length}
    }
    return {code:bytes?200:404,body:bytes??Buffer.alloc(0)}
  }
  return {objects,call}
}
test('RustFS workload contract double verifies each scope, manifest, range and cleanup',async()=>{
  const data=await workload()
  const {call,objects}=double()
  const result=await exercise(data,call)
  assert.equal(result.scopes,2)
  assert.equal(result.restored,5)
  assert.equal(result.ranges,3)
  assert.equal(result.storedBytes,result.payloadBytes+result.manifestBytes)
  assert.ok(result.uniqueBytes<result.logicalBytes && result.payloadBytes<result.uniqueBytes)
  assert.equal(result.requests.PUT,result.requests.DELETE)
  assert.equal(objects.size,0)
})
test('RustFS contract double detects changed bytes, rejected ranges and uncertain writes',async()=>{
  const data=await workload()
  for(const fault of ['manifest','frame','range','lost','delete']) {
    const {call,objects}=double()
    let tripped=false
    await assert.rejects(exercise(data,(method,key,bytes,range)=>{
      const r=call(method,key,bytes,range)
      if (!tripped) {
        if (method==='PUT'&&fault==='lost') { tripped=true; throw Error('offline') }
        if (method==='GET'&&((fault==='manifest'&&key.endsWith('.json'))||(fault==='frame'&&!key.endsWith('.json')))) {
          tripped=true; r.body=Buffer.from(r.body); r.body[0]^=1
        }
        if (fault==='range'&&range) {tripped=true;r.code=200}
        if (fault==='delete'&&method==='DELETE') {tripped=true;r.code=500}
      }
      return r
    }))
    assert.equal(tripped,true)
    assert.equal(objects.size,0)
  }
})
