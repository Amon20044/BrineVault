// This harness cannot target an external endpoint or use an existing bucket.
import {spawnSync} from 'node:child_process'
import {createHash, randomBytes} from 'node:crypto'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setImmediate as turn} from 'node:timers/promises'
import {Vault} from '../src/vault.mjs'
import {decode, hash, validate} from '../src/codec.mjs'

const yaml=fileURLToPath(new URL('../compose.rustfs.yaml',import.meta.url))
const pinned='sha256:2b7ab5b97481d4670de29826b09999ec809ad94e1825cec39642023477742620'
const image='brinevault-rustfs:1.1.0'
const id=n=>randomBytes(n).toString('hex')
const now=()=>performance.now()
const round=n=>Math.round(n*1000)/1000
const must=(ok,code)=>{ if(!ok) throw Error(code) }
const baseEnv={HOME:process.env.HOME, PATH:process.env.PATH, COMPOSE_DISABLE_ENV_FILE:'1'}
let interrupted=false

export function checkedDigest(value) {
  must(value===pinned,'verified_image_digest_required')
  return value
}

export function endpoint(mapping) {
  const match=/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(mapping.trim())
  must(match && +match[1]<65536,'unexpected_port_binding')
  return 'http://127.0.0.1:'+match[1]
}

function run(file,args,error,{env=baseEnv,input,timeout=15000}={}) {
  const r=spawnSync(file,args,{env,input,timeout,killSignal:'SIGKILL',maxBuffer:2*1024*1024})
  must(r.status===0,error)
  return r.stdout
}

// Use the real local planner, integrity checks and workspace uniqueness constraints.
export async function workload() {
  const root=mkdtempSync(join(tmpdir(),'bv-rustfs-vault-'))
  let vault
  try {
    vault=new Vault(root,{model:null})
    const text=Buffer.from('Board 412 / campaign revision / टीम\r\n'.repeat(12000))
    const binary=createHash('shake256',{outputLength:1240000}).update('bv-rustfs-v1').digest()
    const revision=Buffer.concat([binary.subarray(0,1100000),Buffer.from('edit'),binary.subarray(1100004)])
    const items=[['coral',text],['coral',text],['coral',binary],['coral',revision],['other',text]]
    const frames=new Map(), manifests=new Map(), unique=new Map()
    for (const [workspace,bytes] of items) {
      const ctx={workspace,principal:'benchmark'}
      vault.grant(ctx)
      const {id}=await vault.put(ctx,[bytes],{name:'synthetic'})
      const manifest=vault.plan(vault.row(ctx,id))
      unique.set(workspace+'/'+manifest.sha256,manifest.size)
      for (const part of manifest.parts) {
        const key=workspace+'/objects/'+part.key
        if (!frames.has(key)) frames.set(key,vault.part(ctx,id,part.index))
      }
      manifests.set(workspace+'/'+id+'.json',{workspace,bytes,wire:Buffer.from(JSON.stringify(manifest))})
    }
    return {frames,manifests,scopes:new Set(items.map(([scope])=>scope)).size,
      logicalBytes:items.reduce((n,[,b])=>n+b.length,0),
      uniqueBytes:Array.from(unique.values()).reduce((a,b)=>a+b,0)}
  } finally {
    vault?.close()
    rmSync(root,{recursive:true,force:true})
  }
}

