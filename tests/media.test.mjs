import test from 'node:test'
import assert from 'node:assert/strict'
import {mediaSource, openMedia} from '../packages/sdk/media.mjs'
import {ffmpegPreview} from '../tools/ffmpeg.mjs'

function setup({decodable=true}={}) {
  const a={id:'one',size:8,version:1,revision:1,workspace:'coral',sha256:'a'.repeat(64),policy:{processing:'local'}}
  const ranges=[]
  let disposed=false,closed=0,allowed=true
  const client={
    status:async()=>({...a}),
    range(id,start,end,{expected,signal}){
      assert.equal(expected.revision,1)
      signal.throwIfAborted()
      ranges.push([start,end])
      return new Blob([new Uint8Array(end-start+1)]).stream()
    }
  }
  const source=mediaSource(client,a,{authorize:async()=>allowed})
  const lib={
    MP4:'mp4',HLS:'hls',
    CustomSource:class {constructor(opts){Object.assign(this,opts)}},
    Input:class {
      constructor({source,formats}){this.file=source;assert.deepEqual(formats,['mp4'])}
      async getPrimaryVideoTrack(){
        assert.equal(this.file.getSize(),8)
        const stream=await this.file.read(2,8)
        assert.equal((await new Response(stream).arrayBuffer()).byteLength,6)
        return {canDecode:async()=>decodable,getCodec:async()=>'avc'}
      }
      async getPrimaryAudioTrack(){return null}
      dispose(){disposed=true;this.file.dispose()}
    },
    VideoSampleSink:class {async *samples(){yield {close(){closed++}}}}
  }
  return {a,lib,ranges,source,info:()=>({disposed,closed}),revoke:()=>{allowed=false}}
}
test('media uses an inclusive range for the exclusive end and closes borrowed samples',async()=>{
  const t=setup()
  const media=await openMedia(t.source,t.lib)
  assert.deepEqual(await media.inspect(),{video:{codec:'avc',decodable:true},audio:null})
  assert.deepEqual(t.ranges,[[2,7]])
  for await(const sample of media.samples('video',{start:0,end:1})){assert.ok(sample);break}
  media.close()
  assert.deepEqual(t.info(),{disposed:true,closed:1})
  await assert.rejects(media.inspect())
})
test('media cache cannot grant new reads after revision or access changes',async()=>{
  const t=setup()
  const media=await openMedia(t.source,t.lib)
  await media.inspect()
  t.a.revision++
  await assert.rejects(media.inspect(),{code:'stale_version'})
  t.a.revision--
  t.revoke()
  await assert.rejects(t.source.range(0,1),{code:'forbidden'})
  media.close()
})
test('no implicit server fallback, unsafe offsets, playlists or unapproved FFmpeg',async()=>{
  const t=setup({decodable:false})
  const media=await openMedia(t.source,t.lib)
  await assert.rejects(media.samples('video',{start:0,end:1}).next(),{code:'decoder_unavailable'})
  await assert.rejects(t.source.range(-1,1),{code:'invalid_range'})
  await assert.rejects(ffmpegPreview(t.source,{authorize:async()=>true}),{code:'self_hosted_required'})
  await assert.rejects(ffmpegPreview(t.source,{}),{code:'forbidden'})
  media.close()
})

test('audio checks processing, bounded durations, resampling and channel limits before Docker',async()=>{
  const {ffmpegAudio}=await import('../tools/ffmpeg.mjs')
  const {source}=setup()
  for(const bad of [{rate:0},{rate:'48000'},{channels:3},{duration:0},{duration:601},{duration:Infinity},{at:-1}])
    await assert.rejects(ffmpegAudio(source,bad).next(),{code:'invalid_audio_options'})
  await assert.rejects(ffmpegAudio(source,{authorize:()=>true}).next(),{code:'self_hosted_required'})
})
