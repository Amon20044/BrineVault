import { spawnSync } from 'node:child_process'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir,cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Vault } from '../src/vault.mjs'
import assert from 'node:assert/strict'

const child=process.argv[2]
const mib=1<<20
if(!child) {
  const profiles={}
  for(const engine of ['node','rust']) {
    const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),engine],{encoding:'utf8',timeout:180000})
    if(r.status!==0) throw Error('engine_benchmark_failed_'+engine)
    profiles[engine]=JSON.parse(r.stdout)
  }
  console.log(JSON.stringify({cpu:cpus()[0].model,platform:process.platform,arch:process.arch,node:process.version,
    fixture:'8 MiB UTF-8 and 8 MiB pseudorandom per iteration',warmup:1,repetitions:5,profiles},null,2))
} else {
  const dir=mkdtempSync(join(tmpdir(),'bv-profile-'))
  const v=new Vault(dir,{engine:child,model:null}),ctx={workspace:'bench',principal:'local'}
  const rows=[]
  try {
    v.grant(ctx)
    for(let n=0;n<6;n++) {
      for(const kind of n%2?['media','text']:['text','media']) {
        const first=Buffer.alloc(mib,'campaign storyboard revisions '+n+'\n')
        const data=Array.from({length:8},(_,i)=>{
          const b=kind==='text'?Buffer.from(first):createHash('shake256',{outputLength:mib}).update(n+'/'+i).digest()
          if(kind==='text') b.write('shot'+i+' ')
          return b
        })
        const t=performance.now()
        const a=await v.put(ctx,data,{name:kind})
        const saved=performance.now()
        assert.equal(a.stored<a.size,kind==='text')
        let count=0,firstAt
        for await(const bytes of v.stream(ctx,a.id)) {
          firstAt??=performance.now()
          assert.ok(bytes.equals(data[count++]))
        }
        assert.equal(count,data.length)
        if(n) rows.push({kind,writeMs:saved-t,readMs:performance.now()-saved,firstMs:firstAt-saved})
        v.remove(ctx,a.id);v.gc()
      }
    }
    const summary={}
    for(const kind of ['media','text']) {
      const times=rows.filter(r=>r.kind===kind)
      summary[kind]=Object.fromEntries(['writeMs','readMs','firstMs'].map(key=>[key,Number(times.map(r=>r[key]).sort((a,b)=>a-b)[2].toFixed(3))]))
    }
    const pids=[v.engine?.writer.proc?.pid,v.engine?.reader.proc?.pid].filter(Boolean)
    const helperRss=pids.map(pid=>Number(spawnSync('ps',['-o','rss=','-p',String(pid)],{encoding:'utf8'}).stdout.trim()))
    console.log(JSON.stringify({medians:summary,nodePeakKiB:process.resourceUsage().maxRSS,helperFinalKiB:helperRss}))
  } finally { v.close();rmSync(dir,{recursive:true,force:true}) }
}
