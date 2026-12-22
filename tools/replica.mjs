// Private snapshot replication. No network clients or credentials are created here.
import { createHash } from 'node:crypto'

const maxFrame = 1 << 20
const maxStored = maxFrame + 65536
const maxManifest = 32 << 20
const maxParts = 65536
const hex = (value,n) => typeof value==='string' && value.length===n && /^[0-9a-f]+$/.test(value)
const hash = data => createHash('sha256').update(data).digest('hex')
const integer = (n,max) => Number.isSafeInteger(n) && n>0 && n<=max

export class ReplicaError extends Error {
  constructor(code) { super(code); this.name='ReplicaError'; this.code=code }
}
function check(ok,code='integrity') { if(!ok) throw new ReplicaError(code) }

/** Wrap a private Cloudflare R2 bucket binding. A null conditional PUT is reconciled via GET. */
export function r2Store(bucket) {
  return {
    get: key => bucket.get(key),
    put: (key,bytes) => bucket.put(key,bytes,{onlyIf:new Headers({'If-None-Match':'*'})}),
    list: (prefix,cursor,limit) => bucket.list({prefix,cursor,limit})
  }
}

/** Wrap an already configured AWS SDK v3 client and its command constructors. */
export function s3Store({ client, bucket, commands, profile }) {
  check(['aws','minio','r2'].includes(profile) && typeof bucket==='string' && bucket.length>0,'invalid_provider')
  const send=(Command,params,abortSignal) =>
    client.send(new Command({Bucket:bucket,...params}),{abortSignal})
  return {
    async get(key,signal) {
      const result=await send(commands.GetObjectCommand,{Key:key},signal)
      return { body:result.Body,size:result.ContentLength }
    },
    put: (key,bytes,signal) => send(commands.PutObjectCommand,{
      Key:key, Body:bytes, IfNoneMatch:'*', ContentLength:bytes.byteLength,
      ContentType:'application/octet-stream'
    },signal),
    async list(prefix,cursor,limit,signal) {
      const page=await send(commands.ListObjectsV2Command,{
        Prefix:prefix,ContinuationToken:cursor,MaxKeys:limit
      },signal)
      return {
        objects:(page.Contents??[]).map(item=>({key:item.Key})),
        truncated:page.IsTruncated,cursor:page.NextContinuationToken
      }
    }
  }
}

function failure(error) {
  if(error instanceof ReplicaError) return error
  const status=error?.$metadata?.httpStatusCode ?? error?.status
  if(status===404 || error?.name==='NoSuchKey') return new ReplicaError('missing_object')
  if(status===412) return new ReplicaError('already_exists')
  if(status===401 || status===403) return new ReplicaError('provider_denied')
  if(status>=400 && status<500 && ![408,409,429].includes(status)) return new ReplicaError('provider_rejected')
  return new ReplicaError('provider_unavailable')
}
async function bounded(body,limit,signal) {
  check(body && typeof body[Symbol.asyncIterator]==='function')
  const result=new Uint8Array(limit)
  let n=0
  for await(const chunk of body) {
    signal?.throwIfAborted()
    check(chunk instanceof Uint8Array && n+chunk.length<=limit)
    result.set(chunk,n)
    n+=chunk.length
  }
  check(n===limit)
  return result
}

function validate(manifest,expected) {
  check(manifest instanceof Uint8Array && manifest.length<=maxManifest &&
    hex(expected,64) && hash(manifest)===expected)
  let m
  try { m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifest)) }
  catch { throw new ReplicaError('invalid_manifest') }
  const standalone = p => typeof p==='object' && p!==null && !('base' in p || 'encryption' in p || 'dictionary' in p)
  check(standalone(m) && m.format===1 && hex(m.sha256,64) && Array.isArray(m.parts) && m.parts.length<=maxParts,'invalid_manifest')
  const keys=new Map()
  let next=0
  for(const [i,p] of m.parts.entries()) {
    check(standalone(p) && p.index===i && p.offset===next && integer(p.length,maxFrame) &&
      integer(p.stored,maxStored) && hex(p.checksum,64) && hex(p.sha256,64) && hex(p.key,32) &&
      (p.codec==='gzip' || (p.codec==='identity' && p.length===p.stored)),'invalid_manifest')
    check(!keys.has(p.key) || keys.get(p.key)===p.checksum)
    keys.set(p.key,p.checksum)
    next+=p.length
  }
  check(m.size===next,'invalid_manifest')
  return m
}

async function decodePart(source,p) {
    check(source instanceof Uint8Array && source.length===p.stored)
    const bytes=Uint8Array.from(source)
    check(hash(bytes)===p.checksum)
    let plain=bytes
    if(p.codec==='gzip') {
      try {
        const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
        plain=await bounded(stream,p.length)
      } catch { throw new ReplicaError('integrity') }
    }
    check(plain.length===p.length && hash(plain)===p.sha256)
    return {plain,bytes}
}

