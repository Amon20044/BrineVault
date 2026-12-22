import { join, dirname, resolve } from 'node:path'
import { mkdirSync, renameSync, rmSync, existsSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { check } from './policy.mjs'
import { uid, fileSync, syncDir, storedBytes, hash } from './codec.mjs'
import { readFileSync } from 'node:fs'

export function doctor(v) {
  const ok=v.one('PRAGMA integrity_check').integrity_check==='ok' && !v.one('PRAGMA foreign_key_check')
  const {objects,bytes}=v.one('SELECT count(*) objects,coalesce(sum(stored),0) bytes FROM frames')
  let failed=0,verified=0
  for(const {id} of v.all('SELECT id FROM blobs')) {
    try {v.verifyBlob(id);verified++} catch {failed++}
  }
  const catalogBytes=statSync(join(v.dir,'vault.db')).size
  return {ok:ok&&!failed,verified,failed,objects,bytes,catalogBytes,
    jobs:v.all('SELECT state,count(*) count FROM jobs GROUP BY state'),repairRequired:!ok||failed>0}
}

// Hold writer exclusion while a second, read-only connection copies a consistent catalog.
// The destination must be in a trusted directory and must not already exist.
export function backup(v,out) {
  const path=resolve(out), temp=path+'.'+uid()
  check(!existsSync(path) && !path.startsWith(v.dir+'/'),'invalid_destination')
  mkdirSync(temp,{mode:0o700})
  try {
    mkdirSync(join(temp,'objects'),{mode:0o700})
    const db=join(temp,'vault.db')
    const result=v.tx(()=>{
      const report=doctor(v)
      check(report.ok,'repair_required',422)
      const reader=new DatabaseSync(join(v.dir,'vault.db'),{readOnly:true})
      try {reader.prepare('VACUUM INTO ?').run(db)} finally {reader.close()}
      for(const p of v.db.prepare('SELECT * FROM frames').iterate())
        fileSync(join(temp,'objects',p.key),storedBytes(v.object(p.key),p))
      return report
    })
    syncDir(join(temp,'objects'));syncDir(temp)
    const catalogSha256=hash(readFileSync(db))
    renameSync(temp,path)
    syncDir(dirname(path))
    return {verified:result.verified,catalogSha256}
  } finally {rmSync(temp,{recursive:true,force:true})}
}
