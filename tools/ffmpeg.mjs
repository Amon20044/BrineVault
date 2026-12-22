import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {VaultError} from '../packages/sdk/protocol.mjs'

export const ffmpegImage='brinevault-ffmpeg:9.1'
const maxInput=128<<20
const frameSize=320*180*3

// Operator-only entry point. A browser cannot select a binary, image, protocol,
// file path, network address or filter expression. Never mount the Docker socket in a Worker.
async function* decoded(source,{authorize,kind='video',at=0,signal},duration=1,rate=16000,channels=1) {
  if(!['video','audio'].includes(kind)||!Number.isFinite(at)||at<0||at>86400) throw new VaultError('invalid_preview')
  if(!Number.isSafeInteger(source.size)||source.size<1||source.size>maxInput) throw new VaultError('preview_too_large',413)
  const controller=new AbortController()
  const active=AbortSignal.any([controller.signal,AbortSignal.timeout(duration>1?120000:30000),...(signal?[signal]:[])])
  async function permit() {
    active.throwIfAborted()
    if(typeof authorize!=='function'||await authorize({kind,at})!==true) throw new VaultError('forbidden',403)
    const a=await source.check(active)
    if(a.policy.processing!=='self_hosted'||a.policy.external_egress!==false) throw new VaultError('self_hosted_required',403)
  }
  await permit()
  const input=await source.range(0,source.size-1,active)
  const name='bv-media-'+randomBytes(12).toString('hex')
  const video=kind==='video'
  const format=video
    ? ['-map','0:v:0','-frames:v','1','-vf','scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2','-pix_fmt','rgb24','-f','rawvideo']
    : ['-map','0:a:0','-t',String(duration),'-ac',String(channels),'-ar',String(rate),'-f','s16le']
  const args=['run','--pull=never','--rm','--name',name,'-i','--network','none','--read-only',
    '--user','65534:65534','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','48',
    '--memory','384m','--memory-swap','384m','--cpus','2','--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=132m,mode=1777',
    '--entrypoint','/ffmpeg',ffmpegImage,'-hide_banner','-loglevel','error','-nostdin','-xerror',
    '-max_alloc','67108864','-threads','2','-filter_threads','1','-protocol_whitelist','cache,pipe',
    '-format_whitelist','mov,matroska,webm,wav,mp3,flac,ogg,aac,mpegts','-read_ahead_limit','-1',
    '-i','cache:pipe:0','-ss',String(at),...format,'pipe:1']
  const proc=spawn('docker',args,{stdio:['pipe','pipe','ignore']})
  const stopped=new Promise(resolve=>{
    proc.once('error',()=>resolve(-1))
    proc.once('close',resolve)
  })
  const stop=()=>{
    proc.kill('SIGKILL')
    const cleanup=spawn('docker',['rm','-f',name],{stdio:'ignore',timeout:5000})
    cleanup.on('error',()=>{})
  }
  active.addEventListener('abort',stop,{once:true})
  const sending=pipeline(input,proc.stdin,{signal:active}).catch(e=>e)
  try {
    let total=0
    for await(const chunk of proc.stdout) {
      total+=chunk.length
      if(total>(video?frameSize:Math.ceil(duration*rate)*channels*2)) throw new VaultError('invalid_preview_size')
      await permit()
      yield chunk
    }
    const code=await stopped
    active.throwIfAborted()
    if(code===-1||code===125) throw new VaultError('ffmpeg_unavailable',503)
    if(code!==0||!total||(video?total!==frameSize:total%(channels*2)!==0)) throw new VaultError('media_decode_failed',422)
    const error=await sending
    // An early decoder exit can close stdin after the requested window.
    if(error&&!['EPIPE','ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) throw error
    await permit()
  } finally {
    active.removeEventListener('abort',stop)
    if(proc.exitCode===null && proc.pid && !proc.killed) stop()
    controller.abort()
    await sending
  }
}

export async function ffmpegPreview(source,options={}) {
  const kind=options.kind??'video',chunks=[]
  for await(const chunk of decoded(source,options)) chunks.push(chunk)
  const bytes=Buffer.concat(chunks)
  return kind==='video'?{kind,bytes,format:'rgb24',width:320,height:180}:{kind,bytes,format:'s16le',rate:16000,channels:1}
}

// Packets contain whole interleaved PCM frames. Publish a derived file only
// after successful EOF. Cancellation closes both pipes and the job container.
export async function* ffmpegAudio(source,{authorize,at=0,duration=30,rate=16000,channels=1,signal}={}) {
  if(![8000,16000,24000,44100,48000].includes(rate)||![1,2].includes(channels)||
    !Number.isFinite(at)||at<0||at>86400||!Number.isFinite(duration)||duration<0.001||duration>600)
    throw new VaultError('invalid_audio_options')
  let tail=Buffer.alloc(0),offset=0
  const stride=2*channels
  for await(const chunk of decoded(source,{kind:'audio',at,authorize,signal},duration,rate,channels)) {
    const data=tail.length?Buffer.concat([tail,chunk]):chunk
    const n=data.length-data.length%stride
    tail=Buffer.from(data.subarray(n))
    if(!n) continue
    const bytes=data.subarray(0,n)
    let peak=0,sum=0
    for(let i=0;i<n;i+=2) {
      const amplitude=bytes.readInt16LE(i)/32768
      peak=Math.max(peak,Math.abs(amplitude))
      sum+=amplitude*amplitude
    }
    const frames=n/stride
    yield {format:'s16le',bytes,rate,channels,frames,frameOffset:offset,peak,rms:Math.sqrt(sum/(n/2))}
    offset+=frames
  }
  if(tail.length) throw new VaultError('invalid_preview_size')
}
