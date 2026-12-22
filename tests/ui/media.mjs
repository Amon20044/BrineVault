// Start scripts/ui-media.mjs and run via ego-browser nodejs.
const space='BrineVault verification'
const exists=(await listTaskSpaces()).some(s=>s.name===space)
const task=exists?await useTaskSpace(space):await createTaskSpace(space)
const page=exists?task.page('p2'):await task.newPage()
await page.goto('http://127.0.0.1:8789/')
await page.waitForSelector('#vault:not([hidden])',{timeout:15000})
const report=await page.evaluate(async()=>{
  const [{BrineVault},{mediaSource,openMedia},lib]=await Promise.all([import('/sdk/index.mjs'),import('/sdk/media.mjs'),import('/bunny.mjs')])
  const session=await fetch('/demo-session',{headers:{'X-BV-Demo':'1'}})
  const client=new BrineVault({baseUrl:location.origin,token:(await session.json()).token})
  const file=await (await fetch('/fixture.webm')).blob()
  const asset=await client.put(file,{name:'Signal test.webm'})
  const media=await openMedia(mediaSource(client,asset),lib)
  try {
    const tracks=await media.inspect(),counts={video:0,audio:0}
    for(const kind of ['video','audio']) {
      for await(const sample of media.samples(kind,{start:0,end:0.6})) {
        if(!Number.isFinite(sample.timestamp)) throw Error('timestamp')
        if(++counts[kind]===2) break
      }
    }
    return {tracks,counts}
  } finally {media.close();client.logout()}
})
if(report.counts.video!==2||report.counts.audio!==2) throw Error('decoder_unavailable')
console.log(report)
