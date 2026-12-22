// Only the command constructors are local. The runner signs requests using
// system curl and sends real S3 operations to its disposable Docker bucket.
import {randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {Vault} from '../src/vault.mjs'
import {replica,s3Store,replicateAsset} from '../tools/replica.mjs'
import {parquetFooter} from '../packages/sdk/parquet.mjs'
import {ffmpegAudio} from '../tools/ffmpeg.mjs'
const opaque=()=>randomBytes(16).toString('hex')
export async function drill(send,bucket,folder) {
  const keys=new Set()
  const operations={get:0,put:0,precondition:0,delete:0}
  class PutObjectCommand {constructor(input){this.input=input}}
  class GetObjectCommand extends PutObjectCommand {}
  const client={async send(command,{abortSignal}) {
    abortSignal.throwIfAborted()
    const {Key,Bucket,Body,IfNoneMatch}=command.input
    assert.equal(Bucket,bucket)
    const key=bucket+'/'+Key
    const get=command instanceof GetObjectCommand
    if(!get) {assert.equal(IfNoneMatch,'*');keys.add(key)}
    operations[get?'get':'put']++
    const result=send(get?'GET':'PUT',key,Body,undefined,!get)
    if(result.code===412) operations.precondition++
    if(result.code!==200) throw Object.assign(Error('s3_status'),{status:result.code})
    if(get) return {Body:new Blob([result.body]).stream(),ContentLength:result.body.length}
    return {}
  }}
  const store=s3Store({client,bucket,profile:'aws',commands:{PutObjectCommand,GetObjectCommand}})
  const vault=new Vault(join(folder,'synthetic-vault'))
  const ctx={workspace:'team',principal:'qa'}
  const result={operations}
  try {
    vault.grant(ctx)
    for(const [name,bytes] of [['media',randomBytes(2*1024*1024+509)],
      ['text',Buffer.from('Hello CORAL. '.repeat(150000))],
      ['parquet',readFileSync('fixtures/parquet/alltypes_plain.parquet')],
      ['audio',readFileSync('fixtures/media/tone.flac')]]) {
      const a=await vault.put(ctx,[bytes],{name,policy:{processing:'self_hosted'}})
      const copy=replica({store,scope:opaque(),snapshot:opaque()})
      const save=()=>replicateAsset(copy,vault,ctx,a.id,{authorize:async()=>true})
      const first=await save()
      assert.deepEqual(await save(),first)
      let granted=true
      const source=await copy.open({manifestSha256:first.manifestSha256,authorize:async()=>granted?vault.status(ctx,a.id):null})
      if(name==='media'||name==='text'){
        const offset=(1<<20)-5
        const previous=operations.get
        assert.deepEqual(Buffer.from(await source.readAt(offset,12)),bytes.subarray(offset,offset+12))
        assert.equal(operations.get-previous,2)
      }
      if(name==='parquet') assert.equal((await parquetFooter(source)).length,bytes.readUInt32LE(bytes.length-8))
      if(name==='audio'){
        let frames=0
        for await(const packet of ffmpegAudio(source,{authorize:async()=>true,duration:1,rate:48000,channels:2})) frames+=packet.frames
        assert.equal(frames,48000)
        result.audioFrames=frames
      }
      assert.deepEqual(Buffer.from(await new Response(source.stream()).arrayBuffer()),bytes)
      granted=false
      await assert.rejects(source.readAt(0,1),{code:'forbidden'})
      result[name]={bytes:bytes.length,objects:first.objects,exact:true,deniedAfterRevocation:true}
    }
    assert.ok(operations.precondition>0)
    return result
  } finally {
    vault.close()
    for(const key of keys) {
      assert.ok([200,204,404].includes(send('DELETE',key).code))
      operations.delete++
    }
  }
}
