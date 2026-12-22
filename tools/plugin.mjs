// Trusted application boundary. No server credentials, drivers or connections are created here.
import {coralAdapter} from '../examples/coral/adapter.mjs'

function requireValue(value,code) {
  if(!value)throw Object.assign(new Error(code),{code})
}
const key=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(s)
function address(scope,slot) {
  requireValue(key(scope?.workspace)&&key(scope?.principal)&&key(slot),'invalid_slot')
  return {workspace:scope.workspace,principal:scope.principal,slot}
}
function pin(value) {
  requireValue(typeof value?.id==='string'&&/^[a-f0-9]{32}$/.test(value.id)&&
    [value.version,value.revision].every(n=>Number.isSafeInteger(n)&&n>0),'invalid_reference')
  return {id:value.id,version:value.version,revision:value.revision}
}
const equal=(a,b)=>a?.id===b.id&&a.version===b.version&&a.revision===b.revision
function references(storage){
  async function get(scope,slot){
    const row=await storage.get(address(scope,slot))
    return row==null?null:pin(row)
  }
  return {
    get,
    async put(scope,slot,value,expected){
      const addr=address(scope,slot), next=pin(value)
      const changed=expected===undefined?await storage.insert(addr,next):await storage.change(addr,pin(expected),next)
      if(!changed)requireValue(equal(await get(addr,slot),next),'reference_conflict')
      return next
    },
    async remove(scope,slot,expected){return storage.remove(address(scope,slot),pin(expected))}
  }
}

export const referenceSchema=`CREATE TABLE IF NOT EXISTS brinevault_refs (
  workspace TEXT NOT NULL, principal TEXT NOT NULL, slot TEXT NOT NULL,
  id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version > 0),
  revision INTEGER NOT NULL CHECK (revision > 0),
  PRIMARY KEY(workspace, principal, slot)
)`

// Each mutation tests the old pointer in the same statement. The only SQL variation is
// the driver's placeholder syntax. Object identifiers are static and values are bound.
function sqlReferences(first,run,parameter){
  const where='workspace=? AND principal=? AND slot=?'
  const expected=where+' AND id=? AND version=? AND revision=?'
  const bind=sql=>{let i=0;return sql.replaceAll('?',()=>parameter(++i))}
  const values=x=>Object.values(x) // Only normalized address() and pin() objects reach here.
  return references({
    get:a=>first(bind('SELECT id, version, revision FROM brinevault_refs WHERE '+where),values(a)),
    insert:(a,p)=>run(bind('INSERT INTO brinevault_refs(workspace,principal,slot,id,version,revision) VALUES(?,?,?,?,?,?) ON CONFLICT(workspace,principal,slot) DO NOTHING'),[...values(a),...values(p)]),
    change:(a,p,n)=>run(bind('UPDATE brinevault_refs SET id=?,version=?,revision=? WHERE '+expected),[...values(n),...values(a),...values(p)]),
    remove:(a,p)=>run(bind('DELETE FROM brinevault_refs WHERE '+expected),[...values(a),...values(p)])
  })
}
export function sqliteReferences(db){
  return sqlReferences((q,v)=>db.prepare(q).get(...v),
    (q,v)=>db.prepare(q).run(...v).changes===1,()=>'?')
}
export function postgresReferences(client){
  return sqlReferences(async(q,v)=>(await client.query(q,v)).rows[0],
    async(q,v)=>(await client.query(q,v)).rowCount===1,n=>'$'+n)
}
export function d1References(db){
  return sqlReferences((q,v)=>db.prepare(q).bind(...v).first(),
    async(q,v)=>(await db.prepare(q).bind(...v).run()).meta.changes===1,()=>'?')
}
// A unique {workspace:1,principal:1,slot:1} index is required before writes.
export function mongoReferences(collection){
  function written(result){requireValue(result.acknowledged===true,'write_unacknowledged');return result}
  return references({
    get:a=>collection.findOne(a,{projection:{_id:0,id:1,version:1,revision:1}}),
    async insert(a,n){
      try {written(await collection.insertOne({...a,...n}));return true}
      catch(e){if(e.code===11000)return false;throw e}
    },
    async change(a,p,n){return written(await collection.updateOne({...a,...p},{$set:n})).matchedCount===1},
    async remove(a,p){return written(await collection.deleteOne({...a,...p})).deletedCount===1}
  })
}

/** Create once per authenticated request. A slot is an application-owned card or record ID. */
export function storagePlugin({client,references:refs,workspace,principal,authorize}){
  const scope={workspace,principal}
  requireValue(client&&refs&&typeof authorize==='function'&&key(workspace)&&key(principal),'invalid_plugin')
  async function allow(slot,action,id){
    const addr=address(scope,slot)
    requireValue(await authorize({...addr,action,id})===true,'access_denied')
  }
  function adapter(slot){
    return coralAdapter({client,orgId:workspace,principal,authorize:async({action,id})=>{
      await allow(slot,action==='collect'?'save':action,id)
      return true
    }})
  }
  async function checkCurrent(ref){
    const current=await client.status(ref.id)
    requireValue(current.workspace===workspace,'access_denied')
    requireValue(equal(current,ref),'stale_reference')
    return current
  }
  async function currentFor(slot){
    await allow(slot,'read')
    const ref=await refs.get(scope,slot)
    requireValue(ref,'reference_missing')
    await allow(slot,'read',ref.id)
    return checkCurrent(ref)
  }
  async function resolve(slot){return pin(await currentFor(slot))}
  return {
    resolve,
    async save(slot,source,options){
      requireValue(key(options?.requestId),'invalid_request_id')
      const ref=await adapter(slot).collect(source,options)
      await allow(slot,'save',ref.id)
      return refs.put(scope,slot,ref)
    },
    async attach(slot,value,expected){
      const ref=pin(value)
      await allow(slot,'attach',ref.id)
      if(expected!==undefined)await allow(slot,'unlink',pin(expected).id)
      return refs.put(scope,slot,pin(await checkCurrent(ref)),expected)
    },
    async stream(slot,signal){
      const current=await currentFor(slot)
      return client.stream(current.id,{expected:current,signal})
    },
    async unlink(slot,expected){
      const ref=pin(expected)
      await allow(slot,'unlink',ref.id)
      return refs.remove(scope,slot,ref)
    },
    async remember(slot,memory,options){return adapter(slot).remember(await resolve(slot),memory,options)},
    async context(slot,expected){
      const ref=await resolve(slot)
      if(expected!==undefined)requireValue(equal(ref,pin(expected)),'stale_reference')
      const result=await adapter(slot).context(ref)
      requireValue(equal(await resolve(slot),ref),'stale_reference')
      return result
    }
  }
}
