// Benchmark code is deliberately isolated from the vault, indexing and network clients.
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {homedir, cpus} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as z from 'node:zlib';
import {FRAME, media, encode as encodeFrame, decode as decodeFrame} from './codec.mjs';

const REPETITIONS = 5;
const MiB = 2 ** 20;
const digest = b => createHash('sha256').update(b).digest('hex');
const clock = () => performance.now();
const round = x => Math.round(x * 1000) / 1000;
const savings = (cost, base) => base ? 1 - cost / base : null;
const median = a => [...a].sort((x,y) => x-y)[Math.floor(a.length/2)];
const codecs = [
  ['raw', b=>Buffer.from(b), b=>Buffer.from(b)],
  ['gzip6', b=>z.gzipSync(b,{level:6}), z.gunzipSync],
  ...[4,9].map(q=>['brotli'+q, b=>z.brotliCompressSync(b,{
    params:{[z.constants.BROTLI_PARAM_QUALITY]:q}}),z.brotliDecompressSync]),
  ...[1,3,6,9,15].map(q=>['zstd'+q, b=>z.zstdCompressSync(b,{
    params:{[z.constants.ZSTD_c_compressionLevel]:q}}),z.zstdDecompressSync])
];

function byteLimit(text, bound) {
  const m = /^(\d+)(B|KiB|MiB|GiB)?$/.exec(text);
  if (!m) throw new RangeError();
  const value = Number(m[1])*({B:1,KiB:1024,MiB,GiB:1024*MiB}[m[2]] ?? 1);
  if (!Number.isSafeInteger(value) || value<=0 || value>bound) throw new RangeError();
  return value;
}

function options(args) {
  const {values:v} = parseArgs({args,options:{
    downloads:{type:'boolean'}, offline:{type:'boolean'}, 'dry-run':{type:'boolean'},
    root:{type:'string'}, include:{type:'string'}, seed:{type:'string',default:'42'},
    'max-files':{type:'string',default:'500'}, 'max-file':{type:'string',default:'16MiB'},
    'max-total':{type:'string',default:'512MiB'}, json:{type:'boolean'}
  }});
  if (v.downloads && v.root!==undefined || v.root==='' || !/^\d{1,10}$/.test(v.seed) ||
      !/^\d+$/.test(v['max-files'])) throw new Error();
  const root = v.downloads ? join(homedir(),'Downloads') : v.root;
  if (root && !v.offline || !root && (v.include!==undefined || v['dry-run'])) throw new Error();
  return {root,dryRun:!!v['dry-run'],seed:Number(v.seed),
    include:v.include===undefined?[]:v.include.toLowerCase().split(','),
    maxFiles:byteLimit(v['max-files'],100_000),maxFile:byteLimit(v['max-file'],1024*MiB),
    maxTotal:byteLimit(v['max-total'],1024**4)};
}

// Raw frames stay on a dedicated pipe. stdout and stderr never carry source bytes.
async function scan(flags, consume) {
  const helper = fileURLToPath(new URL('../scripts/bench-scan.py',import.meta.url));
  const child=spawn('python3',['-I','-B','-S',helper],{
    env:{PATH:process.env.PATH,HOME:homedir()},stdio:['pipe','ignore','ignore','pipe']
  });
  const done = new Promise(resolve=>{
    child.on('error',()=>resolve(false));
    child.on('close',code=>resolve(code===0));
  });
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify(flags));
  let field=Buffer.alloc(4), cursor=0, header=true, tail=false, bytes=0, count=0;
  const summary=[];
  try {
    for await (const chunk of child.stdio[3]) {
      let pos=0;
      while (pos<chunk.length) {
        if (tail) {summary.push(chunk.subarray(pos));break;}
        const n=chunk.copy(field,cursor,pos,pos+field.length-cursor);
        pos+=n;
        cursor+=n;
        if (cursor<field.length) continue;
        if (header) {
          const len=field.readUInt32BE();
          if (len===0xffffffff) {tail=true;continue;}
          bytes+=len;
          if (++count>flags.maxFiles || bytes>flags.maxTotal || len>flags.maxFile || flags.dryRun)
            throw new Error();
          header=false;
          field=Buffer.allocUnsafe(len);
          cursor=0;
          if (len) continue;
        }
        consume(field);
        field=Buffer.alloc(4);
        cursor=0;
        header=true;
      }
    }
    if (!await done || !tail) throw new Error();
    return JSON.parse(Buffer.concat(summary));
  } finally {
    if (child.exitCode===null) child.kill();
  }
}

