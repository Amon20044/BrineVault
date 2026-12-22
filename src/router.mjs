import { Readable } from 'node:stream'
import { check, record, byteRange, VaultError } from './policy.mjs'

async function json(stream) {
  const chunks=[]
  let length=0
  for await(const chunk of stream??[]) {
    length+=chunk.length
    check(length<=8192,'too_large',413)
    chunks.push(chunk)
  }
  let data
  try { data=JSON.parse(Buffer.concat(chunks)) } catch {throw new VaultError('invalid_json')}
  check(record(data),'invalid_json')
  return data
}
const binary=(body,headers={},status=200)=>({body,status,headers:{'content-type':'application/octet-stream',...headers}})
const ok=data=>({data,status:200})
export async function route(v,{ctx,method,path,query,headers,body}) {
  const get=method==='GET',post=method==='POST'
  const requestId=headers['idempotency-key']
  const pin={}
  for(const key of ['version','revision']) if(query[key]!==undefined) {
    check(/^[1-9][0-9]{0,11}$/.test(query[key]),'invalid_pin')
    pin[key]=Number(query[key])
  }
  async function upload(replace) {
    let name,policy
    try {
      name=decodeURIComponent(headers['x-bv-name']??'')
      policy=JSON.parse(headers['x-bv-policy']??'{}')
    } catch {throw new VaultError('invalid_upload')}
    if(replace) check(pin.version && pin.revision,'pin_required')
    return ok(await v.put(ctx,body??[],{name,policy,requestId,codec:headers['x-bv-codec'],replace,expected:replace?pin:undefined}))
  }
  if(path==='/v1/assets') {
    if(get) return ok(v.list(ctx,{after:query.after,limit:Number(query.limit??50)}))
    if(post) return upload()
  }
  if(get && path==='/v1/search') return ok(v.search(ctx,query.q,query.kind))
  const match=/^\/v1\/assets\/([0-9a-f]{32})(?:\/(bytes|manifest|parts\/(?:0|[1-9]\d{0,4})|policy|reference|verify|reindex|versions))?$/.exec(path)
  check(match,'not_found',404)
  const [,id,op]=match
  if(op==='versions' && post) return upload(id)
  const a=v.status(ctx,id,pin)
  if(!op && get) return ok(a)
  if(!op && method==='DELETE') return ok(v.remove(ctx,id,a))
  if(op==='versions' && get) return ok({items:v.versions(ctx,id)})
  if(op==='manifest' && get) return ok(v.manifest(ctx,id,a))
  if(get && op?.startsWith('parts/')) return binary(v.part(ctx,id,Number(op.slice(6)),a))
  if(op==='verify' && post) return ok(await v.verify(ctx,id,a))
  if(op==='reindex' && post) return ok(v.update(ctx,id,{},a,'reindex'))
  if(op==='policy' && method==='PATCH') return ok(v.update(ctx,id,await json(body),a))
  if(op==='reference' && post) {
    const {policy,name}=await json(body)
    return ok(v.reference(ctx,id,{name,policy,requestId,expected:a}))
  }
  if(op==='bytes' && (get || method==='HEAD')) {
    const h={'accept-ranges':'bytes','content-type':a.mediaType,'content-security-policy':"default-src 'none'; sandbox"}
    let range
    try {range=byteRange(headers.range,a.size)} catch {
      return {status:416,headers:{...h,'content-range':'bytes */'+a.size},data:{error:'invalid_range'}}
    }
    h['content-length']=String(range?range.end-range.start+1:a.size)
    if(range) h['content-range']='bytes '+range.start+'-'+range.end+'/'+a.size
    return binary(get?Readable.toWeb(Readable.from(v.stream(ctx,id,{pin:a,range}),{highWaterMark:1})):null,h,range?206:200)
  }
  throw new VaultError('method_not_allowed',405)
}
