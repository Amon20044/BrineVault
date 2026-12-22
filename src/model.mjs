import { DatabaseSync } from 'node:sqlite'
import { readFileSync, statSync } from 'node:fs'
import { hash } from './codec.mjs'
import { VaultError } from './policy.mjs'
const revision='9fc7cdb69aa128b40064914f6d256a3d6fc04290474d3a6003bfa2743ddb0a59'
const file=new URL('../models/glove50.sqlite',import.meta.url)

// Never open the model for storage-only, metadata or lexical operations.
export function localModel() {
  let db,lookup
  return {
    revision,
    embed(text) {
      try {
        if(!lookup) {
          if(statSync(file).size>2<<20 || hash(readFileSync(file))!==revision) throw Error()
          db=new DatabaseSync(file,{readOnly:true})
          db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-512')
          lookup=db.prepare('SELECT vector FROM vectors WHERE word=?')
        }
        const result=new Float32Array(50)
        const words=text.toLowerCase().match(/[\p{L}\p{M}]+/gu)??[]
        for(const word of words.slice(0,512)){
          const hit=lookup.get(word)
          if(!hit) continue
          const vector=new Int8Array(hit.vector.buffer,hit.vector.byteOffset,50)
          for(let n=0;n<50;n++) result[n]+=vector[n]
        }
        const length=Math.hypot(...result)
        return length?result.map(x=>x/length):null
      } catch { throw new VaultError('provider_unavailable',503) }
    },
    close(){db?.close();db=lookup=undefined}
  }
}
