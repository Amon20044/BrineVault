import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import {serve} from '../src/server.mjs'
import {BrineVault} from '../packages/sdk/index.mjs'
import {openMedia} from '../packages/sdk/media.mjs'
import {coralAdapter} from '../examples/coral/adapter.mjs'
import {ffmpegPreview,ffmpegAudio} from '../tools/ffmpeg.mjs'
const home=resolve(process.env.BV_MEDIABUNNY_PATH||'node_modules/mediabunny')
assert.equal(JSON.parse(readFileSync(join(home,'package.json'))).version,'1.66.8')
const bunny=await import(pathToFileURL(join(home,'dist/modules/src/index.js')))
const dir=mkdtempSync(join(tmpdir(),'bv-media-'))
const token=randomBytes(32).toString('hex')
const service=await serve({dir,port:0,credentials:[{token,workspace:'coral',principal:'editor'}]})
try {
  const client=new BrineVault({baseUrl:'http://127.0.0.1:'+service.server.address().port,token})
  let allow=true
  const app=coralAdapter({client,orgId:'coral',principal:'editor',authorize:async()=>allow})
  for(const [ext,video,audio] of [['webm','vp9','opus'],['mp4','avc','aac']]) {
    const bytes=readFileSync('fixtures/media/signal.'+ext)
    const ref=await app.collect(bytes,{name:'signal.'+ext,policy:{processing:'self_hosted'}})
    const source=await app.media(ref)
    const opened=await openMedia(source,bunny)
    try {
      const tracks=await opened.inspect()
      assert.equal(tracks.video.codec,video)
      assert.equal(tracks.audio.codec,audio)
      for(const kind of ['video','audio']) {
        const preview=await ffmpegPreview(source,{kind,at:0.25,authorize:async()=>allow})
        assert.equal(preview.bytes.length,kind==='video'?172800:32000)
        assert.ok(preview.bytes.some(v=>v!==0))
      }
      allow=false
      await assert.rejects(opened.inspect(),{code:'access_denied'})
      allow=true
      assert.deepEqual(Buffer.concat(await Array.fromAsync(client.stream(ref.id))),bytes)
      console.log('PASS',ext,video,audio,'Mediabunny tracks, FFmpeg RGB and PCM, revocation and exact restore')
    } finally {opened.close()}
  }
  for(const [ext,codec] of [['flac','flac'],['mp3','mp3']]) {
    const original=readFileSync('fixtures/media/tone.'+ext)
    const ref=await app.collect(original,{name:'tone.'+ext,policy:{processing:'self_hosted'}})
    const source=await app.media(ref)
    const media=await openMedia(source,bunny)
    try {
      const info=await media.inspect()
      assert.equal(info.audio.codec,codec)
      assert.equal(info.video,null)
    } finally {media.close()}
    for(const [rate,channels] of [[16000,1],[48000,2]]){
      let frames=0,peak=0
      for await(const p of ffmpegAudio(source,{authorize:()=>allow,at:0.125,duration:1.5,rate,channels})){
        assert.equal(p.frameOffset,frames)
        assert.equal(p.bytes.length,p.frames*2*channels)
        assert.ok(p.peak<=1 && p.rms<=p.peak)
        frames+=p.frames
        peak=Math.max(peak,p.peak)
      }
      assert.equal(frames,1.5*rate)
      assert.ok(peak>0.01)
    }
    const stream=ffmpegAudio(source,{authorize:()=>allow,duration:1.5,rate:48000,channels:2})
    assert.ok((await stream.next()).value.frames>0)
    allow=false
    await assert.rejects(stream.next())
    allow=true
    assert.deepEqual(Buffer.concat(await Array.fromAsync(client.stream(ref.id))),original)
    console.log('PASS',ext,'mono 16 kHz, stereo 48 kHz, aligned PCM, level metering, mid-stream revocation, exact original')
  }
  client.logout()
} finally {await service.close();rmSync(dir,{recursive:true,force:true})}
