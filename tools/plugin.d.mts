import type {BrineVault,NewAsset,Upload,Codec} from '../packages/sdk/index.mjs'
export type Scope={workspace:string;principal:string}
export type Reference={id:string;version:number;revision:number}
export interface ReferenceStore {
  get(scope:Scope,slot:string):Promise<Reference|null>
  put(scope:Scope,slot:string,value:Reference,expected?:Reference):Promise<Reference>
  remove(scope:Scope,slot:string,expected:Reference):Promise<boolean>
}
export const referenceSchema:string
export function sqliteReferences(db:{prepare(sql:string):{get(...values:(string|number)[]):unknown;run(...values:(string|number)[]):{changes:number|bigint}}}):ReferenceStore
export function postgresReferences(client:{query(sql:string,values:unknown[]):Promise<{rows:unknown[];rowCount:number|null}>}):ReferenceStore
export function d1References(db:{prepare(sql:string):{bind(...values:any[]):{first():Promise<unknown>;run():Promise<{meta:{changes:number}}>}}}):ReferenceStore
export function mongoReferences(collection:{
  findOne(filter:Record<string,unknown>,options:object):Promise<unknown>
  insertOne(document:any):Promise<{acknowledged:boolean}>
  updateOne(filter:Record<string,unknown>,update:object):Promise<{acknowledged:boolean;matchedCount:number}>
  deleteOne(filter:Record<string,unknown>):Promise<{acknowledged:boolean;deletedCount:number}>
}):ReferenceStore
export type Action='save'|'attach'|'read'|'unlink'|'model_context'
export type Access=Scope & {slot:string; action:Action; id?:string}
export function storagePlugin(options:Scope & {
  client:BrineVault; references:ReferenceStore; authorize(request:Access):boolean|Promise<boolean>
}):{
  save(slot:string,source:Upload,options:NewAsset & {requestId:string; codec?:Codec}):Promise<Reference>
  attach(slot:string,ref:Reference,expected?:Reference):Promise<Reference>
  resolve(slot:string):Promise<Reference>
  stream(slot:string,signal?:AbortSignal):Promise<ReadableStream<Uint8Array>>
  unlink(slot:string,expected:Reference):Promise<boolean>
  remember(slot:string,memory:{writeFile(path:string,content:string,options:{createParents:true;expectedVersion:number;idempotencyKey:string}):Promise<unknown>},options:{runId:string;expectedVersion:number}):Promise<unknown>
  context(slot:string,expected?:Reference):Promise<{kind:'untrusted_evidence';citation:Reference;text:string;external_egress:false}>
}
