// Isolated service, real filesystem, disposable volume and loopback only.
// No caller-provided server, filesystem, bucket, or credentials.
import {spawnSync} from 'node:child_process'
import {randomBytes,createHash} from 'node:crypto'
import {cpus} from 'node:os'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {BrineVault} from '../packages/sdk/index.mjs'
import {hash} from '../src/codec.mjs'

const name='bvload'+randomBytes(8).toString('hex')
const image='brinevault:0.1.0',token=randomBytes(32).toString('hex')
const env={HOME:process.env.HOME,PATH:process.env.PATH,BV_TOKEN:token}
const seconds=Number(process.env.BV_PHASE_SECONDS??15)
assert.ok(Number.isInteger(seconds)&&seconds>=2&&seconds<=300)
const now=()=>performance.now(),round=x=>Number(x.toFixed(3))
function docker(...args){
  const r=spawnSync('docker',args,{env,encoding:'utf8',timeout:60000})
  if(r.status!==0) throw Error('docker_'+args[0]+'_failed')
  return r.stdout.trim()
}
const socket=docker('context','inspect','--format','{{.Endpoints.docker.Host}}')
assert.match(socket,/^unix:\/\/\//)
function stats(values){
  const sorted=values.slice().sort((a,b)=>a-b)
  const q=f=>round(sorted[Math.max(0,Math.ceil(f*sorted.length)-1)])
  if(!sorted.length) return {n:0}
  return {n:values.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)}
}
const resourceScript=`
  const fs=require('node:fs')
  function get(file){return fs.readFileSync('/sys/fs/cgroup/'+file,'utf8').trim()}
  function vals(file){return Object.fromEntries(get(file).split('\\n').map(r=>r.split(' ')).map(([k,n])=>[k,Number(n)]))}
  const mem=vals('memory.stat'),cpu=vals('cpu.stat'),events=vals('memory.events')
  console.log(JSON.stringify({cpuUs:cpu.usage_usec,throttledUs:cpu.throttled_usec,
    anonymousMiB:Math.round(mem.anon/1048576),cacheMiB:Math.round(mem.file/1048576),
    peakMiB:Math.round(Number(get('memory.peak'))/1048576),oomKills:events.oom_kill}))
`
const resources=()=>JSON.parse(docker('exec',name,'/bin/node','-e',resourceScript))
const waitReady=async base=>{
  for(let i=0;i<100;i++) {
    try {const r=await fetch(base+'/healthz',{signal:AbortSignal.timeout(1000)});if(r.ok&&(await r.json()).ok)return} catch {}
    await delay(100)
  }
  throw Error('not_ready')
}
const volume=docker('volume','create',name)
const media=createHash('shake256',{outputLength:(2<<20)+1999}).update('seed:73557').digest()
const note=Buffer.from('Campaign edit English • index audio.\n'.repeat(3000))
const data=Buffer.from('compressed segment. '.repeat(3500))
let started=false,interrupted=false
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{interrupted=true})
try {
  docker('run','-d','--name',name,'--pull=never','--read-only','--user','10001:10001','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--memory=512m','--memory-swap=512m','--cpus=2','--pids-limit=128',
    '--tmpfs','/tmp:uid=10001,gid=10001,mode=0700,size=64m','-p','127.0.0.1::8080','-v',volume+':/data',
    '-e','BV_TOKEN','-e','BV_QUEUE_LIMIT=128','-e','BV_WORKERS=2','-e','BV_ORIGIN=https://coral.invalid',image)
  started=true
  const port=docker('port',name,'8080/tcp')
  assert.match(port,/^127\.0\.0\.1:\d+$/)
  const baseUrl='http://'+port
  await waitReady(baseUrl)
  const c=new BrineVault({baseUrl,token})
  const film=await c.put(media,{name:'test.bin'})
  const doc=await c.put(note,{name:'brief.md',policy:{database:'fulltext',processing:'self_hosted',ai_search:'hybrid'}})
  const asset=await c.put(data,{name:'draft.md'})
  for(let n=0;n<100 && (await c.status(doc.id)).state!=='ready';n++) await delay(75)
  assert.equal((await c.status(doc.id)).state,'ready')
  const names=['range','restore','status','range','lexical','duplicate','verify','range','hybrid','unique',
    'status','range','restore','lexical','duplicate','range','status','restore','unauthorized','range']
  let seq=0
  async function job(type,n) {
    const signal=AbortSignal.timeout(10000)
    switch(type) {
      case 'range': {
        const start=(n%2===0)?(1<<20)-4096:((n*7919)%(media.length-8192))
        const bytes=Buffer.concat(await Array.fromAsync(c.range(film.id,start,start+8191,{expected:film,signal})))
        assert.ok(bytes.equals(media.subarray(start,start+8192)))
        return bytes.length
      }
      case 'restore': {
        const chunks=[]
        await c.restore(asset.id,new WritableStream({write:chunk=>{chunks.push(chunk)}}),{expected:asset,signal})
        assert.ok(Buffer.concat(chunks).equals(data))
        return data.length
      }
      case 'status': assert.equal((await c.status(doc.id,{signal})).sha256,doc.sha256);return 0
      case 'lexical':
      case 'hybrid': {
        const {items}=await c.search('campaign',{kind:type,signal})
        assert.equal(items.length,1)
        assert.equal(items[0].id,doc.id)
        return 0
      }
      case 'duplicate': {
        const a=await c.put(data,{name:'duplicate',requestId:'retry-'+n%37,signal})
        assert.ok(a.reused&&a.sha256===asset.sha256)
        return data.length
      }
      case 'verify': assert.equal((await c.verify(doc.id,{signal})).sha256,doc.sha256);return 0
      case 'unique': {
        const bytes=Buffer.from(data)
        bytes.writeBigUInt64LE(BigInt(n),128)
        const a=await c.put(bytes,{name:'edit',requestId:'edit-'+n,signal})
        assert.equal(a.sha256,hash(bytes))
        return bytes.length
      }
      case 'unauthorized': {
        const r=await fetch(baseUrl+'/v1/assets/'+film.id+'/bytes',{redirect:'error',signal})
        await r.body?.cancel()
        assert.equal(r.status,401)
        return 0
      }
    }
  }
  async function phase(label,clients,duration){
    const begin=resources(),times=[],groups={},errors={}
    const eventLoop=monitorEventLoopDelay({resolution:10})
    eventLoop.enable()
    const start=now(),until=start+duration*1000
    let bytes=0,failed=0
    await Promise.all(Array.from({length:clients},async()=>{
      while(now()<until&&!interrupted){
        const n=seq++,type=names[n%names.length],t=now()
        try {
          const transferred=await job(type,n)
          bytes+=transferred
        }
        catch(e) {
          const key=e.code==='ERR_ASSERTION'?'incorrect_result':e.status===429?'busy':e.name==='TimeoutError'?'timeout':'request_error'
          failed++;errors[key]=(errors[key]??0)+1
        }
        const elapsed=now()-t
        times.push(elapsed)
        ;(groups[type]??=[]).push(elapsed)
      }
    }))
    const elapsed=(now()-start)/1000
    if(failed===0){
      const sizes={range:8192,restore:data.length,duplicate:data.length,unique:data.length}
      const expected=Object.entries(groups).reduce((n,[type,values])=>n+values.length*(sizes[type]??0),0)
      assert.equal(bytes,expected)
    }
    eventLoop.disable()
    const end=resources()
    const metrics={label,clients,seconds:round(elapsed),opsPerSecond:round(times.length/elapsed),logicalBytes:bytes,
      logicalMiBs:round(bytes/elapsed/1048576),latencyMs:stats(times),failed,errors,errorRate:round(failed/times.length),
      cpuCores:round((end.cpuUs-begin.cpuUs)/(elapsed*1e6)),throttleMs:round((end.throttledUs-begin.throttledUs)/1000),
      anonymousMiB:end.anonymousMiB,cacheMiB:end.cacheMiB,peakMiB:end.peakMiB,oomKills:end.oomKills,
      driverEventLoopP99Ms:round(eventLoop.percentile(99)/1e6),
      byOperation:Object.fromEntries(Object.entries(groups).map(([name,v])=>[name,stats(v)]))}
    if(interrupted) throw Error('interrupted')
    console.error(label,clients,metrics.opsPerSecond,'ops/s',metrics.latencyMs.p95,'ms p95',failed,'failed')
    return metrics
  }
  const warmup=await phase('warmup',2,3)
  const phases=[]
  for(const [label,count] of [['baseline',1],['normal',8],['peak',24],['stress',64],['recovery',4]])
    phases.push(await phase(label,count,seconds))
  const beforeRestart=now()
  docker('restart','-t','5',name)
  const rebound=docker('port',name,'8080/tcp')
  assert.match(rebound,/^127\.0\.0\.1:\d+$/)
  const afterURL='http://'+rebound
  await waitReady(afterURL)
  const recoveryMs=round(now()-beforeRestart)
  const after=new BrineVault({baseUrl:afterURL,token})
  assert.equal((await after.verify(film.id)).sha256,hash(media))
  assert.equal((await after.search('campaign',{kind:'hybrid'})).items[0].id,doc.id)
  const doctor=JSON.parse(docker('exec',name,'/bin/node','src/cli.mjs','doctor','--vault','/data','--json'))
  assert.ok(doctor.ok)
  const pass=[warmup,...phases].every(p=>!p.errors.incorrect_result&&!p.oomKills) &&
    phases.filter(p=>['baseline','normal','recovery'].includes(p.label)).every(p=>p.latencyMs.p95<300&&p.failed/p.latencyMs.n<0.01)
  console.log(JSON.stringify({profile:'sdk-mixed-v1',node:process.version,host:cpus()[0].model,arch:process.arch,
    cpus:2,limitMiB:512,workers:2,queueLimit:128,engine:'rust',phaseSeconds:seconds,mix:names,warmup,phases,recoveryMs,
    integrity:{ok:doctor.ok,verified:doctor.verified,objects:doctor.objects,failed:doctor.failed},
    gates:{baselineNormalRecoveryP95Ms:300,errorRateBelow:0.01,wrongResults:0,oomKills:0,pass}},null,2))
  if(!pass) process.exitCode=1
} finally {
  if(started) docker('rm','-f',name)
  docker('volume','rm',volume)
}
