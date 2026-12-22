import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isAbsolute } from 'node:path'
import { existsSync } from 'node:fs'
import { check, VaultError } from './policy.mjs'
import { FRAME, integrity } from './codec.mjs'

const defaultPath=fileURLToPath(new URL('../target/release/bv-engine',import.meta.url))
const empty=Buffer.alloc(0)

// Single-flight, private local pipe. No shell, environment secrets or temporary plaintext files.
// One encoder per request worker and a separate decoder so a slow upload cannot stall a seek.
class Pipe {
  constructor(path) {
    this.path=path
    this.next=Promise.resolve()
  }
  exclusive(fn) {
    const done=this.next.then(fn)
    this.next=done.catch(()=>{})
    return done
  }
  start() {
    const proc=spawn(this.path,[],{env:{},stdio:['pipe','pipe','ignore']})
    this.proc=proc
    proc.once('error',()=>proc.stdout.destroy())
    proc.stdin.on('error',()=>proc.stdout.destroy())
    this.reader=proc.stdout[Symbol.asyncIterator]()
    this.tail=empty
  }
  async read(n) {
    const data=Buffer.allocUnsafe(n)
    for(let pos=0;pos<n;) {
      if(!this.tail.length) {
        const part=await this.reader.next()
        check(!part.done,'engine_unavailable',503)
        this.tail=part.value
      }
      const size=this.tail.copy(data,pos,0,n-pos)
      pos+=size
      this.tail=this.tail.subarray(size)
    }
    return data
  }
  async call(op,input=empty,expected=0) {
    check(!this.closed,'engine_closed',503)
    if(!this.proc) this.start()
    const timer=setTimeout(()=>this.proc?.kill(),30000)
    try {
      const header=Buffer.alloc(9)
      header[0]=op
      header.writeUInt32LE(input.length,1)
      header.writeUInt32LE(expected,5)
      this.proc.stdin.write(header)
      if(input.length) this.proc.stdin.write(input)
      const reply=await this.read(70)
      const length=reply.readUInt32LE(2)
      integrity(reply[0]===0 && reply[1]<=1 && length<=FRAME+65536)
      const bytes=await this.read(length)
      return {bytes,codec:reply[1]?'gzip':'identity',sha256:reply.toString('hex',6,38),checksum:reply.toString('hex',38,70)}
    } catch(e) {
      this.proc?.kill()
      this.proc=null
      if(e instanceof VaultError) throw e
      throw new VaultError('engine_unavailable',503)
    } finally {clearTimeout(timer)}
  }
  close(){ this.closed=true;this.proc?.stdin.end() }
}
export class NativeEngine {
  constructor(path=process.env.BV_ENGINE_PATH??defaultPath) {
    check(isAbsolute(path) && existsSync(path),'engine_unavailable',503)
    this.writer=new Pipe(path)
    this.reader=new Pipe(path)
  }
  upload(fn) {
    return this.writer.exclusive(async()=>{
      await this.writer.call(5)
      return fn({
        encode:async(raw,compress)=>{
          const {bytes,...info}=await this.writer.call(compress?1:0,raw)
          return {bytes,info:{...info,stored:bytes.length,length:raw.length}}
        },
        finish:async()=> (await this.writer.call(4)).sha256
      })
    })
  }
  async decode(bytes,part) {
    integrity(['gzip','identity'].includes(part.codec) && part.length>0 && part.length<=FRAME &&
      part.stored===bytes.length && bytes.length<=FRAME+65536)
    const result=await this.reader.exclusive(()=>this.reader.call(part.codec==='gzip'?2:3,bytes,part.length))
    integrity(result.bytes.length===part.length && result.sha256===part.sha256 && result.checksum===part.checksum)
    return result.bytes
  }
  close(){this.writer.close();this.reader.close()}
}
