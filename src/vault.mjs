import { NativeEngine } from './engine.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, lstatSync, existsSync,
  linkSync, unlinkSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs'
import { check, identifier, displayName, needsText, policy } from './policy.mjs'
import { FRAME, MAX_PARTS, hash, uid, frames, encode, decode, validate, integrity,
  media, fileSync, syncDir, storedBytes } from './codec.mjs'
import { runJob, search, modelFromEnv } from './search.mjs'

const fields = 'a.*, b.sha256,b.size,b.stored,b.mediaType,b.root,b.id AS blob'
const tables = `assets a JOIN versions v ON v.asset=a.id AND v.version=a.version
  JOIN blobs b ON b.id=v.blob AND a.workspace=b.workspace`
const visible = 'a.workspace=? AND a.principal=? AND a.deleted IS NULL AND (a.expires IS NULL OR a.expires>?)'
const partFields = 'p.idx AS "index",p.offset,f.length,f.stored,f.checksum,f.sha256,f.codec,f.key'
const fromParts = 'parts p JOIN frames f ON f.key=p.key WHERE p.blob=?'
const summary = ({root,blob,principal,deleted,...a}) => ({...a,policy:JSON.parse(a.policy),reused:!!a.reused})
const expiry = p => p.retention_days === null ? null : Date.now()+p.retention_days*86400000
const rootOf = parts => hash(JSON.stringify(parts))
const idem = (requestId) => {
  if(requestId!==undefined) check(typeof requestId==='string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(requestId),'invalid_request_id')
}
// Internal synchronous hook for table projections. Never exposed to the wire.
export const onPublish=Symbol('catalog-transaction')
export class Vault {
  constructor(dir,{deployment='device',model=modelFromEnv(),engine=process.env.BV_ENGINE??'node',fault=()=>{}}={}) {
    check(['node','rust'].includes(engine),'invalid_engine')
    this.engine=engine==='rust'?new NativeEngine():null
    this.dir=resolve(dir)
    this.objects=join(this.dir,'objects')
    this.stage=join(this.dir,'staging')
    for(const path of [this.dir,this.objects,this.stage]) {
      mkdirSync(path,{recursive:true,mode:0o700})
      check(lstatSync(path).isDirectory(),'unsafe_path')
    }
    this.deployment=deployment
    this.model=model
    this.fault=fault
    this.db=new DatabaseSync(join(this.dir,'vault.db'),{timeout:15000,enableForeignKeyConstraints:true})
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON')
    const version=this.one('PRAGMA user_version').user_version
    check(version===0 || version===1,'unsupported_schema')
    if(!version) this.tx(()=>this.db.exec(readFileSync(new URL('../migrations/001.sql',import.meta.url),'utf8')))
  }
  close(){this.model?.close?.();this.engine?.close();this.db.close()}
  run(sql,...values){return this.db.prepare(sql).run(...values)}
  one(sql,...values){return this.db.prepare(sql).get(...values)}
  all(sql,...values){return this.db.prepare(sql).all(...values)}
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value=fn()
      this.db.exec('COMMIT')
      return value
    } catch(e) { if(this.db.isTransaction) this.db.exec('ROLLBACK'); throw e }
  }
  grant({workspace,principal},role='writer',expires=null) {
    check(identifier(workspace) && identifier(principal) && ['writer','reader','disabled'].includes(role),'invalid_member')
    this.run(`INSERT INTO members VALUES (?,?,?,?) ON CONFLICT(workspace,principal)
      DO UPDATE SET role=excluded.role,expires=excluded.expires`,workspace,principal,role,expires)
  }
  authorize({workspace,principal},write=false) {
    const row=this.one('SELECT role FROM members WHERE workspace=? AND principal=? AND (expires IS NULL OR expires>?)',
      workspace,principal,Date.now())
    check(row && (row.role==='writer' || (!write && row.role==='reader')),'forbidden',403)
  }
  row(ctx,id,pin={}) {
    this.authorize(ctx)
    const a=this.one(`SELECT ${fields} FROM ${tables} WHERE ${visible} AND a.id=?`,ctx.workspace,ctx.principal,Date.now(),id)
    check(a,'not_found',404)
    check((pin.version===undefined || a.version===pin.version) &&
      (pin.revision===undefined || a.revision===pin.revision),'stale_version',409)
    return a
  }
  status(ctx,id,pin){return summary(this.row(ctx,id,pin))}
  list(ctx,{limit=50,after=''}={}) {
    this.authorize(ctx)
    check(Number.isSafeInteger(limit) && limit>0 && limit<=100 && (!after || identifier(after)),'invalid_page')
    const items=this.all(`SELECT ${fields} FROM ${tables} WHERE ${visible} AND a.id>? ORDER BY a.id LIMIT ?`,
      ctx.workspace,ctx.principal,Date.now(),after,limit+1).map(summary)
    const next=items.length>limit?items[limit-1].id:null
    return {workspace:ctx.workspace,destination:'local',deployment:this.deployment,items:items.slice(0,limit),next}
  }
  versions(ctx,id) {
    this.row(ctx,id)
    return this.all('SELECT version,created,sha256,size FROM versions JOIN blobs ON blobs.id=versions.blob WHERE asset=? ORDER BY version DESC',id)
  }
  async put(ctx,source,options={}) {
    if(this.engine) return this.engine.upload(session=>this.ingest(ctx,source,options,session))
    return this.ingest(ctx,source,options)
  }
  async ingest(ctx,source,{name,policy:input,requestId,codec='auto',replace,expected,frameSize=FRAME,[onPublish]:commit},session) {
    this.authorize(ctx,true)
    displayName(name); idem(requestId)
    check(['auto','gzip','identity'].includes(codec),'invalid_codec')
    check([65536,262144,FRAME].includes(frameSize),'invalid_frame_size')
    const prior=replace ? this.status(ctx,replace) : undefined
    const p=policy(input)
    const lease=uid(),dir=join(this.stage,lease)
    this.run('INSERT INTO staging VALUES (?,?)',lease,Date.now()+3600000)
    mkdirSync(dir,{mode:0o700})
    const whole=createHash('sha256'), parts=[], unique=new Map()
    let size=0,type='application/octet-stream'
    try {
      for await(const raw of frames(source,frameSize)) {
        check(parts.length<MAX_PARTS,'too_large',413)
        if(!size) type=media(raw)
        const packet=session?await session.encode(raw,codec==='gzip'||(codec==='auto'&&type==='text/plain')):null
        if(!session) whole.update(raw)
        const sha=packet?.info.sha256??hash(raw)
        let info=unique.get(sha)
        if(!info) {
          const result=packet??encode(raw,type,codec)
          info={...result.info,key:uid()}
          const path=join(dir,info.key)
          fileSync(path,result.bytes)
          integrity(storedBytes(path,info).equals(result.bytes))
          unique.set(sha,info)
        }
        parts.push({offset:size,info})
        size+=raw.length
        if(parts.length%64===0) this.run('UPDATE staging SET expires=? WHERE id=?',Date.now()+3600000,lease)
      }
      this.fault('staged')
      const sha256=session?await session.finish():whole.digest('hex'), fingerprint=hash(JSON.stringify([name,p,sha256,replace,codec,frameSize,...(expected?[expected.version,expected.revision]:[])]))
      const asset=this.tx(()=>{
        this.authorize(ctx,true)
        const retry=this.replay(ctx,requestId,fingerprint)
        if(retry) return retry
        check(this.one('SELECT 1 FROM staging WHERE id=?',lease),'lease_expired',409)
        if(prior) {
          this.row(ctx,replace,prior)
          if(expected) this.row(ctx,replace,expected)
        }
        const existing=this.one('SELECT id FROM blobs WHERE workspace=? AND sha256=?',ctx.workspace,sha256)
        const blob=existing?.id ?? uid()
        if(!existing) {
          for(const info of unique.values()) {
            const found=this.one('SELECT * FROM frames WHERE workspace=? AND sha256=? AND codec=?',ctx.workspace,info.sha256,info.codec)
            if(found) {
              decode(storedBytes(this.object(found.key),found),found)
              Object.assign(info,{key:found.key,stored:found.stored,checksum:found.checksum})
            } else {
              renameSync(join(dir,info.key),this.object(info.key))
              this.run('INSERT INTO frames VALUES (?,?,?,?,?,?,?)',info.key,ctx.workspace,info.sha256,info.codec,info.length,info.stored,info.checksum)
            }
          }
          syncDir(this.objects)
          this.fault('published_files')
          const plan=parts.map(({offset,info:{length,stored,checksum,sha256,codec,key}},index)=>
            ({index,offset,length,stored,checksum,sha256,codec,key}))
          const stored=plan.reduce((n,x)=>n+x.stored,0)
          this.run('INSERT INTO blobs VALUES (?,?,?,?,?,?,?)',blob,ctx.workspace,sha256,size,stored,type,rootOf(plan))
          const insert=this.db.prepare('INSERT INTO parts VALUES (?,?,?,?,?)')
          for(const part of plan) insert.run(ctx.workspace,blob,part.index,part.offset,part.key)
        } else {
          this.verifyBlob(blob)
        }
        const published=this.publish(ctx,{blob,name,p,requestId,fingerprint,prior,reused:!!existing})
        if(commit) check(commit(published)===undefined,'invalid_checkpoint')
        return published
      })
      this.fault('committed')
      return asset
    } finally {
      rmSync(dir,{force:true,recursive:true})
      this.run('DELETE FROM staging WHERE id=?',lease)
    }
  }
  replay(ctx,key,fingerprint) {
    if(!key) return
    const record=this.one('SELECT * FROM requests WHERE workspace=? AND principal=? AND request=?',ctx.workspace,ctx.principal,key)
    if(!record) return
    check(record.fingerprint===fingerprint,'idempotency_conflict',409)
    return this.status(ctx,record.asset)
  }
  reference(ctx,id,{name,policy:input,requestId,expected}={}) {
    idem(requestId)
    return this.tx(()=>{
      this.authorize(ctx,true)
      const a=this.row(ctx,id,expected)
      const p=policy(input)
      const fingerprint=hash(JSON.stringify(['reference',id,name,p]))
      return this.replay(ctx,requestId,fingerprint) ?? this.publish(ctx,{
        name:displayName(name??a.name),p,blob:a.blob,requestId,fingerprint,reused:true})
    })
  }
  publish(ctx,{blob,name,p,requestId,fingerprint,prior,reused}) {
    const id=prior?.id??uid(), version=(prior?.version??0)+1
    if(prior) {
      this.purge(id)
      this.run('UPDATE assets SET version=?,revision=revision+1,name=?,policy=?,reused=?,expires=? WHERE id=?',
        version,name,JSON.stringify(p),+reused,expiry(p),id)
    } else this.run(`INSERT INTO assets(id,workspace,principal,name,version,revision,policy,state,reused,expires)
      VALUES(?,?,?,?,1,1,?,'stored',?,?)`,id,ctx.workspace,ctx.principal,name,JSON.stringify(p),+reused,expiry(p))
    this.run('INSERT INTO versions VALUES (?,?,?,?,?)',ctx.workspace,id,version,blob,Date.now())
    if(requestId) this.run('INSERT INTO requests VALUES (?,?,?,?,?)',ctx.workspace,ctx.principal,requestId,fingerprint,id)
    this.schedule(id,p,'put')
    this.fault('before_commit')
    return this.status(ctx,id)
  }
  purge(id) {
    this.run('DELETE FROM segments WHERE asset=?',id)
    this.run('DELETE FROM vectors WHERE asset=?',id)
    this.run('DELETE FROM jobs WHERE asset=?',id)
    this.run('UPDATE assets SET derivativeBytes=0 WHERE id=?',id)
  }
  schedule(id,p,event) {
    const {version,revision}=this.one('SELECT version,revision FROM assets WHERE id=?',id)
    this.run('INSERT INTO audit VALUES (?,?,?,?,?)',id,version,revision,event,Date.now())
    let state=event==='policy'?'revoked':'stored'
    if(needsText(p)) {
      if(p.processing==='local' && this.deployment!=='device') state='local_required'
      else {
        state='queued'
        this.run(`INSERT INTO jobs(asset,version,revision,state,extractor,model)
          VALUES(?,?,?,'queued','text-v1',?)`,id,version,revision,p.ai_search==='off'?'none':this.model?.revision??'unavailable')
      }
    } else if(p.database==='metadata') state='ready'
    this.run('UPDATE assets SET state=? WHERE id=?',state,id)
  }
  update(ctx,id,patch,pin={},event='policy') {
    return this.tx(()=>{
      this.authorize(ctx,true)
      const a=this.status(ctx,id,pin),p=policy(patch,a.policy)
      this.purge(id)
      this.run('UPDATE assets SET policy=?,revision=revision+1,expires=? WHERE id=?',
        JSON.stringify(p),p.retention_days===a.policy.retention_days?a.expires:expiry(p),id)
      this.schedule(id,p,event)
      return this.status(ctx,id)
    })
  }
  remove(ctx,id,pin={}) {
    return this.tx(()=>{
      this.authorize(ctx,true)
      const a=this.row(ctx,id,pin)
      this.tombstone(a)
      return {deleted:true}
    })
  }
  tombstone(a) {
    this.purge(a.id)
    this.run("UPDATE assets SET deleted=?,revision=revision+1,name='',state='deleted' WHERE id=?",Date.now(),a.id)
    this.run("INSERT INTO audit VALUES (?,?,?,'deleted',?)",a.id,a.version,a.revision+1,Date.now())
  }
  object(key) {
    integrity(/^[0-9a-f]{32}$/.test(key))
    return join(this.objects,key)
  }
  plan(a) {
    const parts=this.all(`SELECT ${partFields} FROM ${fromParts} ORDER BY p.idx LIMIT 65537`,a.blob)
    integrity(rootOf(parts)===a.root)
    return validate({format:1,size:a.size,sha256:a.sha256,parts})
  }
  manifest(ctx,id,pin) {
    const a=this.row(ctx,id,pin),m=this.plan(a)
    this.row(ctx,id,a)
    return {...m,parts:m.parts.map(({key,...rest})=>rest)}
  }
  part(ctx,id,index,pin) {
    const a=this.row(ctx,id,pin)
    const part=this.one(`SELECT ${partFields} FROM ${fromParts} AND p.idx=?`,a.blob,index)
    check(part,'not_found',404)
    const data=storedBytes(this.object(part.key),part)
    this.row(ctx,id,a)
    return data
  }
  verifyBlob(blob) {
    const a=this.one('SELECT *,id AS blob FROM blobs WHERE id=?',blob)
    const digest=createHash('sha256')
    for(const p of this.plan(a).parts) digest.update(decode(storedBytes(this.object(p.key),p),p))
    integrity(digest.digest('hex')===a.sha256)
  }
  async *stream(ctx,id,{range,pin}={}) {
    const a=this.row(ctx,id,pin),m=this.plan(a)
    if(range) check(Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) &&
      range.start>=0 && range.start<=range.end && range.end<m.size,'invalid_range',416)
    const digest=createHash('sha256')
    for(const p of m.parts) {
      if(range && p.offset+p.length<=range.start) continue
      if(range && p.offset>range.end) break
      this.row(ctx,id,a)
      const bytes=storedBytes(this.object(p.key),p)
      const raw=this.engine?await this.engine.decode(bytes,p):decode(bytes,p)
      this.row(ctx,id,a)
      if(!range) digest.update(raw)
      yield range ? raw.subarray(Math.max(0,range.start-p.offset),range.end+1-p.offset) : raw
    }
    this.row(ctx,id,a)
    if(!range) integrity(digest.digest('hex')===a.sha256)
  }
  async verify(ctx,id,pin) {
    const a=this.row(ctx,id,pin)
    for await(const _ of this.stream(ctx,id,{pin:a})) { /* checks at EOF */ }
    return {verified:true,sha256:a.sha256,size:a.size}
  }
  async restore(ctx,id,path,{overwrite=false}={}) {
    const dest=resolve(path),tmp=join(dirname(dest),'.bv-'+uid())
    check(overwrite || !existsSync(dest),'destination_exists',409)
    const a=this.row(ctx,id)
    const fd=openSync(tmp,'wx',0o600)
    try {
      try {
        for await(const chunk of this.stream(ctx,id,{pin:a})) {
          for(let offset=0;offset<chunk.length;) {
            const n=writeSync(fd,chunk,offset)
            integrity(n>0); offset+=n
          }
        }
        fsyncSync(fd)
      } finally { closeSync(fd) }
      this.row(ctx,id,a)
      if(overwrite) renameSync(tmp,dest)
      else {linkSync(tmp,dest); unlinkSync(tmp)}
      syncDir(dirname(dest))
      return {verified:true,size:a.size,sha256:a.sha256}
    } finally {rmSync(tmp,{force:true})}
  }
  export(ctx,id,path) {
    const a=this.row(ctx,id),m=this.plan(a)
    const temp=resolve(path)+'.'+uid()
    check(!existsSync(path),'destination_exists',409)
    mkdirSync(temp,{mode:0o700})
    try {
      mkdirSync(join(temp,'objects'))
      const seen=new Set(),digest=createHash('sha256')
      for(const p of m.parts) {
        const data=storedBytes(this.object(p.key),p)
        digest.update(decode(data,p))
        if(!seen.has(p.key)) fileSync(join(temp,'objects',p.key),data)
        seen.add(p.key)
      }
      integrity(digest.digest('hex')===m.sha256)
      const json=JSON.stringify(m)
      fileSync(join(temp,'manifest.json'),json)
      syncDir(join(temp,'objects')); syncDir(temp)
      this.row(ctx,id,a)
      renameSync(temp,path); syncDir(dirname(resolve(path)))
      return {manifestSha256:hash(json),sha256:m.sha256,size:m.size}
    } finally {rmSync(temp,{force:true,recursive:true})}
  }
  gc({dryRun=false}={}) {
    const {garbage,...report}=this.tx(()=>{
      const now=Date.now()
      const expired=this.all('SELECT * FROM assets WHERE deleted IS NULL AND expires<=?',now)
      const garbage=this.all(`SELECT key,stored FROM frames f WHERE NOT EXISTS (
        SELECT 1 FROM parts p JOIN versions v ON p.blob=v.blob JOIN assets a ON a.id=v.asset
        WHERE p.key=f.key AND a.deleted IS NULL AND (a.expires IS NULL OR a.expires>?))`,now)
      const orphans=readdirSync(this.objects).filter(k=>/^[0-9a-f]{32}$/.test(k) && !this.one('SELECT 1 FROM frames WHERE key=?',k))
      const stages=readdirSync(this.stage).filter(k=>/^[0-9a-f]{32}$/.test(k) && !this.one('SELECT 1 FROM staging WHERE id=? AND expires>?',k,now))
      if(!dryRun) {
        for(const a of expired) this.tombstone(a)
        this.run('DELETE FROM versions WHERE asset IN (SELECT id FROM assets WHERE deleted IS NOT NULL)')
        this.run('DELETE FROM blobs WHERE NOT EXISTS (SELECT 1 FROM versions WHERE versions.blob=blobs.id)')
        for(const {key} of garbage) this.run('DELETE FROM frames WHERE key=?',key)
        this.run('DELETE FROM staging WHERE expires<=?',now)
        for(const stage of stages) rmSync(join(this.stage,stage),{recursive:true,force:true})
        for(const key of orphans) rmSync(this.object(key),{force:true})
      }
      return {dryRun,expired:expired.length,bytes:garbage.reduce((n,x)=>n+x.stored,0),
        objects:garbage.length,staging:stages.length,orphans:orphans.length,garbage}
    })
    // No key is reused. A crash here leaves a discoverable orphan, never a dangling pointer.
    if(!dryRun) for(const {key} of garbage) rmSync(this.object(key),{force:true})
    return report
  }
  search(ctx,q,kind='lexical'){return search(this,ctx,q,kind)}
  async drain(limit=1000) {
    let count=0
    while(count<limit && await runJob(this)) count++
    return count
  }
}