// A caller-provided transport lets unit tests inject corruption without claiming a live run.
export async function exercise(data,call) {
  const {frames,manifests,logicalBytes,uniqueBytes,scopes}=data
  const requests={PUT:0,GET:0,DELETE:0}
  const todo=[]
  let payloadBytes=0,manifestBytes=0,downloadBytes=0,ranges=0,restored=0
  const start=now()
  async function request(method,key,bytes,range) {
    await turn()
    if (method!=='DELETE') must(!interrupted,'interrupted')
    requests[method]++
    if (method==='PUT') todo.push(key) // also clean up when the PUT acknowledgement is lost
    const res=await call(method,key,bytes,range)
    if (method==='GET') downloadBytes+=res.body.length
    must(range ? res.code===206 : method==='DELETE' ? [204,200,404].includes(res.code) : res.code===200,
      'object_'+method.toLowerCase()+'_'+res.code)
    return res
  }
  try {
    for (const [key,bytes] of frames) {
      await request('PUT',key,bytes)
      payloadBytes+=bytes.length
    }
    for (const [key,{wire}] of manifests) {
      await request('PUT',key,wire)
      manifestBytes+=wire.length
    }
    const uploaded=now()
    let firstVerifiedFrameMs
    for (const [key,{workspace,wire,bytes}] of manifests) {
      const {body}=await request('GET',key)
      must(body.equals(wire),'manifest_mismatch')
      const m=validate(JSON.parse(body))
      const whole=createHash('sha256')
      for (const part of m.parts) {
        const object=workspace+'/objects/'+part.key
        const result=await request('GET',object)
        const raw=decode(result.body,part)
        must(raw.equals(bytes.subarray(part.offset,part.offset+part.length)),'frame_mismatch')
        whole.update(raw)
        firstVerifiedFrameMs??=round(now()-uploaded)
      }
      must(whole.digest('hex')===m.sha256 && m.size===bytes.length,'restore_mismatch')
      restored++
    }
    const verified=now()
    const [key,raw]=[...frames].find(([,b])=>b.length===1048576)
    for (const a of [0,Math.floor(raw.length/2),raw.length-4096]) {
      const b=a+4095
      const out=await request('GET',key,undefined,[a,b])
      must(out.contentRange==='bytes '+a+'-'+b+'/'+raw.length && out.body.equals(raw.subarray(a,b+1)),
        'range_mismatch')
      ranges++
    }
    const storedBytes=payloadBytes+manifestBytes
    return {scopes,logicalBytes,uniqueBytes,payloadBytes,manifestBytes,storedBytes,restored,ranges,
      savings:1-storedBytes/logicalBytes,downloadBytes,requests,uploadMs:round(uploaded-start),
      restoreMs:round(verified-uploaded),firstVerifiedFrameMs,rangeMs:round(now()-verified)}
  } finally {
    const deadline=now()+30000
    let failed=false
    for (const key of todo.reverse()) {
      if (now()>deadline) {failed=true;break}
      try {await request('DELETE',key)} catch {failed=true}
    }
    must(!failed,'object_cleanup_incomplete')
  }
}

function localTransport(origin,folder,access,secret) {
  const file=join(folder,'synthetic.bin')
  const config='aws-sigv4 = "aws:amz:us-east-1:s3"\nuser = "'+access+':'+secret+'"\n'
  return (method,key,bytes,range,conditional=false)=>{
    must(/^[a-z0-9/.-]+$/.test(key) && !key.includes('..'),'invalid_object')
    const args=['-q','--silent','--config','-','--noproxy','*','--proto','=http','--connect-timeout','2',
      '--max-time','8','--max-filesize','1572864','--request',method,'--header','Expect:',
      '--header','x-amz-content-sha256: '+hash(bytes??Buffer.alloc(0)),
      '--write-out','\\n%{http_code}\\n%header{content-range}']
    if (method==='PUT') {
      writeFileSync(file,bytes??Buffer.alloc(0),{mode:0o600})
      args.push('--upload-file',file,'--header','Content-Type: application/octet-stream')
    }
    if (conditional) args.push('--header','If-None-Match: *')
    if (range) args.push('--header','Range: bytes='+range.join('-'))
    args.push(origin+'/'+key)
    const output=run('/usr/bin/curl',args,'s3_transport_failed',{input:config,env:{},timeout:10000})
    const last=output.lastIndexOf(10)
    const marker=last-4
    must(marker>=0 && output[marker]===10,'invalid_curl_response')
    return {code:Number(output.toString('ascii',marker+1,last)),contentRange:output.toString('ascii',last+1),
      body:output.subarray(0,marker)}
  }
}

function docker(args,err,options) {return run('docker',args,err,options).toString().trim()}
const compose=project=>['compose','--env-file','/dev/null','-f',yaml,'-p',project]
function check() {
  docker([...compose('bv-config-check'),'config','--no-interpolate','--quiet'],'invalid_compose_config')
  const version=run('/usr/bin/curl',['-q','--version'],'system_curl_required').toString().match(/^curl (\d+)\.(\d+)/)
  must(version && (+version[1]>7 || +version[1]===7 && +version[2]>=84),'curl_7_84_required')
  must(run('/usr/bin/curl',['-q','--help','all'],'system_curl_required').includes('--aws-sigv4'),'sigv4_required')
  return {compose:'validated_template',curl:version[0],live:false}
}

