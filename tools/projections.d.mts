import type {Vault,Context} from '../src/index.mjs'
export class ProjectionFeed {
  constructor(vault:Vault,allow:Record<string,string[]>)
  apply(ctx:Context,change:{source:string;key:string;checkpoint:number;fields?:Record<string,unknown>;deleted?:boolean;allowed:boolean}): Promise<{applied:boolean;id?:string|null}>
}
