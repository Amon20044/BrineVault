import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Vault } from '../src/vault.mjs'
export const owner = {workspace:'coral',principal:'owner'}
export function setup(t, options) {
  const dir = mkdtempSync(join(tmpdir(),'bv-test-'))
  const vault = new Vault(dir, options)
  vault.grant(owner)
  // Stop application workers before removing their catalog. Separate Node
  // after-hooks run in registration order, so the booting thread could race rm.
  const services=[]
  t.after(async()=>{
    try { for(const service of services.reverse()) await service.close() }
    finally { vault.close(); rmSync(dir,{recursive:true,force:true,maxRetries:3}) }
  })
  return {vault,dir,track:service=>services.push(service)}
}
export const collect = async stream => Buffer.concat(await Array.fromAsync(stream))
