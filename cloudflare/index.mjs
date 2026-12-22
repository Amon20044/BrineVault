import { checkedBytes, fail, frameHeaders, maxStored, security, validFrame } from './frame.mjs'

const prefix = '/brinevault'
const opaque = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const identifier = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const matches = (a,b) => !!a && a.workspace===b.workspace && a.principal===b.principal
const forbidden = () => fail(403,'forbidden')
const badGateway = () => fail(502,'upstream_error')
const originOnly = address => {
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.origin !== address) throw Error('https_origin_required')
  return url
}

function operation(url,method) {
  if (!url.pathname.startsWith(prefix+'/v1/') || url.search.length>4096) return null
  const path = url.pathname.slice(prefix.length)
  const target = {path,method}
  let allowed
  if (path==='/v1/assets' && method==='GET') allowed=['limit','after']
  else if (path==='/v1/assets' && method==='POST') allowed=[]
  else if (path==='/v1/search' && method==='GET') {
    allowed=['q','kind']
    target.kind=url.searchParams.get('kind') ?? 'lexical'
    if (!['lexical','metadata','semantic','hybrid'].includes(target.kind)) return null
  }
  else {
    const m = /^\/v1\/assets\/([a-f0-9]{32})(?:\/(manifest|bytes|versions|reference|verify|policy|reindex|(?:decoded|parts)\/(0|[1-9]\d{0,4})))?$/.exec(path)
    if (!m) return null
    target.assetId=m[1]
    const route=m[2]?.split('/')[0] ?? 'asset'
    const verbs={asset:['GET','DELETE'],bytes:['GET','HEAD'],reference:['POST'],verify:['POST'],
      policy:['PATCH'],reindex:['POST'],decoded:['GET'],parts:['GET'],manifest:['GET'],versions:['GET','POST']}
    if (!verbs[route].includes(method)) return null
    allowed=['version','revision']
    if (m[3]!==undefined) {
      target.index=Number(m[3])
      if (target.index>=65536) return null
    }
    for (const key of allowed) {
      const value=url.searchParams.get(key)
      if (value===null && route!=='decoded') continue
      if (!/^[1-9]\d{0,11}$/.test(value)) return null
      target[key]=Number(value)
    }
  }
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length!==1) return null
  }
  return Object.freeze(target)
}

// Stop an in-flight read if CORAL membership or the permitted purpose changes.
// Never pre-read large responses into a Worker buffer.
function guarded(body,authorized) {
  if (!body) return null
  const reader=body.getReader()
  return new ReadableStream({
    async pull(controller) {
      try {
        const {done,value}=await reader.read()
        if (!await authorized()) throw Error('access_revoked')
        if (done) controller.close()
        else controller.enqueue(value)
      } catch {
        await reader.cancel().catch(()=>{})
        controller.error(Error('stream_interrupted'))
      }
    },
    cancel(reason) { return reader.cancel(reason) }
  },{highWaterMark:0})
}
function copy(from,names) {
  const h=new Headers()
  for (const name of names) if (from.has(name)) h.set(name,from.get(name))
  return h
}
async function relay({request,env,target,scope,current,credentialFor,upstream,send,url}) {
  const binding=await credentialFor(scope,env)
  if (!matches(binding,scope) || typeof binding.token!=='string' || !/^[!-~]{32,512}$/.test(binding.token)) return forbidden()
  const {method,path}=target
  const body=['POST','PATCH'].includes(method) ? request.body : null
  const upload=method==='POST' && (path==='/v1/assets'||path.endsWith('/versions'))
  const names=upload ? ['x-bv-name','x-bv-policy','x-bv-codec','idempotency-key'] :
    path.endsWith('/reference') ? ['idempotency-key'] : path.endsWith('/bytes') ? ['range'] : []
  const headers=copy(request.headers,names)
  headers.set('authorization','Bearer '+binding.token)
  headers.set('accept-encoding','identity')
  if (body) headers.set('content-type',upload?'application/octet-stream':'application/json')
  if (!await current()) return forbidden()
  const outbound=new Request(upstream+path+url.search,{
    method,body:guarded(body,current),headers,redirect:'manual',signal:request.signal,duplex:'half',cache:'no-store'
  })
  const source=await send(outbound)
  const lostRange=headers.has('range') && source.ok &&
    (source.status!==206 || !/^bytes \d+-\d+\/\d+$/.test(source.headers.get('content-range')))
  if (lostRange || (source.status>=300 && source.status<400) || source.redirected || source.headers.has('content-encoding')) {
    await source.body?.cancel()
    return badGateway()
  }
  if (!await current()) {
    await source.body?.cancel()
    return forbidden()
  }
  const safe=copy(source.headers,['content-type','content-length','content-range','accept-ranges','retry-after'])
  for (const [key,value] of Object.entries(security)) safe.set(key,value)
  return new Response(guarded(source.body,current),{status:source.status,headers:safe})
}

