import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync, mkdirSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compareFiles} from '../tools/compare.mjs'

function fixture(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'bv-compare-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const a=join(dir,'left-secret.txt'), b=join(dir,'right-secret.txt'),cache=join(dir,'cache')
  return {a,b,dir,cache,options:{cache,workspace:'alpha'}}
}
const posix={skip:process.platform==='win32' && 'Needs POSIX O_NOFOLLOW'}

test('compare skips bytes on different sizes, verifies empty and multiblock matches',posix,async t=>{
  const {a,b}=fixture(t)
  writeFileSync(a,'')
  writeFileSync(b,'x')
  assert.deepEqual(await compareFiles(a,b),{equal:false,reason:'size',bytesRead:0})
  writeFileSync(b,'')
  assert.equal((await compareFiles(a,b)).equal,true)
  const bytes=Buffer.alloc(1000003,19)
  writeFileSync(a,bytes)
  writeFileSync(b,bytes)
  const match=await compareFiles(a,b)
  assert.equal(match.equal,true)
  assert.equal(match.bytesRead,bytes.length*2)
  bytes[bytes.length-1]=18
  writeFileSync(b,bytes)
  assert.equal((await compareFiles(a,b)).equal,false)
})
test('optional SQLite hints are scoped, fresh, never proof, and can be overwritten safely',posix,async t=>{
  const {a,b,cache,options}=fixture(t)
  const text='private test'
  writeFileSync(a,text)
  writeFileSync(b,text)
  const hint={...options,hintOnly:true}
  assert.equal((await compareFiles(a,b,hint)).cacheHint,'unknown')
  assert.equal((await compareFiles(a,b,options)).equal,true)
  assert.equal(statSync(cache).mode&0o077,0)
  const warm=await compareFiles(a,b,hint)
  assert.equal(warm.equal,null)
  assert.equal(warm.bytesRead,0)
  assert.equal(warm.cacheHint,'likely_equal')
  assert.equal((await compareFiles(a,b,{...hint,workspace:'beta'})).cacheHint,'unknown')
  writeFileSync(b,'PRIVATE TEST')
  assert.equal((await compareFiles(a,b,hint)).cacheHint,'unknown')
  assert.equal((await compareFiles(a,b,options)).equal,false)
  assert.equal((await compareFiles(a,b,hint)).cacheHint,'likely_different')
  const dbPath=join(cache,'compare.sqlite')
  const db=new DatabaseSync(dbPath)
  try {
    db.exec("UPDATE fingerprints SET digest=zeroblob(32)")
    assert.match(db.prepare('EXPLAIN QUERY PLAN SELECT digest FROM fingerprints WHERE workspace=? AND source=? AND revision=?').get('a','b','c').detail,/SEARCH/)
  } finally {db.close()}
  const corrupt=await compareFiles(a,b,options)
  assert.equal(corrupt.cacheHint,'likely_equal')
  assert.equal(corrupt.equal,false)
  const raw=readFileSync(dbPath)
  for(const token of [a,b,text,createHash('sha256').update(text).digest()])
    assert.ok(!raw.includes(token))
})
test('compare rejects links, FIFO, unauthorised cache paths and invalid workspaces',posix,async t=>{
  const {a,b,cache,dir,options}=fixture(t)
  writeFileSync(a,'safe')
  symlinkSync(a,b)
  await assert.rejects(compareFiles(a,b),/invalid_source/)
  rmSync(b)
  assert.equal(spawnSync('mkfifo',[b]).status,0)
  await assert.rejects(compareFiles(a,b),/invalid_source/)
  rmSync(b)
  writeFileSync(b,'safe')
  await assert.rejects(compareFiles(a,b,{cache}),/invalid_options/)
  await assert.rejects(compareFiles(a,b,{...options,workspace:'../z'}),/invalid_options/)
  await assert.rejects(compareFiles(a,b,{hintOnly:true}),/invalid_options/)
  symlinkSync(dir,cache)
  await assert.rejects(compareFiles(a,b,options),/invalid_cache/)
  rmSync(cache)
  mkdirSync(cache,{mode:0o700})
  symlinkSync(a,join(cache,'compare.sqlite'))
  await assert.rejects(compareFiles(a,b,options),/invalid_cache/)
  assert.equal(readFileSync(a,'utf8'),'safe')
})
test('compare command and failure output redact names and hashes',posix,t=>{
  const {a,b}=fixture(t)
  const run=()=>spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',
    'import {compareCommand} from "./tools/compare.mjs";await compareCommand(process.argv.slice(1))','--',a,b,'--json'],
    {encoding:'utf8',timeout:5000})
  const missing=run()
  assert.notEqual(missing.status,0)
  assert.ok(!(missing.stderr+missing.stdout).includes(a))
  writeFileSync(a,'sensitive')
  writeFileSync(b,'sensitive')
  const res=run()
  assert.equal(res.status,0,res.stderr)
  assert.equal(JSON.parse(res.stdout).equal,true)
  assert.ok(!/secret|sensitive|[a-f0-9]{64}/.test(res.stdout))
})

test('refuses to migrate unrelated SQLite files or compare its own cache',posix,async t=>{
  const {a,b,cache,options}=fixture(t)
  writeFileSync(a,'report')
  writeFileSync(b,'report')
  mkdirSync(cache,{mode:0o700})
  const dbPath=join(cache,'compare.sqlite')
  writeFileSync(dbPath,'',{mode:0o600})
  const db=new DatabaseSync(dbPath)
  db.exec('CREATE TABLE unrelated(note)')
  db.close()
  const before=readFileSync(dbPath)
  await assert.rejects(compareFiles(a,b,options),/invalid_cache/)
  assert.ok(before.equals(readFileSync(dbPath)))
  rmSync(dbPath)
  await compareFiles(a,b,options)
  await assert.rejects(compareFiles(dbPath,dbPath,options),/invalid_cache/)
})

test('changing the source while streaming cannot produce a verified result',posix,async t=>{
  const {a,b}=fixture(t)
  writeFileSync(a,Buffer.alloc(1024*1024))
  writeFileSync(b,Buffer.alloc(1024*1024))
  const handle=await (await import('node:fs/promises')).open(a,'r')
  const proto=Object.getPrototypeOf(handle)
  const read=proto.read
  await handle.close()
  let mutated=false
  t.mock.method(proto,'read',async function(...args) {
    const result=await read.apply(this,args)
    if(!mutated) {
      mutated=true
      writeFileSync(a,Buffer.alloc(1024*1024+1))
    }
    return result
  })
  await assert.rejects(compareFiles(a,b),/source_changed/)
})
