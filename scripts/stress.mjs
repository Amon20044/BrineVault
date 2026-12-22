import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir,cpus} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {BrineVault} from '../packages/sdk/index.mjs'
import {hash} from '../src/codec.mjs'
const name='bvk6'+randomBytes(9).toString('hex')
const token=randomBytes(32).toString('hex')
const env={PATH:process.env.PATH,HOME:process.env.HOME,BV_TOKEN:token}
const docker=(...args)=>{
  const r=spawnSync('docker',args,{env,timeout:60000,encoding:'utf8'})
  if(r.status!==0) throw Error('local_docker_'+args[0]+'_failed')
  return r.stdout.trim()
}
assert.match(docker('context','inspect','--format','{{.Endpoints.docker.Host}}'),/^unix:\/\/\//)
const home=mkdtempSync(join(tmpdir(),'bv-k6-'))
const isolated={HOME:home,PATH:env.PATH,K6_NO_USAGE_REPORT:'true',K6_NO_COLOR:'true',K6_NO_EXTENSION_AUTO_RESOLUTION:'true'}
const check=spawnSync('k6',['version'],{env:isolated,encoding:'utf8'})
assert.match(check.stdout??'',/^k6 v2\.4\.0\b/)
const profiles=process.argv.includes('--smoke')?['smoke']:process.argv.includes('--soak')?['warmup','soak']:['warmup','normal','peak','stress','recovery']
const volume=docker('volume','create',name)
let live=false
try {
  docker('run','-d','--pull=never','--name',name,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
    '--memory=512m','--memory-swap=512m','--cpus=2','--pids-limit=128','--user','10001:10001','-p','127.0.0.1::8080',
    '--tmpfs','/tmp:uid=10001,gid=10001,mode=700,size=64m','-v',volume+':/data','-e','BV_TOKEN',
    '-e','BV_WORKERS=2','-e','BV_ORIGIN=https://coral.invalid','brinevault:0.1.0')
  live=true
  const port=docker('port',name,'8080/tcp')
  assert.match(port,/^127\.0\.0\.1:\d+$/)
  const baseUrl='http://'+port
  for(let i=0;i<50;i++){
    try{if((await (await fetch(baseUrl+'/healthz',{signal:AbortSignal.timeout(500)})).json()).ok)break}catch{}
    await delay(150)
  }
  const client=new BrineVault({baseUrl,token})
  const text=Buffer.from('BrineVault audio campaign. '.repeat(2048))
  const a=await client.put(text,{name:'campaign',policy:{database:'fulltext',processing:'self_hosted'}})
  for(let i=0;i<100&&(await client.status(a.id)).state!=='ready';i++) await delay(100)
  assert.equal((await client.status(a.id)).state,'ready')
  const results=[]
  let passed=true
  for(const phase of profiles){
    const r=spawnSync('k6',['run','--no-usage-report','--no-color','--quiet','scripts/http-load.js'],{
      env:{...isolated,BV_TOKEN:token,BV_PHASE:phase,BV_BASE:baseUrl,BV_ID:a.id,BV_HASH:a.sha256},
      encoding:'utf8',timeout:phase==='soak'?3650000:65000})
    if(![0,99].includes(r.status)){
      console.error(r.stderr.replaceAll(token,'[redacted]').replaceAll(a.id,'[asset]').slice(-1200))
      throw Error('k6_execution_failed_'+r.status)
    }
    const row=JSON.parse(r.stdout)
    assert.ok(row.completed>0&&Number.isFinite(row.latencyMs.p95)&&Number.isFinite(row.failedRate))
    row.thresholdsPassed=r.status===0
    passed&&=row.thresholdsPassed
    results.push(row)
    console.error(phase,row.completed,'completed',row.dropped,'dropped',row.latencyMs.p95.toFixed(2),'ms p95',row.failedRate,'errors')
  }
  const restored=Buffer.concat(await Array.fromAsync(client.stream(a.id)))
  assert.equal(hash(restored),hash(text))
  const doctor=JSON.parse(docker('exec',name,'/bin/node','src/cli.mjs','doctor','--vault','/data','--json'))
  assert.ok(doctor.ok)
  const events=JSON.parse(docker('exec',name,'/bin/node','-e',`
    const fs=require('node:fs')
    const read=p=>fs.readFileSync('/sys/fs/cgroup/memory.'+p,'utf8')
    console.log(JSON.stringify({peakMiB:Number(read('peak'))/1048576,oomKills:Number(read('events').match(/oom_kill (\\d+)/)[1])}))
  `))
  passed&&=events.oomKills===0
  console.log(JSON.stringify({generator:'k6 2.4.0',profile:'http-open-v2',queueLimit:48,host:cpus()[0].model,arch:process.arch,
    cpus:2,limitMiB:512,workers:2,engine:'rust',results,...events,verifiedAfterStress:true,passed},
    (k,v)=>typeof v==='number'?Number(v.toFixed(6)):v,2))
  if(!passed) process.exitCode=1
} finally {
  if(live) docker('rm','-f',name)
  docker('volume','rm',volume)
  rmSync(home,{recursive:true,force:true})
}
