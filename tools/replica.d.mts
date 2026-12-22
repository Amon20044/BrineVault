export class ReplicaError extends Error {code:string}
type Maybe<T>=T|Promise<T>
type Body=AsyncIterable<Uint8Array>
export interface Store {
  get(key:string,signal:AbortSignal):Maybe<{body:Body;size:number}|null>
  put(key:string,bytes:Uint8Array,signal:AbortSignal):Maybe<unknown>
  list(prefix:string,cursor:string|undefined,limit:number,signal:AbortSignal):Maybe<{objects:Array<{key:string}>;truncated:boolean;cursor?:string}>
}
export interface Receipt {size:number;objects:number}
import type {Asset,RandomAccessFile} from '../packages/sdk/index.mjs'
import type {MediaSource} from '../packages/sdk/media.mjs'
import type {Vault,Context} from '../src/index.mjs'
export interface Replica {
  open(options:{manifestSha256:string;authorize:()=>Maybe<Asset|null>;signal?:AbortSignal}):
    Promise<MediaSource & RandomAccessFile & {stream(signal?:AbortSignal):ReadableStream<Uint8Array>}>
  upload(params:{manifest:Uint8Array;manifestSha256:string;readObject:(key:string,size:number)=>Maybe<Uint8Array>}):Promise<Receipt>
  recover(params:{manifestSha256:string;sink:{stage(key:string,bytes:Uint8Array):Maybe<unknown>;commit(bytes:Uint8Array):Maybe<unknown>;abort():Maybe<unknown>}}):Promise<Receipt>
  keys():AsyncGenerator<string>
}
export function replica(options:{store:Store;scope:string;snapshot:string;attempts?:number;timeoutMs?:number;pageSize?:number}):Replica
export function r2Store(bucket:{get:Function;put:Function;list:Function}):Store
export function s3Store(options:{client:{send:Function};bucket:string;profile:'aws'|'minio'|'r2';commands:{GetObjectCommand:Function;PutObjectCommand:Function;ListObjectsV2Command:Function}}):Store
export function uploadDirectory(copy:Replica,dir:string|URL,manifestSha256:string):Promise<Receipt>
export function recoverDirectory(copy:Replica,dir:string,manifestSha256:string):Promise<Receipt>

export function replicateAsset(copy:Replica,vault:Vault,ctx:Context,id:string,options:{
  authorize:()=>Maybe<boolean>;signal?:AbortSignal
}):Promise<Receipt & {manifestSha256:string;version:number;revision:number}>
