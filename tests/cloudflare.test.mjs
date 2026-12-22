import test from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createBrineVaultWorker } from '../cloudflare/index.mjs'
import { dispatchDecoder } from '../cloudflare/container.mjs'

const origin='https://coral.example'
const upstream='https://vault.example'
const base=origin+'/brinevault/v1'
const id='a'.repeat(32)
const scope={workspace:'coral',principal:'member'}
const token='scoped'.repeat(6)
const worker = opts => createBrineVaultWorker({
  origin,upstream,allowedHosts:['vault.example'],authorize:()=>scope,
  credentialFor:caller=>({...caller,token}),...opts
})
const req=(path,opts={})=>new Request(base+path,opts)
const digest=bytes=>hash('sha256',bytes,'hex')

test('Cloudflare rejects foreign origins, spoofed scope, unbound tokens and redirects',async()=>{
  assert.throws(()=>worker({upstream:'https://vault.example.evil.invalid'}))
  assert.throws(()=>worker({upstream:'http://vault.example'}))
  let requests=0
  const fetchUpstream=()=>{requests++;return Response.redirect('https://foreign.invalid')}
  const gateway=worker({fetchUpstream})
  for(const request of [
    req('/assets?workspace=spoof'), req('/assets',{headers:{origin:'https://evil.invalid'}}),
    req('/assets',{method:'POST'}), req('/admin'), req('/assets/'+id+'/bytes?url=https://evil.invalid'),
    new Request('https://foreign.invalid/brinevault/v1/assets')
  ]) assert.ok((await gateway.fetch(request,{})).status>=400)
  const wrong=worker({fetchUpstream, credentialFor:()=>({...scope,principal:'other',token})})
  assert.equal((await wrong.fetch(req('/assets'),{})).status,403)
  assert.equal(requests,0)
  const denied=await gateway.fetch(req('/assets'),{})
  assert.equal(denied.status,502)
  assert.equal(denied.headers.get('location'),null)
})

test('Cloudflare passes only scoped streams, preserves 206 ranges and strips cookies',async()=>{
  const gateway=worker({fetchUpstream:async request=>{
    assert.equal(request.url,upstream+'/v1/assets/'+id+'/bytes?version=1&revision=2')
    assert.equal(request.headers.get('authorization'),'Bearer '+token)
    assert.equal(request.headers.get('range'),'bytes=0-3')
    for(const h of ['cookie','origin','x-principal','x-forwarded-host']) assert.equal(request.headers.get(h),null)
    assert.equal(request.redirect,'manual')
    return new Response('PAR1',{status:206,headers:{'content-range':'bytes 0-3/77','set-cookie':'bad=1','accept-ranges':'bytes'}})
  }})
  const res=await gateway.fetch(req('/assets/'+id+'/bytes?version=1&revision=2',{headers:{
    origin,authorization:'Bearer untrusted',cookie:'session=fixture','x-principal':'admin',
    'x-forwarded-host':'evil.invalid',range:'bytes=0-3'
  }}),{})
  assert.equal(res.status,206)
  assert.equal(res.headers.get('content-range'),'bytes 0-3/77')
  assert.equal(res.headers.get('set-cookie'),null)
  assert.equal(await res.text(),'PAR1')
})

test('Cloudflare checks a live membership after dispatch and during reads',async()=>{
  let active=true
  const gateway=worker({authorize:()=>active?scope:null,fetchUpstream:async()=>new Response('private')})
  const response=await gateway.fetch(req('/assets'),{})
  active=false
  await assert.rejects(response.text())
  const race=worker({authorize:()=>active?scope:null,fetchUpstream:async()=>{active=false;return new Response('private')}})
  active=true
  assert.equal((await race.fetch(req('/assets'),{})).status,403)
})

test('Cloudflare upload preserves body and idempotency without upstream privileges',async()=>{
  const gateway=worker({fetchUpstream:async request=>{
    assert.equal(request.headers.get('idempotency-key'),'retry')
    assert.equal(request.headers.get('x-bv-name'),'brief')
    assert.equal(request.headers.has('x-bv-workspace'),false)
    assert.equal(await request.text(),'campaign')
    return Response.json({stored:true})
  }})
  const res=await gateway.fetch(req('/assets',{method:'POST',body:'campaign',headers:{
    origin,'idempotency-key':'retry','x-bv-name':'brief','x-bv-workspace':'evil'}}),{})
  assert.deepEqual(await res.json(),{stored:true})
})

