import { workerData, parentPort } from 'node:worker_threads'
import { Vault } from './vault.mjs'
import { route } from './router.mjs'
import { VaultError } from './policy.mjs'
const vault=new Vault(workerData.dir,{deployment:workerData.deployment})
if(workerData.indexer) {
  const tick=async()=>{
    let n=0
    try { n=await vault.drain(10) }
    catch { parentPort.postMessage('index_failure') }
    setTimeout(tick,n===10?5:300)
  }
  tick()
} else {
  parentPort.on('message',async request=>{
    try {
      const result=await route(vault,request)
      parentPort.postMessage(result,result.body instanceof ReadableStream?[result.body]:[])
    } catch(e) {
      const known=e instanceof VaultError
      const code=known?e.code:e.code==='ENOSPC'?'storage_full':'storage_error'
      parentPort.postMessage({status:known?e.status:503,data:{error:code}})
    } finally {
      if(request.body && !request.body.locked) await request.body.cancel().catch(()=>{})
    }
  })
}
