import {mkdtempSync,rmSync,statfsSync,statSync,readdirSync} from 'node:fs'
import {tmpdir,cpus} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {Vault} from '../src/vault.mjs'
import assert from 'node:assert/strict'
const count=process.argv.includes('--nightly')?10240:1024
const unique=process.argv.includes('--unique')
const ctx={workspace:'scale',principal:'local'},size=1<<20
const space=statfsSync(tmpdir())
if(space.bavail*space.bsize < (unique?count:16)*size + 2**31) throw Error('insufficient_temporary_space')
const root=mkdtempSync(join(tmpdir(),'bv-scale-'))
const v=new Vault(root,{model:null})
const ms=n=>Number(n.toFixed(3))
try {
  v.grant(ctx)
  function generate(i) {
    const b=createHash('shake256',{outputLength:size}).update('synthetic-frame'+i).digest()
    if(!i) b.write('ftyp',4)
    return b
  }
  const ring=unique?null:Array.from({length:16},(_,i)=>generate(i))
  const frame=i=>ring?ring[i%16]:generate(i)
  function* source(){for(let i=0;i<count;i++) yield frame(i)}
  const start=performance.now()
  const a=await v.put(ctx,source(),{name:'media.bin'})
  const saved=performance.now()
  assert.equal(a.size,size*count)
  const seekMs=[]
  for(const offset of [0,a.size/2-2048,a.size-4096]){
    const began=performance.now()
    const read=Buffer.concat(await Array.fromAsync(v.stream(ctx,a.id,{range:{start:offset,end:offset+4095}})))
    seekMs.push(ms(performance.now()-began))
    const i=Math.floor(offset/size),x=offset%size
    assert.deepEqual(read,Buffer.concat([frame(i),frame(i+1)]).subarray(x,x+4096))
  }
  let n=0
  const readStart=performance.now()
  for await(const b of v.stream(ctx,a.id)) {assert.ok(b.equals(frame(n++)));if(n===3)break}
  for await(const b of v.stream(ctx,a.id,{range:{start:n*size,end:a.size-1}})) assert.ok(b.equals(frame(n++)))
  assert.equal(n,count)
  const verifyStart=performance.now()
  await v.verify(ctx,a.id)
  const finish=performance.now(),objects=join(root,'objects')
  const keys=readdirSync(objects)
  const payload=keys.reduce((sum,k)=>sum+statSync(join(objects,k)).size,0)
  assert.equal(keys.length,unique?count:16)
  assert.equal(payload,keys.length*size)
  console.log(JSON.stringify({
    fixture:unique?'independent synthetic frames':'16 cycling synthetic media frames',
    cpu:cpus()[0].model,platform:process.platform,arch:process.arch,node:process.version,
    size:a.size,objects:keys.length,payload,putMs:ms(saved-start),seekMs,
    readAndCompareMs:ms(verifyStart-readStart),verifyMs:ms(finish-verifyStart),readTwiceMs:ms(finish-saved),
    writeMiBs:ms(count*1000/(saved-start)),verifyMiBs:ms(count*1000/(finish-verifyStart)),
    nodePeakKiB:process.resourceUsage().maxRSS,engine:v.engine?'rust':'node',seeks:3,resumed:true,verified:true
  },null,2))
} finally {v.close();rmSync(root,{recursive:true,force:true})}