function order(seed, sample, pass, plans=codecs) {
  const keys=plans.map(([name],i)=>digest([seed,sample,pass,name,i].join('/')));
  return Array.from(plans.keys()).sort((a,b)=>keys[a].localeCompare(keys[b]));
}

// One canonical metadata record per unique payload and one uint32 per reference.
// This is a portable size model, separate from the production SQLite catalog.
function envelope(raw, stored, codec) {
  return Buffer.byteLength(JSON.stringify({schema:1, length:raw, stored, codec,
    sha256:'0'.repeat(64), storedSha256:'0'.repeat(64)}));
}
function matrix(seed) {
  const seen = new Set();
  let logical=0, unique=0, read=0, selected=0, overhead=0, ranges=0, parquet=0;
  const automatic={payloadBytes:0,frames:0,gzipFrames:0,encodeVerifyMs:0,decodeMs:0};
  const rows=codecs.map(([name])=>({name,payloadBytes:0,calls:0,
    encode:Array(REPETITIONS).fill(0),decode:Array(REPETITIONS).fill(0)}));
  function consume(b) {
    ++read;
    logical+=b.length;
    const key=digest(b);
    if (seen.has(key)) return;
    seen.add(key);
    unique+=b.length;
    const type=media(b.subarray(0,FRAME));
    for(let offset=0;offset<b.length;offset+=FRAME) {
      const raw=b.subarray(offset,offset+FRAME);
      const t=clock();
      const {bytes,info}=encodeFrame(raw,type);
      const t1=clock();
      if (!decodeFrame(bytes,info).equals(raw)) throw new Error('Auto frame mismatch');
      automatic.decodeMs+=clock()-t1;
      automatic.encodeVerifyMs+=t1-t;
      automatic.payloadBytes+=bytes.length;
      automatic.frames++;
      if (info.codec==='gzip') automatic.gzipFrames++;
    }
    let best=b.length, meta=envelope(b.length,b.length,'raw');
    const min=best+meta-Math.max(32,Math.ceil(best*0.03));
    const isParquet = b.length>=12 && b.toString('latin1',0,4)==='PAR1'
      && b.toString('latin1',b.length-4)==='PAR1';
    if (isParquet) ++parquet;
    for (let pass=-1;pass<REPETITIONS;++pass) {
      for (const i of order(seed,read,pass)) {
        const [name,encode,decode]=codecs[i];
        const start=clock();
        const stored=encode(b);
        const mid=clock();
        const restored=decode(stored,{maxOutputLength:Math.max(1,b.length)});
        const end=clock();
        if (!b.equals(restored)) throw new Error('Benchmark integrity failure');
        if (pass<0) continue;
        const row=rows[i];
        row.calls++;
        row.encode[pass]+=mid-start;
        row.decode[pass]+=end-mid;
        if (pass===0) {
          row.payloadBytes+=stored.length;
          const m=envelope(b.length,stored.length,name);
          if (!isParquet && stored.length+m <= min && stored.length+m < best+meta) {
            best=stored.length;
            meta=m;
          }
          if (isParquet && name==='raw') {
            for (const [start,end] of [[b.length-8,b.length],[Math.floor(b.length/2),Math.floor(b.length/2)+4096]]) {
              if (!stored.subarray(start,end).equals(b.subarray(start,end))) throw new Error('Range mismatch');
              ++ranges;
            }
          }
        }
      }
    }
    selected+=best;
    overhead+=meta;
  }
  function report() {
    const m=overhead+4*read;
    return {read,verified:seen.size,
      automatic:{...automatic,encodeVerifyMs:round(automatic.encodeVerifyMs),decodeMs:round(automatic.decodeMs),
        payloadSavings:savings(automatic.payloadBytes,unique),savingsBeforeCatalog:savings(automatic.payloadBytes,logical)},logicalBytes:logical,uniqueBytes:unique,
      selectedPayloadBytes:selected,modeledMetadataBytes:m,duplicateSavings:savings(unique,logical),
      payloadSavings:savings(selected,unique),modeledNetSavings:savings(selected+m,logical),
      repetitions:REPETITIONS,warmups:1,p95Ms:null,
      ...(parquet>=5?{parquetUnique:parquet,identityRangesVerified:ranges}:{}),
      codecs:rows.map(({encode,decode,...row})=>({...row,
        encodeMs:round(median(encode)),decodeMs:round(median(decode))}))};
  }
  return {consume,report};
}

