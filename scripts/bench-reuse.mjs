import {mkdtempSync,rmSync,statSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {Vault} from '../src/vault.mjs'
const ctx={workspace:'coral',principal:'qa'}
const bytes=createHash('shake256',{outputLength:4<<20}).update('bench-reuse-1').digest()
const reports=[]
for(const count of [1,2,10,20,100]){
  const root=mkdtempSync(join(tmpdir(),'bv-reuse-'))
  try {
    const v=new Vault(root,{model:null})
    try {
      v.grant(ctx)
      const original=await v.put(ctx,[bytes],{name:'revision'})
      for(let i=1;i<count;i++) v.reference(ctx,original.id,{name:'board-'+i})
      for(const item of v.list(ctx,{limit:100}).items) await v.verify(ctx,item.id)
    } finally {v.close()}
    const payload=readdirSync(join(root,'objects')).reduce((n,k)=>n+statSync(join(root,'objects',k)).size,0)
    const catalog=statSync(join(root,'vault.db')).size
    const logical=bytes.length*count
    reports.push({count,logical,payload,catalog,netSavings:1-(payload+catalog)/logical})
  } finally {rmSync(root,{recursive:true,force:true})}
}
console.log(JSON.stringify({fixture:'One pseudorandom 4 MiB original, same-workspace references, search off',reports},null,2))