async function live(mode) {
  const digest=checkedDigest(process.env.BV_RUSTFS_DIGEST??pinned)
  const socket=docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'],'docker_context_unavailable')
  must(/^unix:\/\/\/[^\r\n]+$/.test(socket),'local_docker_context_required')
  const local=['--host',socket]
  docker([...local,'version','--format','{{.Server.Version}}'],'docker_daemon_unavailable')
  const source=JSON.parse(docker([...local,'image','inspect',image,'--format','{{json .Config.Labels}}'],
    'approved_local_image_required'))
  must(source?.['org.opencontainers.image.base.digest']===digest,'image_digest_mismatch')
  const project='bvrustfs'+id(6), bucket='bv-'+id(10)
  const access=id(10),secret=id(20)
  const env={...baseEnv,BV_TEMP_ACCESS:access,BV_TEMP_SECRET:secret}
  const stack=(args,err,timeout)=>docker([...local,...compose(project),...args],err,{env,timeout})
  const data=await workload()
  const folder=mkdtempSync(join(tmpdir(),'bv-rustfs-client-'))
  try {
    stack(['up','-d','--no-build','--pull','never','--wait','--wait-timeout','50'],'rustfs_start_failed',65000)
    const origin=endpoint(stack(['port','rustfs','9000'],'rustfs_port_unavailable'))
    let ready=false
    for(let attempt=0;attempt<60;attempt++){
      try {
        const response=await fetch(origin+'/health/ready',{signal:AbortSignal.timeout(1000),redirect:'error'})
        await response.body?.cancel()
        if(response.ok){ready=true;break}
      } catch {}
      await new Promise(resolve=>setTimeout(resolve,400))
    }
    must(ready,'rustfs_not_ready')
    const send=localTransport(origin,folder,access,secret)
    const rounds=[]
    must(send('PUT',bucket).code===200,'create_bucket_failed')
    try {
      if(mode==='--replica'){
        const {drill}=await import('./s3-drill.mjs')
        return {live:true,version:'1.1.0',provider:'RustFS',transport:'curl-sigv4',...await drill(send,bucket,folder)}
      }
      for (let i=0;i<6;++i) {
        const prefix=bucket+'/trial-'+i+'/'
        const result=await exercise(data,(method,key,bytes,range)=>send(method,prefix+key,bytes,range))
        rounds.push(result)
      }
    } finally {
      must([204,200].includes(send('DELETE',bucket).code),'bucket_cleanup_failed')
    }
    const requests={PUT:1,GET:0,DELETE:1}
    for (const r of rounds) for (const method of Object.keys(requests)) requests[method]+=r.requests[method]
    const measured=rounds.slice(1)
    const times=['uploadMs','restoreMs','rangeMs','firstVerifiedFrameMs']
    const medianMs=Object.fromEntries(times.map(k=>[k,measured.map(x=>x[k]).sort((a,b)=>a-b)[2]]))
    return {live:true,version:'1.1.0',image,digest,corpus:'synthetic-rustfs-v1',warmups:1,repetitions:5,
      requestsIncludingWarmupAndBucket:requests,medianMs,measured}
  } finally {
    rmSync(folder,{recursive:true,force:true})
    stack(['down','--volumes','--timeout','5'],'cleanup_failed_for_'+project,25000)
  }
}
if (import.meta.main) {
  process.on('SIGINT',()=>{interrupted=true})
  process.on('SIGTERM',()=>{interrupted=true})
  try {
    const mode=process.argv[2]
    must(process.argv.length===3 && ['--check','--run','--replica'].includes(mode),'expected_check_or_run')
    const info=check()
    console.log(JSON.stringify(mode==='--check'?info:await live(mode),null,2))
  } catch(e) {
    console.error(JSON.stringify({live:false,error:/^[a-z0-9_]+$/.test(e.message)?e.message:'benchmark_failed'}))
    process.exitCode=1
  }
}
