import type {Context} from './index.mjs'
export interface ServiceOptions {
  dir:string; credentials?:Array<Context & {token:string}>;demo?:boolean;workers?:number;queueLimit?:number
  origin?:string;workspace?:string;principal?:string;indexer?:boolean
}
export function createService(options:ServiceOptions):{fetch(req:Request):Promise<Response>;close():Promise<void>}
export function serve(options:ServiceOptions & {host?:string;port?:number}):Promise<{
  server:{address(): {port:number}|null};close():Promise<void>
}>
