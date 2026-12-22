import { localModel } from './model.mjs'
import { readFileSync, statSync } from 'node:fs'
import { hash } from './codec.mjs'
import { check, VaultError } from './policy.mjs'
import { uid } from './codec.mjs'

const words = text => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
const unavailable = () => new VaultError('provider_unavailable',503)

// The operator supplies an immutable, licensed, pre-trained word vector vocabulary.
// Nothing is downloaded, and a changed model cannot query an old index.
export function modelFromEnv() {
  if(process.env.BV_MODEL==='off') return null
  if(!process.env.BV_MODEL_FILE && !process.env.BV_MODEL_SHA256) return localModel()
  const path=process.env.BV_MODEL_FILE, expected=process.env.BV_MODEL_SHA256
  if(!path || !/^[a-f0-9]{64}$/.test(expected)) return null
  let model
  return {
    revision:expected,
    embed(text) {
      if(!model) {
        try {
          if(statSync(path).size>64*1024*1024) throw unavailable()
          const data=readFileSync(path)
          if(hash(data)!==expected) throw unavailable()
          const {dimension,vectors,license,revision}=JSON.parse(data)
          if(!license || !revision || !Number.isInteger(dimension) || dimension<2 || dimension>1024 || !vectors) throw unavailable()
          model={dimension,vectors}
        } catch { throw unavailable() }
      }
      const vec=new Float32Array(model.dimension)
      for(const word of words(text)) {
        if(!Object.hasOwn(model.vectors,word)) continue
        const row=model.vectors[word]
        if(!Array.isArray(row) || row.length!==vec.length || !row.every(Number.isFinite)) throw unavailable()
        for(let i=0;i<row.length;i++) vec[i]+=row[i]
      }
      const norm=Math.hypot(...vec)
      if(!Number.isFinite(norm)) throw unavailable()
      return norm?vec.map(x=>x/norm):null
    }
  }
}

function segments(text) {
  // A sliding window bounds token metadata even on dense transcripts. A
  // trailing overlap alone must never become a duplicate segment.
  const positions=[],out=[]
  let end=0,published=0
  function emit() {
    check(end-positions[0]<=65536 && out.length<2048,'unsupported')
    out.push(text.slice(positions[0],end))
    published=end
  }
  for(const match of text.matchAll(/\S+/gu)) {
    check(match[0].length<=65536,'unsupported')
    positions.push(match.index)
    end=match.index+match[0].length
    if(positions.length===400) {emit();positions.splice(0,340)}
  }
  if(end>published) emit()
  return out
}

export async function runJob(v) {
  // Lease and commit use independent, short write transactions. No lock spans extraction.
  const job=v.tx(()=>{
    const j=v.one(`SELECT j.*,a.workspace,a.principal FROM jobs j JOIN assets a ON a.id=j.asset
      WHERE j.state IN ('queued','extracting','indexing') AND j.lease<=? ORDER BY j.rowid LIMIT 1`,Date.now())
    if(!j) return
    j.token=uid()
    v.run("UPDATE jobs SET state='extracting',token=?,lease=?,attempt=attempt+1 WHERE asset=?",j.token,Date.now()+120000,j.asset)
    v.run("UPDATE assets SET state='extracting' WHERE id=?",j.asset)
    return j
  })
  if(!job) return false
  const id=job.asset
  function current() {
    const a=v.status(job,id,job)
    check(v.one('SELECT 1 FROM jobs WHERE asset=? AND token=?',id,job.token),'stale_version',409)
    check(a.policy.processing!=='local' || v.deployment==='device','local_required')
    return a
  }
  try {
    const a=current(),p=a.policy
    check(a.mediaType==='text/plain' && a.size<=4*1024*1024,'unsupported')
    const decoder=new TextDecoder('utf-8',{fatal:true})
    let text=''
    for await(const chunk of v.stream(job,id,{pin:job})) text+=decoder.decode(chunk,{stream:true})
    text+=decoder.decode()
    check(!text.includes('\0') && !/^\s*<(?:!doctype|html|svg|script)\b/i.test(text),'unsupported')
    const parts=segments(text)
    v.tx(()=>{
      current()
      v.run("UPDATE jobs SET state='indexing' WHERE asset=?",id)
      v.run("UPDATE assets SET state='indexing' WHERE id=?",id)
    })
    const embeddings=[]
    let failure=null
    if(p.ai_search!=='off') {
      current()
      if(!v.model) failure='provider_unavailable'
      else if(v.model.revision!==job.model) failure='stale'
      else {
        try { for(const part of parts) {current(); embeddings.push(await v.model.embed(part))} }
        catch {failure='provider_unavailable'}
        if(!failure && !embeddings.some(Boolean)) failure='unsupported'
      }
    }
    v.tx(()=>{
      current()
      let bytes=0
      for(const [i,body] of parts.entries()) {
        if(p.database==='fulltext') {
          v.run('INSERT INTO segments VALUES (?,?,?,?)',id,job.revision,i,body)
          bytes+=Buffer.byteLength(body)
        }
        if(!failure && embeddings[i]) {
          const vector=Buffer.from(embeddings[i].buffer)
          v.run('INSERT INTO vectors VALUES (?,?,?,?,?,?)',id,job.revision,i,body,job.model,vector)
          bytes+=Buffer.byteLength(body)+vector.length
        }
      }
      v.run('UPDATE assets SET state=?,derivativeBytes=? WHERE id=?',failure??'ready',bytes,id)
      v.run('UPDATE jobs SET state=? WHERE asset=?',failure??'ready',id)
    })
  } catch(e) {
    const state=['unsupported','local_required','forbidden'].includes(e.code)?e.code:'failed'
    v.tx(()=>{
      const result=v.run('UPDATE jobs SET state=? WHERE asset=? AND token=?',state,id,job.token)
      if(result.changes) v.run('UPDATE assets SET state=? WHERE id=? AND revision=?',state,id,job.revision)
    })
  }
  return true
}

