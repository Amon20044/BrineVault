#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { basename, resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync, rmSync, constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { Vault } from './vault.mjs'
import { check, VaultError } from './policy.mjs'
import { doctor, backup } from './maintenance.mjs'
import { serve } from './server.mjs'

process.umask(0o077)
const [command,...args]=process.argv.slice(2)
const help=`BrineVault · Keep every byte. Choose what AI can find.

bv init --local ./vault [--workspace coral]
bv put FILE [--db off|metadata|fulltext] [--ai off|semantic|hybrid]
            [--processing local|self_hosted] [--codec auto|gzip|identity]
            [--frame-size 65536|262144|1048576] [--request-id KEY] [--replace ID]
bv list | info ID | versions ID | reference ID [--name NAME]
bv search QUERY [--kind metadata|lexical|semantic|hybrid]
bv policy ID [--db MODE] [--ai MODE] [--model-context on|off] [--days N]
bv reindex ID | verify ID | get ID --out NEW | export ID --out NEW_DIR
bv delete ID | gc [--dry-run] | doctor | backup --out NEW_DIR
bv serve [--demo] [--port 8787] [--workers 3] [--queue-limit 128] | grant --principal ID --role writer|reader|disabled
bv bench [--downloads --offline --dry-run] | compare FILE_A FILE_B [--cache DIR --workspace NAME]
bv import-url is disabled. Use an authorized source adapter.
Common options: --vault DIR (default ./vault), --workspace coral, --principal owner, --json`
const strings='local vault workspace principal db ai processing codec frame-size request-id replace name kind model-context days out port host role limit after workers queue-limit'.split(' ')
const options=Object.fromEntries(strings.map(k=>[k,{type:'string'}]))
for(const k of ['dry-run','json','overwrite','demo','help']) options[k]={type:'boolean'}
const output=x=>console.log(JSON.stringify(x,null,args.includes('--json')?0:2))

async function* source(file) {
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const before=await handle.stat({bigint:true})
    check(before.isFile(),'invalid_source')
    yield* handle.createReadStream({autoClose:false})
    const after=await handle.stat({bigint:true})
    check(before.size===after.size && before.ctimeNs===after.ctimeNs,'source_changed',409)
  } finally {await handle.close()}
}
async function main() {
  if(!command || command==='help' || command==='--help' || args.includes('--help')) return console.log(help)
  if(command==='bench') return (await import('./bench.mjs')).bench(args)
  if(command==='compare') return (await import('../tools/compare.mjs')).compareCommand(args)
  if(command==='import-url') throw new VaultError('url_import_disabled')
  const {values:o,positionals:[arg,...extra]}=parseArgs({args,options,allowPositionals:true})
  check(!extra.length,'invalid_arguments')
  const dir=resolve(o.local??o.vault??process.env.BV_VAULT??'./vault')
  const ctx={workspace:o.workspace??process.env.BV_WORKSPACE??'coral',principal:o.principal??process.env.BV_PRINCIPAL??'owner'}
  if(command==='serve') {
    const port=Number(o.port??process.env.PORT??8787)
    check(Number.isSafeInteger(port)&&port>0&&port<=65535,'invalid_port')
    const root=o.demo?mkdtempSync(join(tmpdir(),'bv-demo-')):dir
    let live
    try {
      live=await serve({
        dir:root,demo:o.demo,port,host:o.host??'127.0.0.1',origin:process.env.BV_ORIGIN,
        workers:Number(o.workers??3),queueLimit:Number(o['queue-limit']??128),...ctx,
        credentials:o.demo?[]:[{...ctx,token:process.env.BV_TOKEN}]
      })
      console.log(o.demo?'Temporary vault at http://127.0.0.1:'+port:'BrineVault listening on port '+port)
      await new Promise(resolve=>{process.once('SIGTERM',resolve);process.once('SIGINT',resolve)})
    } finally {
      await live?.close()
      if(o.demo) rmSync(root,{force:true,recursive:true})
    }
    return
  }
  const p={}
  if(o.db!==undefined) p.database=o.db
  if(o.ai!==undefined) p.ai_search=o.ai
  if(o.processing!==undefined) p.processing=o.processing
  if(o.days!==undefined) p.retention_days=Number(o.days)
  if(o['model-context']!==undefined) {
    check(['on','off'].includes(o['model-context']),'invalid_context')
    p.model_context=o['model-context']==='on'
  }
  check(command==='init' || existsSync(join(dir,'vault.db')),'not_initialized')
  const v=new Vault(dir)
  try {
    const id=()=>{check(!!arg,'id_required');return arg}
    const out=()=>{check(o.out,'destination_required');return o.out}
    const indexed=async a=>{if(a.state==='queued') await v.drain();return v.status(ctx,a.id)}
    switch(command) {
      case 'init':
        if(!v.one('SELECT 1 FROM members WHERE workspace=? AND principal=?',ctx.workspace,ctx.principal)) v.grant(ctx)
        return {initialized:true,...ctx}
      case 'grant': check(o.role,'role_required');v.grant(ctx,o.role);return {updated:true}
      case 'put': return await indexedPut()
      case 'reference': return await indexed(v.reference(ctx,id(),{policy:p,name:o.name,requestId:o['request-id']}))
      case 'list': return v.list(ctx,{limit:Number(o.limit??50),after:o.after})
      case 'info': return v.status(ctx,id())
      case 'versions': return v.versions(ctx,id())
      case 'policy': return await indexed(v.update(ctx,id(),p))
      case 'reindex': return await indexed(v.update(ctx,id(),{},{} ,'reindex'))
      case 'search': return v.search(ctx,id(),o.kind)
      case 'get': return await v.restore(ctx,id(),out(),{overwrite:o.overwrite})
      case 'verify': return await v.verify(ctx,id())
      case 'export': return v.export(ctx,id(),out())
      case 'delete': return v.remove(ctx,id())
      case 'gc': return v.gc({dryRun:!!o['dry-run']})
      case 'backup': return backup(v,out())
      case 'doctor': {
        const report=doctor(v)
        if(!report.ok) process.exitCode=1
        return report
      }
      default: throw new VaultError('unknown_command')
    }
    async function indexedPut() {
      check(arg,'source_required')
      return indexed(await v.put(ctx,source(arg),{policy:p,codec:o.codec,name:o.name??basename(arg),
        frameSize:o['frame-size']===undefined?undefined:Number(o['frame-size']),requestId:o['request-id'],replace:o.replace}))
    }
  } finally {v.close()}
}
try {
  const result=await main()
  if(result!==undefined) output(result)
} catch(e) {
  const code=/^[a-zA-Z0-9_]+$/.test(e.code)?e.code:'operation_failed'
  console.error(args.includes('--json')?JSON.stringify({error:code}):'bv '+code.replaceAll('_',' ')+' · see bv help')
  process.exitCode=e.status===400 || code.startsWith('ERR_PARSE')?2:1
}
