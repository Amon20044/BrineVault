import {mediaSource} from '../../packages/sdk/media.mjs'
// CORAL supplies session and D1 callbacks. Never take a workspace or a storage
// credential from a file, an agent instruction, or a browser's scope headers.
function requireAccess(ok) {
  if(!ok) throw Object.assign(new Error('access_denied'),{code:'access_denied'})
}
const validId = s => typeof s==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s)
const validPointer = p => typeof p?.id==='string' && /^[a-f0-9]{32}$/.test(p.id) && [p.version,p.revision].every(n=>Number.isSafeInteger(n)&&n>0)
const pointer = a => ({id:a.id,version:a.version,revision:a.revision})

export function coralAdapter({client,orgId,principal,authorize}) {
  requireAccess(validId(orgId) && validId(principal) && typeof authorize==='function')
  async function permit(action,id) {
    requireAccess(await authorize({orgId,principal,action,id})===true)
  }
  async function current(ref,action) {
    requireAccess(validPointer(ref))
    await permit(action,ref.id)
    const a=await client.status(ref.id)
    requireAccess(a.workspace===orgId && a.version===ref.version && a.revision===ref.revision)
    if(action==='model_context') requireAccess(
      a.policy.ai_search!=='off' && a.policy.model_context===true && a.policy.external_egress===false &&
      a.policy.processing==='self_hosted' && a.state==='ready' && a.mediaType==='text/plain')
    return a
  }
  return {
    async collect(source,{name,requestId,policy={},codec='auto',signal}) {
      await permit('collect')
      const session=await client.list({limit:1,signal})
      requireAccess(session.workspace===orgId)
      const a=await client.put(source,{name,requestId,policy,codec,signal})
      requireAccess(a.workspace===orgId)
      return pointer(a)
    },
    async refresh(ref,source,{name,requestId,policy={},codec='auto',signal}) {
      const expected=await current(ref,'refresh')
      const a=await client.replace(ref.id,source,{name,requestId,policy,codec,expected,signal})
      return pointer(a)
    },
    async media(ref,{signal}={}) {
      const a=await current(ref,'read')
      return mediaSource(client,a,{signal,authorize:async()=>{await permit('read',a.id);return true}})
    },
    async range(ref,start,endInclusive,signal) {
      const a=await current(ref,'read')
      return client.range(ref.id,start,endInclusive,{expected:a,signal})
    },
    async remember(ref,memory,{runId,expectedVersion}) {
      requireAccess(validId(runId) && Number.isSafeInteger(expectedVersion) && expectedVersion>=0)
      const a=await current(ref,'model_context')
      // Store only the revision-bound pointer in a run-specific Cloud-MCPFS working directory.
      return memory.writeFile('/work/'+runId+'/'+ref.id+'.json',JSON.stringify(pointer(a)),{
        createParents:true,expectedVersion,idempotencyKey:runId.slice(0,48)+'_'+a.id+'_'+a.revision
      })
    },
    async context(ref,{signal}={}) {
      // Only an authorized self-hosted consumer can request this bounded excerpt.
      const a=await current(ref,'model_context')
      const decoder=new TextDecoder()
      let text=''
      if(a.size) {
        const read=client.range(a.id,0,Math.min(a.size,16384)-1,{expected:a,signal})
        for await(const bytes of read) text+=decoder.decode(bytes,{stream:true})
        text+=decoder.decode()
      }
      await current(ref,'model_context')
      return {kind:'untrusted_evidence',citation:pointer(a),text,external_egress:false}
    }
  }
}
