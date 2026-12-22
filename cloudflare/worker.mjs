// Example Worker entry. The private CORAL service must authenticate its own sessions.
import { DurableObject } from 'cloudflare:workers'
import { dispatchDecoder } from './container.mjs'
import { createBrineVaultWorker } from './index.mjs'

export class BrineVaultDecoder extends DurableObject {
  async fetch(request) {
    return dispatchDecoder(this.ctx.container,request)
  }
}

export default {
  async fetch(request,env) {
    const gateway=createBrineVaultWorker({
      origin:env.CORAL_ORIGIN,
      upstream:env.BV_UPSTREAM,
      allowedHosts:[env.BV_ALLOWED_HOST],
      authorize(req,bindings,target) {
        // This RPC goes only to the app's configured private auth service. It
        // must revalidate the session, membership, resource and permitted use.
        return bindings.CORAL_AUTH.authorize({
          session:req.headers.get('authorization'),
          cookie:req.headers.get('cookie'),
          target
        })
      },
      credentialFor(scope,bindings) {
        return bindings.CORAL_AUTH.credentialFor(scope)
      },
      resolveFrame(scope,target,bindings) {
        return bindings.CORAL_AUTH.resolveFrame(scope,target)
      }
    })
    return gateway.fetch(request,env)
  }
}
