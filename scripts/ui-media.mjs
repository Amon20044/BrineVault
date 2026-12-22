// Isolated browser test only. A fresh demo session and three exact local assets.
import {createServer} from 'node:http'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import assert from 'node:assert/strict'
import {createService} from '../src/server.mjs'

const home=resolve(process.env.BV_MEDIABUNNY_PATH||'node_modules/mediabunny')
assert.equal(JSON.parse(readFileSync(join(home,'package.json'))).version,'1.66.8')
const allow=new Map([
  ['/fixture.webm',['video/webm',readFileSync('fixtures/media/signal.webm')]],
  ['/sdk/media.mjs',['text/javascript',readFileSync('packages/sdk/media.mjs')]],
  ['/bunny.mjs',['text/javascript',readFileSync(join(home,'dist/bundles/mediabunny.mjs'))]]
])
const dir=mkdtempSync(join(tmpdir(),'bv-browser-media-'))
const service=createService({dir,demo:true,workers:2})
const base='http://127.0.0.1:8789'
const server=createServer(async(req,res)=>{
  try{
    if(req.headers.host!=='127.0.0.1:8789'||req.url.startsWith('//')||req.headers['sec-fetch-site']==='cross-site'||
      (req.headers.origin&&req.headers.origin!==base)){res.writeHead(403).end();return}
    if(allow.has(req.url)&&req.method==='GET'){
      const [type,data]=allow.get(req.url)
      res.writeHead(200,{'content-type':type,'cache-control':'no-store','cross-origin-resource-policy':'same-origin'}).end(data)
      return
    }
    const body=['PATCH','POST'].includes(req.method)?Readable.toWeb(req):undefined
    const reply=await service.fetch(new Request(base+req.url,{method:req.method,body,duplex:'half',headers:req.headers}))
    res.writeHead(reply.status,Object.fromEntries(reply.headers))
    if(reply.body) await pipeline(Readable.fromWeb(reply.body),res)
    else res.end()
  }catch{res.destroy()}
})
server.listen(8789,'127.0.0.1',()=>console.log('Media fixture ready',base))
await new Promise(done=>{process.once('SIGTERM',done);process.once('SIGINT',done)})
server.closeAllConnections()
server.close()
await service.close()
rmSync(dir,{recursive:true,force:true})