async function verify(m,read,stage) {
  const digest=createHash('sha256')
  const staged=new Set()
  for(const p of m.parts) {
    const source=await read(p.key,p.stored)
    const {plain,bytes}=await decodePart(source,p)
    digest.update(plain)
    if(!staged.has(p.key)) {
      await stage(p.key,bytes)
      staged.add(p.key)
    }
  }
  check(digest.digest('hex')===m.sha256)
  return {size:m.size, objects:staged.size}
}

/** Create a replica confined to one opaque scope and immutable snapshot. */
export function replica({store,scope,snapshot,attempts=3,timeoutMs=15000,pageSize=500}) {
  check(hex(scope,32) && hex(snapshot,32),'invalid_prefix')
  check(integer(attempts,5) && integer(timeoutMs,120000) && integer(pageSize,1000),'invalid_limits')
  const prefix='bv/v1/'+scope+'/'+snapshot+'/'
  const commit=prefix+'manifest.json'
  const object=key=>prefix+'objects/'+key

  async function once(fn) {
    const controller=new AbortController()
    let timer
    try {
      return await Promise.race([fn(controller.signal), new Promise((_,reject)=>{
        timer=setTimeout(()=>{controller.abort(); reject(new ReplicaError('provider_unavailable'))},timeoutMs)
      })])
    } catch(e) {throw failure(e)}
    finally { clearTimeout(timer) }
  }
  async function retry(fn) {
    for(let i=0;;i++) {
      try {return await fn()}
      catch(e) {
        if(e.code!=='provider_unavailable' || i+1>=attempts) throw e
        await new Promise(resolve=>setTimeout(resolve,(20+Math.random()*20)*2**i))
      }
    }
  }
  function read(key,limit,external) {
    external?.throwIfAborted()
    return once(async timeout=>{
      const signal=external?AbortSignal.any([timeout,external]):timeout
      signal.throwIfAborted()
      const item=await store.get(key,signal)
      check(item,'missing_object')
      if(!integer(item.size,limit)) {
        item.body?.destroy?.()
        await item.body?.cancel?.().catch(()=>{})
        throw new ReplicaError('integrity')
      }
      return bounded(item.body,item.size,signal)
    })
  }
  // Never replace a key. Read back after both success and uncertain outcomes.
  async function persist(key,bytes) {
    const expected=hash(bytes)
    return retry(async()=>{
      try { await once(signal=>store.put(key,bytes,signal)) }
      catch(e) {
        if(!['already_exists','provider_unavailable'].includes(e.code)) throw e
      }
      try {check(hash(await read(key,bytes.length))===expected)}
      catch(e) {
        if(e.code==='missing_object') throw new ReplicaError('provider_unavailable')
        throw e
      }
    })
  }

  return {
    async open({manifestSha256,authorize,signal}) {
      // A trusted receipt binds this immutable prefix to the current application ACL.
      check(typeof authorize==='function','forbidden')
      signal?.throwIfAborted()
      const initial=await authorize()
      check(initial?.workspace && initial.id && integer(initial.version,Number.MAX_SAFE_INTEGER) &&
        integer(initial.revision,Number.MAX_SAFE_INTEGER) && hex(initial.sha256,64),'forbidden')
      const {id,workspace,version,revision,sha256,size}=initial
      const manifest=await retry(()=>read(commit,maxManifest,signal))
      const m=validate(manifest,manifestSha256)
      check(m.sha256===sha256 && m.size===size,'stale_version')
      async function current(sub){
        signal?.throwIfAborted()
        sub?.throwIfAborted()
        const a=await authorize()
        check(a && a.id===id && a.workspace===workspace,'forbidden')
        check(a.version===version && a.revision===revision && a.sha256===sha256 && a.size===size,'stale_version')
        signal?.throwIfAborted()
        sub?.throwIfAborted()
        return a
      }
      await current()
      function stream(start,end,sub,whole) {
        const stop=new AbortController()
        const active=AbortSignal.any([stop.signal,signal,sub].filter(Boolean))
        const digest=whole?createHash('sha256'):null
        let left=0,right=m.parts.length
        while(left<right){
          const i=(left+right)>>>1,p=m.parts[i]
          if(p.offset+p.length<=start) left=i+1
          else right=i
        }
        return new ReadableStream({
          async pull(controller){
            await current(active)
            const part=m.parts[left++]
            if(!part||part.offset>end){
              if(digest) check(digest.digest('hex')===sha256)
              controller.close()
              return
            }
            const bytes=await retry(()=>read(object(part.key),part.stored,active))
            const {plain}=await decodePart(bytes,part)
            await current(active)
            digest?.update(plain)
            controller.enqueue(plain.subarray(Math.max(0,start-part.offset),end+1-part.offset))
          },
          cancel(){stop.abort()}
        },{highWaterMark:0})
      }
      async function range(start,end,sub) {
        check(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=end&&end<size,'invalid_range')
        await current(sub)
        return stream(start,end,sub,false)
      }
      return Object.freeze({size,check:current,range,stream:sub=>stream(0,size-1,sub,true),
        async readAt(offset,length,{signal:sub}={}){
          check(integer(length,16<<20)&&Number.isSafeInteger(offset),'invalid_range')
          return bounded(await range(offset,offset+length-1,sub),length,sub)
        }
      })
    },
    async upload({manifest,manifestSha256,readObject}) {
      check(manifest instanceof Uint8Array && integer(manifest.length,maxManifest))
      const data=Uint8Array.from(manifest)
      const m=validate(data,manifestSha256)
      try {
        const existing=await retry(()=>read(commit,maxManifest))
        check(hash(existing)===manifestSha256,'snapshot_conflict')
      } catch(e) {
        if(e.code!=='missing_object') throw e
      }
      const result=await verify(m,readObject,(key,bytes)=>persist(object(key),bytes))
      await persist(commit,data)
      return result
    },
    async recover({manifestSha256,sink}) {
      try {
        check(hex(manifestSha256,64))
        const manifest=await retry(()=>read(commit,maxManifest))
        const m=validate(manifest,manifestSha256)
        const result=await verify(m,(key,size)=>retry(()=>read(object(key),size)),(key,bytes)=>sink.stage(key,bytes))
        await sink.commit(manifest)
        return result
      } catch(e) {
        await sink.abort()
        throw e
      }
    },
    async *keys() {
      let cursor
      let count=0
      const seen=new Set()
      for(let page=0;page<=maxParts;page++) {
        const result=await retry(()=>once(signal=>store.list(prefix,cursor,pageSize,signal)))
        check(Array.isArray(result.objects) && result.objects.length<=pageSize &&
          typeof result.truncated==='boolean','invalid_listing')
        for(const {key} of result.objects) {
          check(++count<=maxParts+1 && typeof key==='string' && (key===commit || (key.startsWith(object('')) &&
            hex(key.slice(object('').length),32))),'invalid_listing')
          yield key
        }
        if(!result.truncated) return
        cursor=result.cursor
        check(typeof cursor==='string' && integer(cursor.length,4096) && !seen.has(hash(cursor)),'invalid_listing')
        seen.add(hash(cursor))
      }
      throw new ReplicaError('invalid_listing')
    }
  }
}