/** Run synthetic or explicitly offline file benchmarks. Emit one aggregate JSON object. */
export async function bench(args) {
  let flags;
  try { flags=options(args); }
  catch { throw new Error('Invalid bench options. Use --offline with either --root DIR or --downloads, and positive limits.'); }
  const start=clock();
  const {consume,report}=matrix(flags.seed);
  let result;
  if (flags.root) {
    let counts;
    try {counts=await scan(flags,consume);}
    catch {throw new Error('Offline benchmark failed. Check local directory, include filters and POSIX Python 3.');}
    result={corpus:'private',...counts,...(flags.dryRun ? {read:0} : report())};
  } else {
    result=await synthetic(flags, consume, report);
  }
  console.log(JSON.stringify({...result,elapsedMs:round(clock()-start)},null,2));
}

const entropy = (seed,n) => createHash('shake256',{outputLength:n}).update(String(seed)).digest();
function fixtures(seed) {
  const lines=Array.from({length:1800},(_,i)=>JSON.stringify({
    board:'launch',id:'shape-'+i,seq:i,action:'move',x:i%128,y:i%48
  })).join('\n');
  const board=Buffer.from(lines);
  const media=entropy(seed,256*1024);
  const transcript=Buffer.from('00:12 टीम अभियान | launch idea | تصميم\r\n'.repeat(2048));
  const csv=Buffer.from('id,project,revision\r\n'+Array.from({length:5000},(_,i)=>i+',coral,'+i%40).join('\r\n'));
  const bitmap=Buffer.concat([Buffer.from('P6\n256 256\n255\n'),media.subarray(0,256*256*3)]);
  const vector=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>');
  const pdfObjects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /MediaBox [0 0 100 100] /Parent 2 0 R /Resources << >> >>'
  ];
  let pdf='%PDF-1.4\n',table='xref\n0 4\n0000000000 65535 f \n';
  for (const [i,obj] of pdfObjects.entries()) {
    table+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  }
  pdf+=table+'trailer\n<< /Root 1 0 R /Size 4 >>\nstartxref\n'+pdf.length+'\n%%EOF\n';
  return [board,board,Buffer.from(lines.replace('shape-52"', 'shape-52-edited"')),
    transcript,csv,media,bitmap,z.gzipSync(vector),Buffer.from(pdf),entropy(seed+1,128*1024)];
}

// FastCDC-style boundary experiment with normalized 32-bit Gear. This does not define a vault format.
function chunkTrial(buffers, algorithm, avg, gear) {
  const parts=new Map();
  let scanMs=0, hashMs=0, logicalBytes=0, payloadBytes=0, references=0;
  for (const bytes of buffers) {
    logicalBytes+=bytes.length;
    let p=0;
    const restored=createHash('sha256');
    while (p<bytes.length) {
      const t=clock();
      let q=Math.min(p+avg,bytes.length);
      if (algorithm==='gear32-v1') {
        const end=Math.min(p+avg*4,bytes.length);
        let sum=0;
        q=Math.min(p+avg/4,end);
        while (q<end) {
          sum=((sum<<1)+gear[bytes[q]])|0;
          const mask=q-p<avg ? avg*4-1 : avg/4-1;
          ++q;
          if (!(sum & mask)) break;
        }
      }
      const split=clock();
      scanMs+=split-t;
      const piece=bytes.subarray(p,q);
      const key=digest(piece);
      hashMs+=clock()-split;
      if (!parts.has(key)) {
        parts.set(key,piece);
        payloadBytes+=piece.length;
      }
      restored.update(parts.get(key));
      p=q;
      ++references;
    }
    if (restored.digest('hex')!==digest(bytes)) throw new Error('Chunk reconstruction mismatch');
  }
  return {algorithm,avg,logicalBytes,payloadBytes,references,uniqueChunks:parts.size,scanMs,hashMs};
}

