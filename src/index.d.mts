import type {Asset,Policy,Kind,SearchHit,Verified,Pin,Codec} from '../packages/sdk/index.mjs'
export { BrineVault, parquetFooter } from '../packages/sdk/index.mjs'
export type {Asset,Policy,Kind,SearchHit,Verified,Pin,Codec}
export interface Context {workspace:string;principal:string}
export interface PutOptions {
  name:string;policy?:Partial<Policy>;requestId?:string;codec?:Codec;replace?:string;expected?:Pin;frameSize?:65536|262144|1048576
}
export interface VaultOptions {
  deployment?:'device'|'server'; engine?:'rust'|'node'
  model?:{revision:string;embed(text:string):Float32Array|null}|null
}
export type Bytes=AsyncIterable<Uint8Array>|Iterable<Uint8Array>
export class Vault {
  constructor(dir:string,options?:VaultOptions)
  grant(ctx:Context,role?:'writer'|'reader'|'disabled',expires?:number|null):void
  put(ctx:Context,source:Bytes,options:PutOptions):Promise<Asset>
  status(ctx:Context,id:string,pin?:Partial<Pin>):Asset
  list(ctx:Context,page?:{after?:string;limit?:number}):{items:Asset[];next:string|null;workspace:string;deployment:string;destination:'local'}
  reference(ctx:Context,id:string,options?:{name?:string;policy?:Partial<Policy>;requestId?:string;expected?:Pin}):Asset
  versions(ctx:Context,id:string):Array<{version:number;created:number;sha256:string;size:number}>
  update(ctx:Context,id:string,patch:Partial<Policy>,pin?:Partial<Pin>):Asset
  remove(ctx:Context,id:string,pin?:Partial<Pin>):{deleted:true}
  gc(options?:{dryRun?:boolean}):{dryRun:boolean;bytes:number;objects:number;staging:number;orphans:number;expired:number}
  stream(ctx:Context,id:string,options?:{range?:{start:number;end:number};pin?:Partial<Pin>}):AsyncGenerator<Uint8Array>
  verify(ctx:Context,id:string,pin?:Partial<Pin>):Promise<Verified>
  restore(ctx:Context,id:string,path:string,options?:{overwrite?:boolean}):Promise<Verified>
  export(ctx:Context,id:string,path:string):{size:number;sha256:string;manifestSha256:string}
  search(ctx:Context,query:string,kind?:Kind):{items:SearchHit[]}
  drain(limit?:number):Promise<number>
  close():void
}
export class VaultError extends Error {code:string;status:number}
export function policy(input?:Partial<Policy>,prior?:Policy):Policy
export function doctor(vault:Vault):{ok:boolean;verified:number;failed:number;objects:number;bytes:number;catalogBytes:number;repairRequired:boolean}
export function backup(vault:Vault,out:string):{verified:number;catalogSha256:string}