/** Replicate a trusted local export directory. The parent directory must be private. */
export async function uploadDirectory(copy,dir,manifestSha256) {
  const {open,constants,lstat}=await import('node:fs/promises')
  const {join}=await import('node:path')
  if(dir instanceof URL) dir=(await import('node:url')).fileURLToPath(dir)
  check((await lstat(dir)).isDirectory() && (await lstat(join(dir,'objects'))).isDirectory(),'unsafe_path')
  async function load(path,limit) {
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      const stat=await file.stat()
      check(stat.isFile() && integer(stat.size,limit))
      return await bounded(file.createReadStream({autoClose:false,end:stat.size}),stat.size)
    } finally {await file.close()}
  }
  return copy.upload({manifest:await load(join(dir,'manifest.json'),maxManifest),manifestSha256,
    readObject:(key,size)=>load(join(dir,'objects',key),size)})
}

/** Reserve a new private directory and expose manifest.json only after every object verifies. */
export async function recoverDirectory(copy,dir,manifestSha256) {
  const {mkdir,writeFile,rm,rename}=await import('node:fs/promises')
  const {join}=await import('node:path')
  await mkdir(dir,{mode:0o700})
  const objects=join(dir,'objects')
  const options={mode:0o600,flag:'wx',flush:true}
  const abort=()=>rm(dir,{recursive:true,force:true})
  try { await mkdir(objects,{mode:0o700}) }
  catch(e) { await abort(); throw e }
  return copy.recover({manifestSha256,sink:{
    stage:(key,bytes)=>writeFile(join(objects,key),bytes,options),
    async commit(manifest) {
      const path=join(dir,'.manifest.part')
      await writeFile(path,manifest,options)
      await rename(path,join(dir,'manifest.json'))
    },
    abort
  }})
}

// Privileged server-side path. No whole-file export directory is materialized.
export async function replicateAsset(copy,vault,ctx,id,{authorize,signal}={}) {
  async function allow() {
    signal?.throwIfAborted()
    check(typeof authorize==='function' && await authorize()===true,'forbidden')
  }
  await allow()
  const pin=vault.status(ctx,id)
  const plan=vault.plan(vault.row(ctx,id,pin))
  const indices=new Map(plan.parts.map(p=>[p.key,p.index]))
  const manifest=Buffer.from(JSON.stringify(plan)),manifestSha256=hash(manifest)
  const result=await copy.upload({manifest,manifestSha256,async readObject(key) {
    await allow()
    return vault.part(ctx,id,indices.get(key),pin)
  }})
  await allow()
  vault.status(ctx,id,pin)
  return {...result,manifestSha256,version:pin.version,revision:pin.revision}
}
