import { onPublish } from '../src/vault.mjs'
import { check, identifier } from '../src/policy.mjs'
import { hash } from '../src/codec.mjs'

// Feed this from an authorized read-only view or change stream. No table discovery.
// Checkpoint publication and denial of a superseded row share one transaction.
export class ProjectionFeed {
  constructor(vault,allow) {
    this.v=vault
    this.allow=new Map(Object.entries(allow))
    for(const [source,fields] of this.allow)
      check(identifier(source)&&Array.isArray(fields)&&fields.length>0&&fields.every(identifier),'invalid_allowlist')
    vault.db.exec(`CREATE TABLE IF NOT EXISTS projections(
      workspace TEXT,principal TEXT,source TEXT,rowkey TEXT,checkpoint INTEGER NOT NULL,
      asset TEXT REFERENCES assets(id),fields TEXT NOT NULL,
      PRIMARY KEY(workspace,principal,source,rowkey)) STRICT`)
  }
  async apply(ctx,{source,key,checkpoint,fields,deleted=false,allowed}) {
    const v=this.v,columns=this.allow.get(source)
    check(columns && typeof key==='string' && key.length>0 && key.length<=512 &&
      Number.isSafeInteger(checkpoint) && checkpoint>=0 && typeof allowed==='boolean','invalid_change')
    v.authorize(ctx,true)
    const args=[ctx.workspace,ctx.principal,source,hash(JSON.stringify([ctx.workspace,source,key]))]
    const lookup=()=>v.one('SELECT checkpoint,asset FROM projections WHERE workspace=? AND principal=? AND source=? AND rowkey=?',...args)
    if(lookup()?.checkpoint>=checkpoint) return {applied:false}
    let bytes
    if(allowed && !deleted) {
      const projection=columns.map(column=>{
        const value=Object.hasOwn(fields,column)?fields[column]:null
        check(value===null || ['string','number','boolean'].includes(typeof value),'invalid_field')
        return [column,value]
      })
      bytes=Buffer.from(JSON.stringify(Object.fromEntries(projection)))
      check(bytes.length<=65536,'projection_too_large')
    }
    // Commit the visible asset, its job, removal of the previous value and
    // the source checkpoint together. A failed checkpoint rolls back all four.
    let result
    const commit=asset=>{
      v.authorize(ctx,true)
      const old=lookup()
      if(old?.checkpoint>=checkpoint) {
        if(asset) v.tombstone(v.row(ctx,asset.id))
        result={applied:false}
        return
      }
      if(old?.asset) {
        const a=v.one('SELECT * FROM assets WHERE id=? AND deleted IS NULL',old.asset)
        if(a) v.tombstone(a)
      }
      v.run(`INSERT INTO projections VALUES(?,?,?,?,?,?,?) ON CONFLICT(workspace,principal,source,rowkey)
        DO UPDATE SET checkpoint=excluded.checkpoint,asset=excluded.asset,fields=excluded.fields`,
        ...args,checkpoint,asset?.id??null,JSON.stringify(columns))
      result={applied:true,id:asset?.id??null}
    }
    if(bytes) await v.put(ctx,[bytes],{
      name:source+'.json',policy:{database:'fulltext',processing:'self_hosted'},[onPublish]:commit
    })
    else v.tx(()=>commit(null))
    return result
  }
}
