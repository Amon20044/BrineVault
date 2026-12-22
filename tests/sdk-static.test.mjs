import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './helpers.mjs'
import { createService } from '../src/server.mjs'

test('SDK C02 application, module worker and assets are served from the allowed origin', async t => {
  const {dir,track}=setup(t)
  const service=createService({dir,demo:true,workers:1,indexer:false})
  track(service)
  const get = (path,headers={}) => service.fetch(new Request('http://127.0.0.1:8787'+path,{headers}))
  const page = await get('/')
  assert.equal(page.status,200)
  const csp = page.headers.get('content-security-policy')
  for(const directive of ['script-src','style-src','worker-src','connect-src']) {
    assert.ok(csp.includes(directive+" 'self'"))
  }
  assert.ok(!csp.includes('unsafe-inline'))
  assert.ok(csp.includes("'wasm-unsafe-eval'"))
  const html = await page.text()
  assert.ok(html.includes('id="vault" hidden'))
  assert.doesNotMatch(html,/<script[^>]*>[^<]+<\/script>/)
  for(const [path,mime] of Object.entries({
    '/app.mjs':'text/javascript','/view.mjs':'text/javascript','/style.css':'text/css',
    '/sdk/gzip.mjs':'text/javascript','/sdk/gzip.wasm':'application/wasm',
    '/sdk/index.mjs':'text/javascript','/sdk/worker.mjs':'text/javascript','/sdk/protocol.mjs':'text/javascript',
    '/brand/icon.svg':'image/svg+xml','/brand/vault.svg':'image/svg+xml','/brand/wordmark.svg':'image/svg+xml'
  })) {
    const result = await get(path)
    assert.equal(result.status,200,path)
    assert.ok(result.headers.get('content-type').startsWith(mime),path)
    assert.match(result.headers.get('cache-control'),/no-store/)
  }
  assert.equal((await get('/src/worker.mjs')).status,404)
  assert.equal((await get('/demo-session')).status,404)
  assert.equal((await get('/demo-session',{'X-BV-Demo':'1',origin:'https://foreign.invalid'})).status,403)
  assert.equal((await get('/demo-session',{'X-BV-Demo':'1'})).status,200)
})

test('early service shutdown releases booting workers before vault cleanup',async t=>{
  const {dir,track}=setup(t)
  for(let i=0;i<5;i++) track(createService({dir,demo:true,workers:1,indexer:false}))
})
