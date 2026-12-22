import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {BrineVault} from '../packages/sdk/index.mjs'
import {hash} from '../src/codec.mjs'

const name='bvdrill'+randomBytes(6).toString('hex'), image='brinevault:0.1.0'
const token=randomBytes(32).toString('hex'),env={...process.env,BV_TOKEN:token}
function docker(...args) {
  const r=spawnSync('docker',args,{env,encoding:'utf8',timeout:60000})
  if(r.status!==0) throw Error('docker_'+args[0]+'_failed')
  return r.stdout.trim()
}
const url=()=> 'http://'+docker('port',name,'8080/tcp')
async function ready() {
  for(let n=0;n<50;n++) {
    try { if((await fetch(url()+'/healthz',{signal:AbortSignal.timeout(1000)})).ok) return }
    catch {}
    await delay(300)
  }
  throw Error('container_unhealthy')
}
const bytes=Buffer.from('Campaign recovery • CORAL\r\n'.repeat(60000))
const options=['--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=512m',
  '--name',name,'-p','127.0.0.1::8080','--tmpfs','/tmp:uid=10001,gid=10001,mode=700,size=64m']
const volume=docker('volume','create',name)
try {
  docker('run','-d',...options,'-v',volume+':/data','-e','BV_TOKEN','-e','BV_ORIGIN=https://coral.invalid',image)
  try {
    await ready()
    const c=new BrineVault({baseUrl:url(),token})
    const a=await c.put(bytes,{name:'plan.md',policy:{database:'fulltext',processing:'self_hosted'}})
    for(let i=0;i<80 && (await c.status(a.id)).state!=='ready';i++) await delay(100)
    const state=(await c.status(a.id)).state
    assert.equal(state,'ready','container indexing state '+state+' for '+a.mediaType)
    assert.equal((await c.search('campaign')).items.length,1)
    assert.equal((await c.verify(a.id)).verified,true)
    assert.deepEqual(Buffer.concat(await Array.fromAsync(c.stream(a.id))),bytes)
    await c.updatePolicy(a.id,{database:'off'})
    assert.equal((await c.search('campaign')).items.length,0)
    docker('restart','-t','3',name)
    await ready()
    const reopened=new BrineVault({baseUrl:url(),token})
    assert.equal((await reopened.verify(a.id)).sha256,hash(bytes))
    console.log('PASS · Linux Node API, Rust engine, SDK, FTS, revocation, volume restart and verified restore')
  } finally {docker('rm','-f',name)}
  docker('run','-d',...options,'-e','BV_MODE=decoder',image)
  try {
    await ready()
    const data=bytes.subarray(0,999999),gzip=gzipSync(data)
    const headers={'x-bv-length':String(data.length),'x-bv-codec':'gzip','x-bv-sha256':hash(data),'x-bv-checksum':hash(gzip)}
    const send=()=>fetch(url()+'/decode',{method:'POST',headers,body:gzip})
    const response=await send()
    assert.equal(response.status,200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),data)
    headers['x-bv-checksum']='0'.repeat(64)
    assert.equal((await send()).status,422)
    console.log('PASS · private stateless Linux decoder, success and checksum denial')
  } finally {docker('rm','-f',name)}
} finally {docker('volume','rm',volume)}
