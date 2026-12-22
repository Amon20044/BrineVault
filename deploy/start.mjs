import { decoderServer } from '../src/decoder.mjs'
import { serve } from '../src/server.mjs'

const host='0.0.0.0',port=8080
if(process.env.BV_MODE==='decoder') {
  decoderServer().listen(port,host)
} else {
  const {BV_ORIGIN:origin,BV_TOKEN:token,BV_WORKSPACE:workspace='coral',BV_PRINCIPAL:principal='owner'}=process.env
  const live=await serve({dir:'/data',host,port,origin,workers:Number(process.env.BV_WORKERS??2),
    queueLimit:Number(process.env.BV_QUEUE_LIMIT??48),credentials:[{token,workspace,principal}]})
  process.once('SIGTERM',()=>live.close())
}
