import type {BrineVault,NewAsset,Upload,Codec} from '../../packages/sdk/index.mjs'
type Pointer={id:string;version:number;revision:number}
export function coralAdapter(options:{client:BrineVault;orgId:string;principal:string;authorize:(action:{orgId:string;principal:string;action:string;id?:string})=>Promise<boolean>}):{
  collect(source:Upload,opts:NewAsset & {codec?:Codec}):Promise<Pointer>
  refresh(ref:Pointer,source:Upload,options:NewAsset & {codec?:Codec}):Promise<Pointer>
  media(ref:Pointer,options?:{signal?:AbortSignal}):Promise<import('../../packages/sdk/media.mjs').MediaSource>
  range(ref:Pointer,start:number,endInclusive:number,signal?:AbortSignal):Promise<ReadableStream<Uint8Array>>
  remember(ref:Pointer,memory:{writeFile(path:string,content:string,opts:{createParents:true;expectedVersion:number;idempotencyKey:string}):Promise<unknown>},options:{runId:string;expectedVersion:number}):Promise<unknown>
  context(ref:Pointer,options?:{signal?:AbortSignal}):Promise<{kind:'untrusted_evidence';citation:Pointer;text:string;external_egress:false}>
}
