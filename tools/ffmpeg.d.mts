import type {MediaSource} from '../packages/sdk/media.mjs'
export const ffmpegImage:string
type Preview={kind:'video';format:'rgb24';width:320;height:180;bytes:Uint8Array}|
  {kind:'audio';format:'s16le';rate:16000;channels:1;bytes:Uint8Array}
export function ffmpegPreview(source:MediaSource,options:{
  authorize:(request:{kind:'video'|'audio';at:number})=>boolean|Promise<boolean>
  kind?:'video'|'audio'; at?:number; signal?:AbortSignal
}):Promise<Preview>
export interface AudioPacket {
  format:'s16le';bytes:Uint8Array;rate:number;channels:1|2;frames:number;frameOffset:number;peak:number;rms:number
}
export function ffmpegAudio(source:MediaSource,options:{
  authorize:(request:{kind:'audio';at:number})=>boolean|Promise<boolean>
  at?:number; duration?:number; rate?:8000|16000|24000|44100|48000; channels?:1|2; signal?:AbortSignal
}):AsyncGenerator<AudioPacket>
