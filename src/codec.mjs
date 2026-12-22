import { createHash, randomBytes } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { isUtf8 } from 'node:buffer'
import { constants, closeSync, fstatSync, fsyncSync, openSync, readSync, writeFileSync } from 'node:fs'
import { check, VaultError } from './policy.mjs'

export const FRAME = 1 << 20
export const MAX_PARTS = 65536
export const uid = () => randomBytes(16).toString('hex')
export const hash = data => createHash('sha256').update(data).digest('hex')
export const integrity = ok => check(ok,'integrity',422)

export function fileSync(path,data) {
  const fd=openSync(path,'wx',0o600)
  try { writeFileSync(fd,data); fsyncSync(fd) } finally { closeSync(fd) }
}
export function syncDir(path) {
  if(process.platform==='win32') return
  const fd=openSync(path,'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
export function storedBytes(path,p) {
  integrity(Number.isSafeInteger(p.stored) && p.stored>0 && p.stored<=FRAME+65536)
  let fd
  try {
    fd=openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat=fstatSync(fd)
    integrity(stat.isFile() && stat.size===p.stored)
    const bytes=Buffer.allocUnsafe(p.stored)
    for(let off=0;off<bytes.length;) {
      const n=readSync(fd,bytes,off,bytes.length-off,null)
      integrity(n>0)
      off+=n
    }
    integrity(hash(bytes)===p.checksum)
    return bytes
  } catch(e) {
    if(e.code==='ENOENT') throw new VaultError('missing_object',422)
    throw e
  } finally { if(fd!==undefined) closeSync(fd) }
}
export function decode(bytes,p) {
  integrity(p.length>0 && p.length<=FRAME && bytes.length===p.stored && hash(bytes)===p.checksum)
  let result
  try {
    if(p.codec==='identity') result=bytes
    else if(p.codec==='gzip') result=gunzipSync(bytes,{maxOutputLength:p.length})
    else throw new VaultError('unknown_codec',422)
  } catch(e) {
    if(e instanceof VaultError) throw e
    throw new VaultError('decode_failed',422)
  }
  integrity(result.length===p.length && hash(result)===p.sha256)
  return result
}
export function media(bytes) {
  const magic=bytes.subarray(0,8).toString('hex')
  if(magic.startsWith('50415231')) return 'application/vnd.apache.parquet'
  if(magic.startsWith('50415245')) return 'application/octet-stream'
  if(magic.startsWith('664c6143')) return 'audio/flac'
  if(magic.startsWith('4f676753')) return 'application/ogg'
  if(magic.startsWith('52494646') && bytes.subarray(8,12).toString('ascii')==='WAVE') return 'audio/wav'
  if(magic.startsWith('494433')||/^ff(f[ab32]|e[32])/.test(magic)) return 'audio/mpeg'
  if(/^fff[19]/.test(magic)) return 'audio/aac'
  if(magic.endsWith('66747970') && /^M4[AB] /.test(bytes.subarray(8,12).toString('ascii'))) return 'audio/mp4'
  if(magic.startsWith('89504e470d0a1a0a')) return 'image/png'
  if(magic.startsWith('ffd8ff')) return 'image/jpeg'
  if(magic.startsWith('255044462d')) return 'application/pdf'
  if(magic.startsWith('504b0304')) return 'application/zip'
  if(magic.startsWith('1f8b')) return 'application/gzip'
  if(magic.endsWith('66747970') && bytes.length>=12) return 'video/mp4'
  if(magic.startsWith('1a45dfa3')) return 'video/webm'
  if(!bytes.includes(0) && [0,1,2,3].some(n=>n<=bytes.length && isUtf8(bytes.subarray(0,bytes.length-n)))) return 'text/plain'
  return 'application/octet-stream'
}
// Encoded media and columnar data must stay seekable. Charge extra codec bytes before switching.
export function encode(raw,type,choice='auto') {
  let bytes=raw, codec='identity'
  if(choice==='gzip' || (choice==='auto' && type==='text/plain' && raw.length>=64)) {
    const zipped=gzipSync(raw,{level:6})
    if(raw.length-zipped.length-8>=Math.max(32,raw.length*.03)) { bytes=zipped; codec='gzip' }
  }
  const info={codec,stored:bytes.length,checksum:hash(bytes),sha256:hash(raw),length:raw.length}
  integrity(decode(bytes,info).equals(raw))
  return {bytes,info}
}
export async function* frames(source,frameSize=FRAME) {
  let buffer=Buffer.allocUnsafe(frameSize),used=0
  for await(const input of source) {
    check(input instanceof Uint8Array,'expected_bytes')
    for(let i=0;i<input.length;) {
      const n=Math.min(frameSize-used,input.length-i)
      buffer.set(input.subarray(i,i+n),used)
      used+=n; i+=n
      if(used===frameSize) { yield buffer; buffer=Buffer.allocUnsafe(frameSize); used=0 }
    }
  }
  if(used) yield buffer.subarray(0,used)
}
export function validate(m) {
  integrity(m.format===1 && Array.isArray(m.parts) && m.parts.length<=MAX_PARTS &&
    /^[0-9a-f]{64}$/.test(m.sha256) && !('base' in m) && !('dictionary' in m) && !('encryption' in m))
  let offset=0
  for(const [index,p] of m.parts.entries()) {
    integrity(p.index===index && p.offset===offset && Number.isSafeInteger(p.length) && p.length>0 && p.length<=FRAME &&
      Number.isSafeInteger(p.stored) && p.stored>0 && p.stored<=FRAME+65536 &&
      /^[0-9a-f]{32}$/.test(p.key) && /^[0-9a-f]{64}$/.test(p.sha256) && /^[0-9a-f]{64}$/.test(p.checksum) &&
      (p.codec==='gzip'||(p.codec==='identity' && p.length===p.stored)) &&
      !('base' in p) && !('dictionary' in p) && !('encryption' in p))
    offset+=p.length
  }
  integrity(m.size===offset)
  return m
}
