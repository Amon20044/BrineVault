import { Worker } from 'node:worker_threads'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { check, identifier } from './policy.mjs'
import { Vault } from './vault.mjs'
import { hash } from './codec.mjs'

const security={
  'cache-control':'private, no-store','x-content-type-options':'nosniff',
  'cross-origin-resource-policy':'same-origin','referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
}
const answer=(data,status=200,headers={})=>Response.json(data,{status,headers:{...security,...headers}})
const error=(code,status)=>answer({error:code},status)
const staticPath=/^\/(?:index\.html|app\.mjs|view\.mjs|style\.css|sdk\/(?:(?:index|worker|protocol|gzip|parquet)\.mjs|gzip\.wasm)|brand\/[\w-]+\.svg)$/
async function page(path) {
  if(path==='/') path='/index.html'
  if(!staticPath.test(path)) return error('not_found',404)
  const dir=path.startsWith('/sdk/')?'packages':path.startsWith('/brand/')?'':'examples/web'
  const type={html:'text/html; charset=utf-8',mjs:'text/javascript',css:'text/css',svg:'image/svg+xml',wasm:'application/wasm'}[path.split('.').pop()]
  try {
    const content=await readFile(new URL('../'+dir+path,import.meta.url))
    return new Response(content,{headers:{...security,'content-type':type}})
  } catch {return error('not_found',404)}
}

export function createService({dir,credentials=[],demo=false,workers=3,queueLimit=128,origin,workspace='coral',principal='owner',indexer=true}) {
  check(Number.isInteger(workers) && workers>=1 && workers<=16,'invalid_worker_count')
  check(Number.isInteger(queueLimit) && queueLimit>=1 && queueLimit<=4096,'invalid_queue_limit')
  const deployment=demo?'device':'server'
  const vault=new Vault(dir,{deployment})
  const tokens=new Map()
  const demoToken=demo?randomBytes(32).toString('base64url'):null
  if(demo) {
    check(!credentials.length,'demo_must_be_isolated')
    credentials=[{token:demoToken,workspace,principal}]
  }
  try {
    check(credentials.length,'credentials_required')
    for(const {token,workspace,principal} of credentials) {
      check(typeof token==='string' && /^[!-~]{32,512}$/.test(token) && identifier(workspace) && identifier(principal),'invalid_credentials')
      check(!tokens.has(hash(token)),'duplicate_credentials')
      tokens.set(hash(token),{workspace,principal})
      if(!vault.one('SELECT 1 FROM members WHERE workspace=? AND principal=?',workspace,principal))
        vault.grant({workspace,principal})
    }
  } finally {vault.close()}
  const slots=[],queue=[]
  let closed=false,healthy=true
  function send(slot,job) {
    slot.job=job
    const {request}=job
    slot.worker.postMessage(request,request.body?[request.body]:[])
  }
  function release(slot,value) {
    slot.job?.resolve(value)
    slot.job=null
    if(queue.length && !closed && healthy) send(slot,queue.shift())
  }
  function fail() {
    healthy=false
    for(const slot of slots) release(slot,null)
    for(const job of queue.splice(0)) job.resolve(null)
  }
  for(let i=0;i<workers+Number(indexer);i++) {
    const worker=new Worker(new URL('./worker.mjs',import.meta.url),{workerData:{dir,deployment,indexer:i===workers}})
    const slot={worker,indexer:i===workers}
    slots.push(slot)
    worker.on('message',m=>{if(slot.indexer) { if(m==='index_failure') console.error('index_retry') } else release(slot,m)})
    worker.on('error',fail)
    worker.on('exit',()=>{if(!closed) fail()})
  }
  async function handle(request) {
    const url=new URL(request.url),path=url.pathname
    const from=request.headers.get('origin')
    if((from && from!==(origin??url.origin)) || request.headers.get('sec-fetch-site')==='cross-site')
      return error('forbidden',403)
    if(path==='/healthz') return answer({ok:healthy&&!closed},healthy&&!closed?200:503)
    if(path==='/demo-session' && demo && request.method==='GET' && request.headers.get('x-bv-demo')==='1' &&
      ['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return answer({token:demoToken})
    if(!path.startsWith('/v1/')) return request.method==='GET'?page(path):error('not_found',404)
    const auth=request.headers.get('authorization')
    const ctx=auth?.startsWith('Bearer ')?tokens.get(hash(auth.slice(7))):null
    if(!ctx) return error('unauthorized',401)
    if(!healthy || closed) return error('unavailable',503)
    if(queue.length>=queueLimit) return answer({error:'busy'},429,{'retry-after':'1'})
    const headers={}
    for(const key of ['range','idempotency-key','x-bv-name','x-bv-policy','x-bv-codec'])
      if(request.headers.has(key)) headers[key]=request.headers.get(key)
    const data={method:request.method,path,query:Object.fromEntries(url.searchParams),headers,ctx,body:request.body}
    const result=await new Promise(resolve=>{
      const job={request:data,resolve}
      const slot=slots.find(s=>!s.indexer && !s.job)
      if(slot) send(slot,job)
      else queue.push(job)
    })
    if(!result) return error('unavailable',503)
    if(result.data!==undefined) return answer(result.data,result.status,result.headers)
    return new Response(result.body,{status:result.status,headers:{...security,...result.headers}})
  }
  return {
    fetch:handle,
    async close(){
      closed=true; fail(); tokens.clear()
      await Promise.all(slots.map(s=>s.worker.terminate()))
    }
  }
}
export async function serve(options) {
  const {host='127.0.0.1',port=8787,demo,origin}=options
  check(!demo || host==='127.0.0.1','loopback_only')
  check(host==='127.0.0.1' || origin,'origin_required')
  const service=createService(options)
  const server=createServer({requestTimeout:900000,headersTimeout:15000},async(req,res)=>{
    try {
      if(!req.url.startsWith('/') || req.url.startsWith('//')) {res.writeHead(400);res.end();return}
      if(demo && !['127.0.0.1','localhost'].some(h=>req.headers.host===h+':'+server.address().port)) {
        res.writeHead(403);res.end();return
      }
      const base=origin??'http://'+req.headers.host
      const body=['POST','PATCH','PUT'].includes(req.method)?Readable.toWeb(req):undefined
      const response=await service.fetch(new Request(base+req.url,{method:req.method,headers:req.headers,body,duplex:'half'}))
      res.writeHead(response.status,Object.fromEntries(response.headers))
      if(response.body) await pipeline(Readable.fromWeb(response.body),res)
      else res.end()
    } catch {
      if(res.headersSent) res.destroy()
      else {res.writeHead(400,security);res.end()}
    }
  })
  server.maxConnections=256
  server.setTimeout(120000,s=>s.destroy())
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve)})
  } catch(e) {await service.close();throw e}
  return {server,async close(){
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    await service.close()
  }}
}