export function search(v,ctx,q,kind) {
  v.authorize(ctx)
  check(typeof q==='string' && q.length<=512 && q.trim() && ['metadata','lexical','semantic','hybrid'].includes(kind),'invalid_query')
  const scope=[ctx.workspace,ctx.principal,Date.now()]
  const filter=`a.workspace=? AND a.principal=? AND a.deleted IS NULL AND (a.expires IS NULL OR a.expires>?)
    AND (json_extract(a.policy,'$.processing')!='local' OR ?='device')`
  const ai=kind==='semantic'||kind==='hybrid'
  const hits=new Map()
  function merge(rows) {
    const seen=new Set()
    for(const row of rows) {
      if(seen.has(row.id)) continue
      seen.add(row.id)
      const hit=hits.get(row.id)??{...row,score:0}
      hit.score+=1/(60+seen.size)
      hits.set(row.id,hit)
      if(seen.size>=50) break
    }
  }
  if(kind==='metadata') {
    merge(v.all(`SELECT a.id,a.revision,0 ordinal,a.name body FROM assets a WHERE a.workspace=? AND a.principal=?
      AND a.deleted IS NULL AND (a.expires IS NULL OR a.expires>?) AND json_extract(a.policy,'$.database')!='off'
      AND instr(lower(a.name),lower(?)) ORDER BY a.id LIMIT 50`,...scope,q))
  } else {
    if(ai && !v.model) throw unavailable()
    if(kind==='lexical'||kind==='hybrid') {
      const terms=words(q).slice(0,32).map(t=>'"'+t+'"').join(' OR ')
      if(terms) merge(v.all(`SELECT a.id,a.revision,s.ordinal,s.body FROM segments s
        JOIN assets a ON a.id=s.asset AND a.revision=s.revision WHERE ${filter}
        AND json_extract(a.policy,'$.database')='fulltext'
        ${ai?"AND json_extract(a.policy,'$.ai_search')='hybrid' AND a.state='ready' AND EXISTS (SELECT 1 FROM jobs j WHERE j.asset=a.id AND j.model=?)":''}
        AND segments MATCH ? ORDER BY rank,a.id LIMIT 200`,...scope,v.deployment,...(ai?[v.model.revision]:[]),terms))
    }
    if(ai) {
      const query=v.model.embed(q)
      const candidates=[]
      if(query) {
        const rows=v.db.prepare(`SELECT a.id,a.revision,s.ordinal,s.body,s.embedding FROM vectors s
          JOIN assets a ON a.id=s.asset AND a.revision=s.revision WHERE ${filter} AND a.state='ready'
          AND json_extract(a.policy,'$.ai_search') IN (${kind==='hybrid'?"'hybrid'":"'semantic','hybrid'"})
          AND s.model=?`).iterate(...scope,v.deployment,v.model.revision)
        for(const {embedding,...row} of rows) {
          const vec=new Float32Array(embedding.slice().buffer)
          check(vec.length===query.length,'stale_index',409)
          const similarity=vec.reduce((sum,x,i)=>sum+x*query[i],0)
          if(similarity>0) candidates.push({...row,similarity})
          if(candidates.length>200) candidates.sort((a,b)=>b.similarity-a.similarity).length=100
        }
      }
      merge(candidates.sort((a,b)=>b.similarity-a.similarity))
    }
  }
  const items=[]
  for(const hit of [...hits.values()].sort((a,b)=>b.score-a.score).slice(0,10)) {
    const a=v.status(ctx,hit.id,hit)
    const p=a.policy
    check(ai?p.ai_search!=='off':p.database!=='off','stale_version',409)
    items.push({id:a.id,name:p.database==='off'?'':a.name,score:hit.score,
      snippet:hit.body.slice(0,240),citation:[a.id,a.version,a.revision,hit.ordinal].join(':')})
  }
  return {items}
}