const metaKeys=['workspace','principal','assetId','index','version','revision','scope','snapshot','key','stored','length','codec','checksum','sha256']
async function privateFrame({scope,target,env,current,resolveFrame,request}) {
  if (!resolveFrame || !env.PRIVATE_FRAMES || !env.BV_DECODER) return fail(404,'not_found')
  const frame=Object.freeze({...await resolveFrame(scope,target,env)})
  if (!matches(frame,scope) || ['assetId','version','revision','index'].some(key=>frame[key]!==target[key])) return forbidden()
  if (![frame.scope,frame.snapshot,frame.key].every(opaque) || !validFrame(frame) ||
      !Number.isSafeInteger(frame.stored) || frame.stored<=0 || frame.stored>maxStored ||
      (frame.codec==='identity' && frame.stored!==frame.length) ||
      ['base','dictionary','encryption'].some(k=>k in frame)) return fail(422,'invalid_frame')
  const active=async()=>{
    if (!await current()) return false
    const now=await resolveFrame(scope,target,env)
    return now && metaKeys.every(k=>frame[k]===now[k])
  }
  if (!await current()) return forbidden()
  const key='bv/v1/'+frame.scope+'/'+frame.snapshot+'/objects/'+frame.key
  const object=await env.PRIVATE_FRAMES.get(key)
  if (!object?.body || object.size!==frame.stored) {
    await object?.body?.cancel()
    return fail(502,'missing_object')
  }
  const encoded=await checkedBytes(object.body,frame.stored,frame.checksum)
  if (!await active()) return forbidden()
  const decoder=env.BV_DECODER.getByName('bv-v1-'+frame.scope)
  const response=await decoder.fetch(new Request('http://decoder/decode',{
    method:'POST',headers:frameHeaders(frame),body:encoded,redirect:'manual',signal:request.signal
  }))
  if (response.status!==200 || response.headers.has('content-encoding')) {
    await response.body?.cancel()
    return fail(502,'decode_failed')
  }
  const bytes=await checkedBytes(response.body,frame.length,frame.sha256)
  if (!await active()) return forbidden()
  return new Response(bytes,{headers:{...security,'content-type':'application/octet-stream'}})
}

/** Build a same-origin gateway. Authorization and key resolution always come from the host. */
export function createBrineVaultWorker({origin,upstream,allowedHosts,authorize,credentialFor,resolveFrame,fetchUpstream}) {
  originOnly(origin)
  const external=originOnly(upstream)
  if (!Array.isArray(allowedHosts) || !allowedHosts.includes(external.host) || origin===upstream) {
    throw Error('upstream_not_allowed')
  }
  if (typeof authorize!=='function' || typeof credentialFor!=='function') throw Error('missing_authority')
  const send=fetchUpstream ?? (request=>fetch(request))
  return {
    async fetch(request,env) {
      try {
        const url=new URL(request.url)
        const from=request.headers.get('origin')
        const site=request.headers.get('sec-fetch-site')
        if (url.origin!==origin || (from!==null && from!==origin) ||
            (site && site!=='same-origin' && site!=='none') ||
            (!['GET','HEAD'].includes(request.method) && from!==origin)) return forbidden()
        const target=operation(url,request.method)
        if (!target) return fail(404,'not_found')
        const identity=await authorize(request,env,target)
        if (!identity || !identifier(identity.workspace) || !identifier(identity.principal)) return forbidden()
        const scope=Object.freeze({workspace:identity.workspace,principal:identity.principal})
        const current=async()=>!request.signal.aborted && matches(await authorize(request,env,target),scope)
        const args={request,env,target,scope,current,credentialFor,resolveFrame,upstream,send,url}
        if (target.path.includes('/decoded/')) return await privateFrame(args)
        return await relay(args)
      } catch { return badGateway() }
    }
  }
}
