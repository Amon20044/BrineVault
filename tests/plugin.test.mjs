import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { checkReferences } from '../scripts/check-references.mjs'
import { setup } from './helpers.mjs'
import { serve } from '../src/server.mjs'
import { BrineVault } from '../packages/sdk/index.mjs'
import { sqliteReferences, d1References, mongoReferences, postgresReferences, referenceSchema, storagePlugin } from '../tools/plugin.mjs'

const actor={workspace:'studio',principal:'producer'}
const first={id:'a'.repeat(32),version:1,revision:1}
const next={...first,revision:2}
function sql(t,kind){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(referenceSchema)
  if(kind==='SQLite')return sqliteReferences(db)
  if(kind==='D1')return d1References({prepare(sql){
    const stmt=db.prepare(sql)
    return {bind:(...v)=>({first:async()=>stmt.get(...v)??null,run:async()=>({meta:stmt.run(...v)})})}
  }})
  return postgresReferences({async query(sql,values){
    // Exercise actual SQL and positional parameters against SQLite's compatible subset.
    assert.ok(sql.includes('$1') && !sql.includes(actor.workspace))
    const params=Object.fromEntries(values.map((x,i)=>['$'+(i+1),x]))
    const stmt=db.prepare(sql)
    if(sql.startsWith('SELECT'))return {rows:stmt.all(params)}
    return {rowCount:stmt.run(params).changes}
  }})
}
function mongo(){
  const docs=[]
  const find=q=>docs.findIndex(x=>Object.keys(q).every(k=>x[k]===q[k]))
  return mongoReferences({
    async findOne(q){return docs[find(q)]??null},
    async insertOne(d){
      if(find({workspace:d.workspace,principal:d.principal,slot:d.slot})>=0)throw Object.assign(Error(),{code:11000})
      docs.push({...d});return {acknowledged:true}
    },
    async updateOne(q,update){
      const i=find(q)
      if(i>=0)Object.assign(docs[i],update.$set)
      return {acknowledged:true,matchedCount:Number(i>=0)}
    },
    async deleteOne(q){
      const i=find(q)
      if(i>=0)docs.splice(i,1)
      return {acknowledged:true,deletedCount:Number(i>=0)}
    }
  })
}
for(const kind of ['SQLite','PostgreSQL','D1','MongoDB'])test(kind+' reference contract isolates workspaces and rejects stale writes',async t=>{
  const refs=kind==='MongoDB'?mongo():sql(t,kind)
  assert.deepEqual(await checkReferences(refs), {
    isolated:true, idempotent:true, concurrentWriters:2, winners:1, cleaned:true
  })
  const slot='campaign-1'
  assert.equal(await refs.get(actor,slot),null)
  assert.deepEqual(await refs.put(actor,slot,{...first,token:'omitted'}),first)
  assert.deepEqual(await refs.put(actor,slot,first),first)
  assert.deepEqual(await refs.get(actor,slot),first)
  for(const other of [{...actor,workspace:'other'},{...actor,principal:'viewer'}]){
    assert.equal(await refs.get(other,slot),null)
    assert.equal(await refs.remove(other,slot,first),false)
  }
  await assert.rejects(refs.put(actor,slot,next),{code:'reference_conflict'})
  await refs.put(actor,slot,next,first)
  await assert.rejects(refs.put(actor,slot,first,first),{code:'reference_conflict'})
  assert.equal(await refs.remove(actor,slot,first),false)
  assert.deepEqual(await refs.get(actor,slot),next)
  assert.equal(await refs.remove(actor,slot,next),true)
  await assert.rejects(refs.get(actor,{$ne:null}),{code:'invalid_slot'})
  await assert.rejects(refs.put(actor,slot,{...first,revision:Infinity}),{code:'invalid_reference'})
})
test('storage plugin accepts an existing DB binding and pins real HTTP reads',async t=>{
  const {dir,track}=setup(t)
  const token=randomBytes(32).toString('hex')
  const live=await serve({dir,port:0,credentials:[{...actor,token}]})
  track(live)
  const client=new BrineVault({baseUrl:'http://127.0.0.1:'+live.server.address().port,token})
  const references=sql(t,'D1')
  let allowed=true
  const app=storagePlugin({...actor,client,references,authorize:r=>allowed&&r.slot==='clip'&&r.workspace===actor.workspace})
  const data=Buffer.from('harbour at dawn')
  const opts={name:'brief.txt',requestId:'upload01'}
  const ref=await app.save('clip',data,opts)
  assert.deepEqual(await app.save('clip',data,opts),ref)
  assert.deepEqual(Buffer.concat(await Array.fromAsync(await app.stream('clip'))),data)
  await assert.rejects(app.resolve('other'),{code:'access_denied'})
  allowed=false
  await assert.rejects(app.resolve('clip'),{code:'access_denied'})
  await assert.rejects(app.unlink('clip',ref),{code:'access_denied'})
  allowed=true
  const current=await client.updatePolicy(ref.id,{database:'metadata'})
  await assert.rejects(app.resolve('clip'),{code:'stale_reference'})
  const pinned=await app.attach('clip',current,ref)
  assert.equal(await app.unlink('clip',ref),false)
  assert.equal(await app.unlink('clip',pinned),true)
  assert.equal((await client.verify(ref.id)).verified,true)
  await assert.rejects(app.resolve('clip'),{code:'reference_missing'})
  client.logout()
})
