import {VaultError} from './protocol.mjs'

// Pin before any demuxer can ask for a range. The app may add its own ACL.
export function mediaSource(client,asset,{authorize,signal}={}) {
  const {id,size,workspace,version,revision,sha256}=asset
  const expected=Object.freeze({version,revision,sha256})
  if(!Number.isSafeInteger(size)||size<=0) throw new VaultError('invalid_size')
  async function check(sub) {
    const active=signal && sub ? AbortSignal.any([signal,sub]) : signal || sub
    active?.throwIfAborted()
    if(authorize && await authorize()!==true) throw new VaultError('forbidden',403)
    const a=await client.status(id,{signal:active})
    if(a.workspace!==workspace || a.version!==version || a.revision!==revision ||
      a.sha256!==sha256 || a.size!==size) throw new VaultError('stale_version',409)
    return a
  }
  return Object.freeze({size,check,async range(start,end,sub){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||end>=size)
      throw new VaultError('invalid_range',416)
    await check(sub)
    const active=signal && sub ? AbortSignal.any([signal,sub]) : signal || sub
    return client.range(id,start,end,{signal:active,expected})
  }})
}

// Borrow the caller's Mediabunny module. No dynamic CDN import or global registry.
export async function openMedia(source,lib,{signal,cacheBytes=2<<20}={}) {
  if(!Number.isSafeInteger(cacheBytes)||cacheBytes<0||cacheBytes>8<<20) throw new VaultError('invalid_cache_size')
  const cancel=new AbortController()
  const active=signal ? AbortSignal.any([cancel.signal,signal]) : cancel.signal
  await source.check(active)
  const formats=[lib.MP4,lib.QTFF,lib.WEBM,lib.MATROSKA,lib.MP3,lib.OGG,lib.WAVE,lib.FLAC,lib.ADTS,lib.MPEG_TS].filter(Boolean)
  const input=new lib.Input({formats,source:new lib.CustomSource({
    getSize:()=>source.size,
    read:(start,end)=>source.range(start,end-1,active),
    maxCacheSize:cacheBytes,prefetchProfile:'fileSystem',
    dispose:()=>cancel.abort()
  })})
  const close=()=>{active.removeEventListener('abort',close);cancel.abort();input.dispose()}
  active.addEventListener('abort',close,{once:true})
  async function describe(track) {
    return track ? {codec:await track.getCodec(),decodable:await track.canDecode()} : null
  }
  return {
    close,
    async inspect(){
      await source.check(active)
      const video=await describe(await input.getPrimaryVideoTrack())
      const audio=await describe(await input.getPrimaryAudioTrack())
      await source.check(active)
      return {video,audio}
    },
    // Only the current sample is borrowed. Breaking the loop releases it too.
    async *samples(kind,{start=0,end}={}) {
      if(!['video','audio'].includes(kind)||!Number.isFinite(start)||start<0||
        (end!==undefined&&(!Number.isFinite(end)||end<=start))) throw new VaultError('invalid_sample_range')
      await source.check(active)
      const video=kind==='video'
      const track=await (video?input.getPrimaryVideoTrack():input.getPrimaryAudioTrack())
      if(!track) throw new VaultError('track_missing')
      if(!await track.canDecode()) throw new VaultError('decoder_unavailable')
      const Sink=video?lib.VideoSampleSink:lib.AudioSampleSink
      for await(const sample of new Sink(track).samples(start,end)){
        try { await source.check(active); yield sample }
        finally { sample.close() }
      }
    }
  }
}