function revisions(seed) {
  const base=entropy('version'+seed,12*MiB);
  const streams=[base,
    Buffer.concat([base.subarray(0,24000),Buffer.from('inserted'),base.subarray(24000)]),
    Buffer.concat([base.subarray(0,200000),base.subarray(200041)])];
  const table=entropy('gear'+seed,1024);
  const gear=Array.from({length:256},(_,i)=>table.readUInt32LE(i*4));
  const plans=[['whole',Infinity],...[65536,262144,MiB,4*MiB].flatMap(n=>[['fixed',n],['gear32-v1',n]])];
  const runs=plans.map(()=>[]);
  for (let i=-1; i<REPETITIONS;i++) {
    for (const j of order(seed,0,i,plans)) {
      const r=chunkTrial(streams,...plans[j],gear);
      if (i>=0) runs[j].push(r);
    }
  }
  return runs.map(rows=>({...rows[0],scanMs:round(median(rows.map(r=>r.scanMs))),
    hashMs:round(median(rows.map(r=>r.hashMs)))}));
}

function packs(seed) {
  const records=Array.from({length:1024},(_,i)=>entropy(seed+'/frame/'+i,16*1024+(i%7)));
  const bytes=records.reduce((n,r)=>n+r.length,0);
  return [0,4,16,64].map(mib=>{
    let current=[],used=0,writes=0,readBytes=0,compactionBytes=0;
    function seal() {
      if (!current.length) return;
      const packed=Buffer.concat(current);
      let offset=0;
      for (const frame of current) {
        if (!frame.equals(packed.subarray(offset,offset+frame.length))) throw new Error('Bad pack offset');
        offset+=frame.length;
      }
      readBytes+=packed.length;
      if (!writes) compactionBytes=packed.length-records[0].length;
      ++writes;
      current=[];
      used=0;
    }
    for (const frame of records) {
      if (used+frame.length>mib*MiB) seal();
      current.push(frame);
      used+=frame.length;
    }
    seal();
    return {targetMiB:mib,writes,verifiedRangeReads:records.length,readBytes,logicalBytes:bytes,
      wastedBytesAfterFirstDelete:mib?records[0].length:0,compactionRewriteBytes:compactionBytes};
  });
}

function deltas(seed) {
  const base=entropy('base'+seed,30000);
  const changed=Buffer.from(base);
  changed.write('change',2500);
  const variants=[changed,entropy('other'+seed,30000)];
  return variants.map(bytes=>{
    const patch=z.deflateRawSync(bytes,{dictionary:base});
    const decode=z.inflateRawSync(patch,{dictionary:base,maxOutputLength:bytes.length});
    if (!decode.equals(bytes)) throw new Error('Base-dependent frame mismatch');
    return {baseBytes:base.length,logicalBytes:bytes.length,patchBytes:patch.length,
      selected:patch.length+32 < bytes.length*.97 ? 'dependent' : 'raw'};
  });
}

async function indexExperiment() {
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE VIRTUAL TABLE search USING fts5(text)');
    const insert=db.prepare('INSERT INTO search(text) VALUES(?)');
    const query=db.prepare('SELECT rowid FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT 5');
    const rebuild=[],rotate=[],again=[];
    for (let i=-1;i<REPETITIONS;i++) {
      const start=clock();
      db.exec("BEGIN; DELETE FROM search");
      for (let n=0;n<2000;++n) insert.run('team '+(n%10)+' campaign अभियान '+n);
      db.exec("INSERT INTO search(search) VALUES('optimize'); COMMIT");
      const built=clock();
      if (query.all('campaign').length!==5) throw new Error('Search failure');
      const first=clock();
      if (query.all('campaign').length!==5) throw new Error('Search failure');
      const second=clock();
      if (i>=0) {rebuild.push(built-start);rotate.push(first-built);again.push(second-first);}
    }
    const bytes=db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size;
    return {documents:2000,allocatedBytes:bytes,rebuildMs:round(median(rebuild)),
      firstQueryMs:round(median(rotate)),repeatQueryMs:round(median(again))};
  } finally {db.close();}
}

