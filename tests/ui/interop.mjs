// Start node scripts/native-interop.mjs --browser first.
const space='BrineVault verification'
const exists=(await listTaskSpaces()).some(s=>s.name===space)
const task=exists?await useTaskSpace(space):await createTaskSpace(space)
const page=exists?task.page('p2'):await task.newPage()
await page.goto('http://127.0.0.1:8790/')
const report=await page.evaluate(async()=>{
  const {BrineVault}=await import('/sdk/index.mjs')
  const client=new BrineVault({baseUrl:location.origin,token:'fixture'})
  const status=await client.status('asset')
  const bytes=new Uint8Array(status.size)
  let offset=0
  const counts={wasm:0,identity:0}
  await client.restore('asset',new WritableStream({
    write(b){bytes.set(b,offset);offset+=b.byteLength}
  }),{onProgress:({decoder})=>counts[decoder]++})
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  client.logout()
  return {counts,offset,exact:Uint8Array.from(new Uint8Array(hash)).toHex()===status.sha256}
})
if(!report.exact||report.offset!==6015604||report.counts.wasm!==1000||report.counts.identity!==1000) throw Error('reader_mismatch')
console.log(report)
