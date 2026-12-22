import type {BrineVault,Asset,Call} from './index.mjs'
export interface MediaSource {
  readonly size:number
  check(signal?:AbortSignal):Promise<Asset>
  range(start:number,endInclusive:number,signal?:AbortSignal):Promise<ReadableStream<Uint8Array>>
}
export function mediaSource(client:BrineVault,asset:Asset,options?:Call & {authorize?:()=>boolean|Promise<boolean>}):MediaSource
interface Track {codec:string|null;decodable:boolean}
type Sample<T> = T extends new (...args:infer _Args)=>{samples(...args:infer _Params):AsyncGenerator<infer S,unknown,unknown>}?S:never
export function openMedia<M extends {Input:unknown;CustomSource:unknown;VideoSampleSink:unknown;AudioSampleSink:unknown}>(
  source:MediaSource,mediabunny:M,options?:Call & {cacheBytes?:number}
):Promise<{
  inspect():Promise<{video:Track|null;audio:Track|null}>
  samples<K extends 'video'|'audio'>(kind:K,options?:{start?:number;end?:number}):AsyncGenerator<Sample<M[K extends 'video'?'VideoSampleSink':'AudioSampleSink']>>
  close():void
}>
