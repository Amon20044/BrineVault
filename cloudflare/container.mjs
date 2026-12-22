import { checkedBytes, fail, frameHeaders, maxStored, security, validFrame } from './frame.mjs'

/** Internal Durable Object dispatch only. The VM gets no R2 keys or caller credentials. */
export async function dispatchDecoder(vm, request) {
  const url = new URL(request.url)
  if (url.pathname !== '/decode' || request.method !== 'POST' || url.search) return fail(404,'not_found')
  if (!vm) return fail(503,'decoder_unavailable')
  const get = name => request.headers.get('x-bv-'+name)
  const frame = {codec:get('codec'), length:Number(get('length')), sha256:get('sha256'), checksum:get('checksum')}
  if (!validFrame(frame) || String(frame.length) !== get('length') || request.headers.has('content-encoding')) {
    return fail(400,'invalid_frame')
  }
  let bytes
  try {
    const raw = frame.codec === 'identity'
    bytes = await checkedBytes(request.body,raw ? frame.length : maxStored,frame.checksum,raw)
  } catch { return fail(422,'integrity') }
  try {
    if (!vm.running) vm.start({enableInternet:false,env:{BV_MODE:'decoder'}})
    await vm.setInactivityTimeout(60_000)
    const port = vm.getTcpPort(8080)
    for (let i=0;i<20;i++) {
      request.signal.throwIfAborted()
      const probe = await port.fetch('http://decoder/healthz',{
        redirect:'manual',signal:AbortSignal.timeout(1000)
      }).catch(()=>null)
      await probe?.body?.cancel()
      if (probe?.ok) {
        const decoded = await port.fetch('http://decoder/decode',{
          method:'POST',body:bytes,headers:frameHeaders(frame),
          redirect:'manual',signal:AbortSignal.timeout(15_000)
        })
        if (decoded.status !== 200 || decoded.headers.has('content-encoding')) {
          await decoded.body?.cancel()
          return fail(502,'decode_failed')
        }
        const output = await checkedBytes(decoded.body,frame.length,frame.sha256)
        return new Response(output,{headers:{...security,'content-type':'application/octet-stream'}})
      }
      await new Promise(resolve=>setTimeout(resolve,250))
    }
  } catch { return fail(502,'decode_failed') }
  return fail(503,'decoder_unavailable')
}