async function synthetic(flags, consume, report) {
  for (const bytes of fixtures(flags.seed)) consume(bytes);
  const dict=spawnSync('python3',['-I','-B','-S',fileURLToPath(new URL('../scripts/bench-dictionary.py',import.meta.url))],
    {encoding:'utf8',timeout:20000,env:{PATH:process.env.PATH}});
  if (dict.status!==0 && dict.status!==2 && dict.error?.code!=='ENOENT')
    throw new Error('Dictionary experiment failed');
  return {corpus:'synthetic-v1',seed:flags.seed,...report(),
    environment:{os:process.platform,arch:process.arch,cpu:cpus()[0]?.model,
      ...Object.fromEntries(['node','zlib','brotli','zstd','sqlite'].map(k=>[k,process.versions[k]]))},
    revisions:revisions(flags.seed),packs:packs(flags.seed),deltas:deltas(flags.seed),
    dictionary:dict.status===0?JSON.parse(dict.stdout):{status:'requires_python_3_14_zstd'},
    index:await indexExperiment(),localVault:await vaultExperiment(flags.seed)};
}

// Only synthetic data reaches this disk-backed experiment. Each run starts in an empty vault.
async function vaultExperiment(seed) {
  const {Vault}=await import('./vault.mjs');
  const {mkdtempSync, readdirSync, statSync, rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const samples=fixtures(seed);
  const ctx={workspace:'bench',principal:'fixture'};
  const timings={uploadMs:[],initialReadMs:[],repeatReadMs:[],firstFrameMs:[],readCpuMs:[]};
  let stats;
  for (let pass=-1;pass<REPETITIONS;pass++) {
    const folder=mkdtempSync(join(tmpdir(),'bv-synthetic-'));
    let vault;
    try {
      vault=new Vault(folder,{model:null});
      vault.grant(ctx);
      const assets=[];
      const indices=order(seed,1,pass,samples.map((_,i)=>[i]));
      const start=clock();
      for (const i of indices) {
        const a=await vault.put(ctx,[samples[i]],{name:'fixture-'+i});
        assets.push([a.id,samples[i]]);
      }
      const uploaded=clock();
      if (pass>=0) timings.uploadMs.push(uploaded-start);
      vault.close();
      vault=new Vault(folder,{model:null});
      for (const mode of ['initialReadMs','repeatReadMs']) {
        const t=clock(),cpu=process.cpuUsage();
        let first,read=0;
        for (const [id,input] of assets) {
          let pos=0;
          for await (const part of vault.stream(ctx,id)) {
            first??=clock()-t;
            if (!input.subarray(pos,pos+part.length).equals(part)) throw new Error('Restore mismatch');
            pos+=part.length;
          }
          if (pos!==input.length) throw new Error('Short restore');
          read+=pos;
        }
        if (pass>=0) {
          timings[mode].push(clock()-t);
          if (mode==='initialReadMs') {
            const usage=process.cpuUsage(cpu);
            timings.readCpuMs.push((usage.user+usage.system)/1000);
            timings.firstFrameMs.push(first);
          }
        }
        stats={logicalBytes:read};
      }
      const objects=vault.objects;
      vault.close();
      vault=null;
      const keys=readdirSync(objects);
      const payload=keys.reduce((n,k)=>n+statSync(join(objects,k)).size,0);
      const metadata=statSync(join(folder,'vault.db')).size;
      Object.assign(stats,{payloadBytes:payload,objectCount:keys.length,catalogBytes:metadata,
        netSavings:savings(payload+metadata,stats.logicalBytes)});
    } finally {
      vault?.close();
      rmSync(folder,{recursive:true,force:true});
    }
  }
  for (const [name,times] of Object.entries(timings)) stats[name]=round(median(times));
  stats.initialMiBPerSecond=round(stats.logicalBytes/MiB*1000/stats.initialReadMs);
  return stats;
}
