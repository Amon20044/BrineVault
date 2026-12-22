import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { hash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { bundledGzip } from '../packages/sdk/gzip.mjs'
import { BrineVault } from '../packages/sdk/index.mjs'

const digest = bytes => hash('sha256',bytes,'hex')

function disable(t, key) {
  const previous=Object.getOwnPropertyDescriptor(globalThis,key)
  Object.defineProperty(globalThis,key,{value:undefined,configurable:true})
  t.after(()=>Object.defineProperty(globalThis,key,previous))
}

function mixed(t,{badRange = false, ignoreRange = false, corrupt = false} = {}) {
  const raw=[Buffer.from('PAR1'),Buffer.from('कहानी\0\r\n'.repeat(1000)),Buffer.from('END')]
  const encoded=[raw[0],gzipSync(raw[1]),raw[2]]
  if(corrupt) encoded[1][encoded[1].length-8]^=1
  const all = Buffer.concat(raw)
  const status={id:'asset',size:all.length,sha256:digest(all),version:1,revision:4}
  const manifest={format:1,size:all.length,sha256:status.sha256,parts:raw.map((bytes,index)=>({
    index,offset:[0,4,all.length-3][index],codec:index===1?'gzip':'identity',
    sha256:digest(bytes),checksum:digest(encoded[index]),length:bytes.length,stored:encoded[index].length
  }))}
  let ranges=0
  t.mock.method(globalThis,'fetch',async (url,options) => {
    const {pathname,searchParams}=new URL(url)
    if(pathname.endsWith('/asset')) return Response.json(status)
    assert.equal(searchParams.get('version'),'1')
    assert.equal(searchParams.get('revision'),'4')
    assert.equal(options.headers.get('authorization'),'Bearer fixture')
    if(pathname.endsWith('/manifest')) return Response.json(manifest)
    if(pathname.endsWith('/bytes')) {
      ranges++
      assert.equal(options.headers.get('range'),'bytes=4-'+(all.length-4))
      if(ignoreRange) return new Response(all)
      return new Response(badRange?Buffer.alloc(raw[1].length):raw[1],{status:206,headers:{
        'content-range':'bytes 4-'+(all.length-4)+'/'+all.length
      }})
    }
    assert.match(pathname,/\/parts\/[012]$/)
    return new Response(encoded[Number(pathname.at(-1))])
  })
  const client=new BrineVault({baseUrl:'https://vault.invalid',token:'fixture'})
  const modes=[]
  const read=async () => Buffer.concat(await Array.fromAsync(client.stream('asset',{
    onProgress: p => modes.push(p.decoder)
  })))
  return {read,all,modes,ranges:()=>ranges}
}

test('SDK C02 bundled gzip has no host imports and caps linear memory',async()=>{
  const bytes=await readFile(new URL('../packages/sdk/gzip.wasm',import.meta.url))
  const {module,instance} = await WebAssembly.instantiate(bytes)
  assert.deepEqual(WebAssembly.Module.imports(module),[])
  assert.throws(()=>instance.exports.memory.grow(129),RangeError)
  assert.equal(instance.exports.bv_gzip(1114113,1),-3)
  assert.equal(instance.exports.bv_gzip(20,1048577),-3)
})

test('SDK B02 B03 B04 portable decoder enforces one complete gzip member and bounded output',async t=>{
  disable(t,'DecompressionStream')
  const decode=await bundledGzip()
  const input=Buffer.alloc(1<<20,42)
  const frame=gzipSync(input)
  assert.deepEqual(Buffer.from(decode(frame,input.length)),input)
  assert.throws(()=>decode(frame,3),{code:'output_limit'})
  assert.throws(()=>decode(frame,2**32+1),{code:'output_limit'})
  for(const offset of [0,Math.floor(frame.length/2),frame.length-8,frame.length-1]) {
    const bad=Buffer.from(frame)
    bad[offset]^=255
    assert.throws(()=>decode(bad,input.length))
  }
  assert.throws(()=>decode(Buffer.concat([frame,frame]),input.length),{code:'decode_failed'})
  assert.throws(()=>decode(frame.subarray(0,-1),input.length),{code:'decode_failed'})
})

test('SDK C02 mixed frames restore through the bundled WASM without native decompression',async t=>{
  disable(t,'DecompressionStream')
  const f=mixed(t)
  assert.deepEqual(await f.read(),f.all)
  assert.deepEqual(f.modes,['identity','wasm','identity'])
  assert.equal(f.ranges(),0)
})

test('SDK C02 a malformed gzip cannot trigger fallback after a decode failure',async t=>{
  const f=mixed(t,{corrupt:true})
  await assert.rejects(f.read(),{code:'decode_failed'})
  assert.equal(f.ranges(),0)
})

test('SDK C02 native streams take over when WebAssembly is unavailable',async t=>{
  disable(t,'WebAssembly')
  const f=mixed(t)
  assert.deepEqual(await f.read(),f.all)
  assert.deepEqual(f.modes,['identity','native','identity'])
  assert.equal(f.ranges(),0)
})

test('SDK C02 no local decoder uses an authenticated, pinned original frame',async t=>{
  disable(t,'WebAssembly')
  disable(t,'DecompressionStream')
  const f=mixed(t)
  assert.deepEqual(await f.read(),f.all)
  assert.deepEqual(f.modes,['identity','server','identity'])
  assert.equal(f.ranges(),1)
})

for (const [option,code] of [['badRange','original_checksum'],['ignoreRange','invalid_range_response']]) {
  test('SDK C02 verified server fallback rejects '+option, async t=>{
    disable(t,'WebAssembly')
    disable(t,'DecompressionStream')
    const f=mixed(t,{[option]:true})
    await assert.rejects(f.read(),{code})
  })
}
