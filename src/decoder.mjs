// Private, stateless frame decoder. Reachable only via its trusted Worker binding.
import { createServer } from 'node:http'
import { NativeEngine } from './engine.mjs'
import { check } from './policy.mjs'
import { FRAME } from './codec.mjs'

export function decoderServer({engine=new NativeEngine()}={}) {
  let busy=false
  const server=createServer({requestTimeout:15000},async(req,res)=>{
    res.setHeader('cache-control','no-store')
    if(req.url==='/healthz' && req.method==='GET') {res.end('ok');return}
    if(req.url!=='/decode' || req.method!=='POST') {res.writeHead(404);res.end();return}
    if(busy) {res.writeHead(429,{'retry-after':'1'});res.end();return}
    busy=true
    try {
      const codec=req.headers['x-bv-codec'], length=Number(req.headers['x-bv-length'])
      const checksum=req.headers['x-bv-checksum'],sha256=req.headers['x-bv-sha256']
      check(['identity','gzip'].includes(codec) && Number.isSafeInteger(length) && length>=1 && length<=FRAME &&
        [checksum,sha256].every(s=>/^[a-f0-9]{64}$/.test(s)))
      const chunks=[]
      let stored=0
      for await(const chunk of req){
        stored+=chunk.length
        check(stored<=FRAME+65536,'too_large',413)
        chunks.push(chunk)
      }
      check(stored>0)
      const bytes=await engine.decode(Buffer.concat(chunks),{length,stored,codec,sha256,checksum})
      res.writeHead(200,{'content-type':'application/octet-stream','content-length':length})
      res.end(bytes)
    } catch(e) {res.writeHead(e.status??422);res.end()}
    finally {busy=false}
  })
  server.on('close',()=>engine.close())
  server.maxConnections=16
  return server
}
