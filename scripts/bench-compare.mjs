// Compare code paths with generated data only. No private corpus is accepted.
import {compareFiles} from '../tools/compare.mjs'
import {mkdtempSync, writeFileSync, rmSync, realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

const root=mkdtempSync(join(realpathSync(tmpdir()),'bv-compare-bench-'))
try {
  const a=join(root,'a'), b=join(root,'b'), c=join(root,'c')
  const data=Buffer.alloc(8*1024*1024,11)
  writeFileSync(a,data)
  writeFileSync(b,data)
  writeFileSync(c,'different')
  const options={cache:join(root,'cache'),workspace:'bench'}
  const trials=[
    {label:'size',right:c,options:{},equal:false},
    {label:'uncached',right:b,options:{},equal:true},
    {label:'verifiedCache',right:b,options,equal:true},
    {label:'hint',right:b,options:{...options,hintOnly:true},equal:null}
  ]
  const results={}
  await compareFiles(a,b,options)
  for (let i=-1;i<11;++i) {
    const key=trial=>createHash('sha256').update(i+'/'+trial.label).digest('hex')
    for (const trial of [...trials].sort((x,y)=>key(x).localeCompare(key(y)))) {
      const t=performance.now()
      const decision=await compareFiles(a,trial.right,trial.options)
      const elapsed=performance.now()-t
      if (decision.equal!==trial.equal) throw Error('Comparison failed')
      results[trial.label]??={times:[],...decision}
      if (i>=0) results[trial.label].times.push(elapsed)
    }
  }
  for (const row of Object.values(results)) {
    row.medianMs=Number(row.times.sort((a,b)=>a-b)[5].toFixed(3))
    delete row.times
  }
  console.log(JSON.stringify({corpus:'synthetic',fileBytes:data.length,repetitions:11,results},null,2))
} finally {
  rmSync(root,{recursive:true,force:true})
}
