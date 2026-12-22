// No registry credentials or publish step. Only the just-built first-party tarball is installed.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const tmp=mkdtempSync(join(tmpdir(),'bv-install-'))
function run(cmd,args,cwd=tmp) {
  const child=spawnSync(cmd,args,{cwd,encoding:'utf8',timeout:120000,env:{
    PATH:process.env.PATH,HOME:tmp,npm_config_cache:join(tmp,'cache'),npm_config_offline:'true',
    npm_config_audit:'false',npm_config_fund:'false',npm_config_ignore_scripts:'true'
  }})
  if(child.status!==0) throw Error(child.stderr.slice(-1400)||'command_failed')
  return child.stdout
}
try {
  const [result]=JSON.parse(run('npm',['pack','--json','--pack-destination',tmp],process.cwd()))
  assert.equal(result.bundled.length,0)
  assert.ok(!result.files.some(f=>/(^|\/)(target|private|local-results|\.env|\.mnc)(\/|$)/.test(f.path)))
  for(const path of ['packages/sdk/gzip.wasm','models/glove50.sqlite','LICENSE','NOTICE','browser-codec/src/lib.rs'])
    assert.ok(result.files.some(f=>f.path===path),path)
  assert.ok(!result.files.some(f=>f.path.match(/(\.zip$|\.tar\.|node_modules|^fixtures|^private|^tests)/)))
  writeFileSync(join(tmp,'package.json'),'{"type":"module","private":true}')
  run('npm',['install','--offline','--ignore-scripts','./'+result.filename])
  writeFileSync(join(tmp,'consumer.mjs'),`
    import {Vault,BrineVault,parquetFooter} from 'brinevault'
    import assert from 'node:assert/strict'
    import {randomBytes} from 'node:crypto'
    import {serve} from 'brinevault/server'
    import {readFileSync} from 'node:fs'
    for(const entry of ['sdk','browser','node','server','compare','projections','plugin','coral','cloudflare','replica','media','ffmpeg','aws'])
      assert.ok(Object.keys(await import('brinevault/'+entry)).length)
    const token=randomBytes(32).toString('hex')
    const live=await serve({dir:'storage',port:0,credentials:[{token,workspace:'sample',principal:'user'}]})
    try {
      const baseUrl='http://127.0.0.1:'+live.server.address().port
      const client=new BrineVault({baseUrl,token})
      const data=Buffer.from('campaign'.repeat(60000))
      const a=await client.put(data,{name:'notes'})
      assert.ok(a.stored<data.length)
      assert.deepEqual(Buffer.concat(await Array.fromAsync(client.stream(a.id))),data)
      const note=await client.put(Buffer.from('automobile transport road'),{name:'note',policy:{ai_search:'semantic',processing:'self_hosted'}})
      for(let i=0;i<80&&(await client.status(note.id)).state!=='ready';i++) await new Promise(r=>setTimeout(r,50))
      assert.equal((await client.search('car',{kind:'semantic'})).items[0]?.id,note.id)
      const table=readFileSync('sample.parquet')
      const b=await client.put(table,{name:'data.parquet'})
      const file=await client.openFile(b.id)
      const footer=await parquetFooter(file)
      assert.equal(footer.length,table.readUInt32LE(table.length-8))
      assert.deepEqual(Buffer.from(footer.metadata),table.subarray(footer.offset,-8))
      assert.equal((await fetch(baseUrl+'/sdk/gzip.wasm')).status,200)
      assert.equal((await fetch(baseUrl+'/')).status,200)
    } finally {await live.close()}
  `)
  copyFileSync('fixtures/parquet/alltypes_plain.parquet',join(tmp,'sample.parquet'))
  run(process.execPath,['consumer.mjs'])
  const bv=join(tmp,'node_modules/.bin/bv')
  assert.equal(JSON.parse(run(bv,['init','--json'])).initialized,true)
  assert.equal(JSON.parse(run(bv,['doctor','--json'])).ok,true)
  run('npm',['uninstall','--offline','--ignore-scripts','brinevault'])
  console.log(JSON.stringify({installed:true,verified:true,uninstalled:true,files:result.entryCount,bytes:result.size,integrity:result.integrity}))
} finally {rmSync(tmp,{recursive:true,force:true})}