function frameFixture({codec='gzip',wrongBody=false,wrongOutput=false}={}) {
  const bytes=Buffer.from('campaign notes'.repeat(25))
  const encoded=codec==='gzip'?gzipSync(bytes):bytes
  const frame={...scope,assetId:id,version:1,revision:2,index:0,scope:'1'.repeat(32),
    snapshot:'2'.repeat(32),key:'3'.repeat(32),codec,stored:encoded.length,length:bytes.length,
    sha256:digest(bytes),checksum:digest(encoded)}
  const calls=[]
  const vm={
    running:false,
    start(opts){calls.push(opts);this.running=true},
    async setInactivityTimeout(ms){assert.ok(ms>0)},
    getTcpPort(port){
      assert.equal(port,8080)
      return {async fetch(url,opts) {
        const r = new Request(url,opts)
        const path=new URL(r.url).pathname
        calls.push(path)
        if(path==='/healthz') return new Response('ok')
        assert.equal(path,'/decode')
        assert.equal(r.headers.get('x-bv-codec'),frame.codec)
        assert.equal(r.headers.get('x-bv-sha256'),frame.sha256)
        assert.equal(r.headers.has('cookie')||r.headers.has('authorization'),false)
        const body=new Uint8Array(await r.arrayBuffer())
        const output=codec==='gzip'?gunzipSync(body):body
        return new Response(wrongOutput?Buffer.alloc(output.length):output)
      }}
    }
  }
  const env={
    PRIVATE_FRAMES:{async get(key){
      calls.push(key)
      assert.equal(key,'bv/v1/'+frame.scope+'/'+frame.snapshot+'/objects/'+frame.key)
      return {size:encoded.length,body:new Response(wrongBody?Buffer.alloc(encoded.length):encoded).body}
    }},
    BV_DECODER:{ getByName(){return {fetch:r=>dispatchDecoder(vm,r)}} }
  }
  const request=()=>req('/assets/'+id+'/decoded/0?version=1&revision=2')
  return {env,request,calls,frame,bytes,vm}
}

for(const codec of ['gzip','identity']) test('Cloudflare private R2 to isolated decoder for '+codec,async()=>{
  const {env,request,calls,frame,bytes}=frameFixture({codec})
  const res=await worker({resolveFrame:()=>frame}).fetch(request(),env)
  assert.equal(res.status,200)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes)
  assert.deepEqual(calls.slice(1),[{enableInternet:false,env:{BV_MODE:'decoder'}},'/healthz','/decode'])
})

test('Cloudflare fails closed for stale mappings, corrupt data, oversized frames and binding misuse',async()=>{
  for(const opts of [{wrongBody:true},{wrongOutput:true},{}]) {
    const {env,request,calls,frame}=frameFixture(opts)
    if(!opts.wrongBody && !opts.wrongOutput) frame.revision=3
    const response=await worker({resolveFrame:()=>frame}).fetch(request(),env)
    assert.ok(response.status>=400)
    if(frame.revision!==2) assert.equal(calls.length,0)
  }
  const {env,request,calls,frame,vm}=frameFixture()
  frame.length=1048577
  assert.ok((await worker({resolveFrame:()=>frame}).fetch(request(),env)).status>=400)
  assert.equal(calls.length,0)
  assert.equal((await dispatchDecoder(vm,new Request('http://decoder/healthz'))).status,404)
  assert.equal(calls.length,0)
})

test('Cloudflare revocation during decode prevents publication',async()=>{
  const {env,request,frame,calls}=frameFixture()
  const response=await worker({resolveFrame:()=>calls.includes('/decode')?null:frame}).fetch(request(),env)
  assert.equal(response.status,403)
  assert.ok(calls.includes('/decode'))
})

test('Cloudflare gateway drives the real local API with two independent scopes and a seek',async t=>{
  const {setup}=await import('./helpers.mjs')
  const {createService}=await import('../src/server.mjs')
  const {dir,track}=setup(t)
  const app=createService({dir,workers:1,indexer:false,credentials:[
    {...scope,token},{...scope,principal:'second',token:'second'.repeat(7)}
  ]})
  track(app)
  const gateway=worker({
    authorize:(_request,env)=>({...scope,principal:env.user}),
    credentialFor:caller=>({...caller,token:caller.principal==='member'?token:'second'.repeat(7)}),
    fetchUpstream:r=>app.fetch(r)
  })
  const user={user:'member'}
  const body=new Blob(['PAR1','data'.repeat(22000),'PAR1']).stream()
  const created=await gateway.fetch(req('/assets',{method:'POST',body,duplex:'half',headers:{
    origin,'x-bv-name':'report.parquet','x-bv-codec':'auto','idempotency-key':'scoped-job'
  }}),user)
  assert.equal(created.status,200)
  const asset=await created.json()
  const bytes='/assets/'+asset.id+'/bytes'
  const result=await gateway.fetch(req(bytes,{headers:{range:'bytes=-4'}}),user)
  assert.equal(result.status,206)
  assert.equal(await result.text(),'PAR1')
  assert.equal((await gateway.fetch(req(bytes),{user:'second'})).status,404)
  const invalid=await gateway.fetch(req(bytes,{headers:{range:'bytes=900000-'}}),user)
  assert.equal(invalid.status,416)
  assert.equal(invalid.headers.get('content-range'),'bytes */'+asset.size)
})

test('Cloudflare rejects ignored range requests and ambiguous queries',async()=>{
  const gateway=worker({fetchUpstream:async()=>new Response('full body')})
  assert.equal((await gateway.fetch(req('/assets/'+id+'/bytes',{headers:{range:'bytes=0-3'}}),{})).status,502)
  assert.equal((await gateway.fetch(req('/assets?limit=1&limit=2'),{})).status,404)
})
