import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, realpathSync, writeFileSync, linkSync, symlinkSync,
  mkdirSync, statSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const command = 'import {bench} from "./src/bench.mjs"; await bench(process.argv.slice(1))';
function run(...args) {
  return spawnSync(process.execPath, ['--no-warnings','--input-type=module', '-e', command, '--', ...args],
    {encoding:'utf8',timeout:15000});
}
function folder(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'bv-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const posix = {skip:process.platform==='win32' && 'Descriptor scan requires POSIX'};
test('L01 / L02 descriptor scan excludes links, hidden and protected content, emits aggregates',posix,t=>{
  const dir=folder(t), outside=folder(t);
  writeFileSync(join(outside,'escape.txt'),'escape');
  const data='never-print-marker'.repeat(100), src=join(dir,'never-show-name.txt');
  writeFileSync(src,data);
  const before=statSync(src).mtimeMs;
  writeFileSync(join(dir,'exact-copy.txt'),data);
  for(const name of ['.hidden.txt','wallet.txt','insurance.csv','my-api-key.txt','report.pdf.icloud','bill-medical.txt'])
    writeFileSync(join(dir,name),'no');
  for(const name of ['repo','.hidden','node_modules']) {
    mkdirSync(join(dir,name));
    writeFileSync(join(dir,name,'inner.txt'),'no');
  }
  mkdirSync(join(dir,'repo','.git'));
  symlinkSync(outside,join(dir,'linked'));
  symlinkSync(join(outside,'escape.txt'),join(dir,'linked.txt'));
  writeFileSync(join(dir,'prior.txt'),'ignore');
  linkSync(join(dir,'prior.txt'),join(dir,'hardlink.txt'));
  writeFileSync(join(dir,'unreadable.txt'),'ignore');
  chmodSync(join(dir,'unreadable.txt'),0);
  assert.equal(spawnSync('mkfifo',[join(dir,'fifo.txt')]).status,0);
  const dry=run('--root',dir,'--offline','--dry-run');
  assert.equal(dry.status,0,dry.stderr);
  assert.equal(JSON.parse(dry.stdout).selected,2);
  assert.equal(JSON.parse(dry.stdout).read,0);
  const res=run('--root',dir,'--offline');
  assert.equal(res.status,0,res.stderr);
  const out=JSON.parse(res.stdout);
  assert.equal(out.read,2);
  assert.equal(out.logicalBytes,data.length*2);
  assert.equal(out.uniqueBytes,data.length);
  assert.equal(out.verified,1);
  assert.equal(out.duplicateSavings,0.5);
  assert.equal(out.codecs.length,9);
  assert.equal(out.repetitions,5);
  assert.ok(out.codecs.every(c=>c.decodeMs>=0 && c.encodeMs>=0 && c.calls===5));
  assert.equal(statSync(src).mtimeMs,before);
  for(const marker of [dir,'never-print','never-show',createHash('sha256').update(data).digest('hex')])
    assert.ok(!(res.stdout+res.stderr+dry.stdout+dry.stderr).includes(marker));
});
test('L01 refuses offline omissions, unsafe roots and invalid caps, with redacted errors',posix,t=>{
  const dir=folder(t);
  mkdirSync(join(dir,'sub'));
  symlinkSync(join(dir,'sub'),join(dir,'alias'));
  for (const args of [['--root',dir],['--root',join(dir,'alias'),'--offline'],
    ['--root',dir,'--downloads','--offline'],['--root',dir,'--offline','--max-file','-2'],
    ['--root',dir,'--offline','--include','exe'],['--root',dir,'--offline','--max-total','0']]) {
    const res=run(...args);
    assert.notEqual(res.status,0);
    assert.ok(!res.stderr.includes(dir));
  }
});
test('L01 caps and filters constrain even dry-run metadata',posix,t=>{
  const dir=folder(t);
  for(const [name,size] of [['large.txt',1300],['a.txt',700],['b.md',400],['c.jpg',123]])
    writeFileSync(join(dir,name),Buffer.alloc(size));
  const scan=(...args)=>{
    const res=run('--root',dir,'--offline','--dry-run',...args);
    assert.equal(res.status,0,res.stderr);
    return JSON.parse(res.stdout);
  };
  assert.equal(scan('--max-files','1').selected,1);
  assert.equal(scan('--max-file','1KiB','--include','text').selected,2);
  assert.equal(scan('--max-total','1KiB','--include','txt,md').selected,1);
  assert.equal(scan('--include','media').selectedBytes,123);
});
test('L01 replacing or mutating an open file cannot publish a sample',posix,t=>{
  const dir=folder(t);
  writeFileSync(join(dir,'a.txt'),'unchanged');
  const code=`
import contextlib, os, sys, runpy
from unittest.mock import patch
mod=runpy.run_path("scripts/bench-scan.py")
with contextlib.ExitStack() as stack:
    fd=mod["root_handle"](sys.argv[1],stack)
    name="a.txt"
    s=os.stat(name,dir_fd=fd,follow_symlinks=False)
    prev=os.fstat
    calls=0
    def change_during_read(handle):
        global calls
        calls+=1
        if calls==2:
            with open(os.path.join(sys.argv[1],name),"ab") as f:
                f.write(b"x")
        return prev(handle)
    with patch("os.fstat",change_during_read):
        assert mod["read_checked"](fd,((),name,s)) is None
    os.unlink(name,dir_fd=fd)
    os.symlink("../escape",name,dir_fd=fd)
    assert mod["read_checked"](fd,((),name,s)) is None`;
  const res=spawnSync('python3',['-I','-B','-S','-c',code,dir],{encoding:'utf8',timeout:5000});
  assert.equal(res.status,0,res.stderr);
});

test('B01 zero-length aggregate denominators never imply 100% savings',posix,t=>{
  const dir=folder(t);
  writeFileSync(join(dir,'empty.txt'),'');
  const res=run('--root',dir,'--offline');
  assert.equal(res.status,0,res.stderr);
  const out=JSON.parse(res.stdout);
  assert.equal(out.verified,1);
  for(const key of ['duplicateSavings','payloadSavings','modeledNetSavings']) assert.equal(out[key],null);
});

test('production codec is accounted separately from experimental size model',posix,t=>{
  const dir=folder(t);
  const content='A'.repeat(1_100_000);
  writeFileSync(join(dir,'text.txt'),content);
  const res=run('--root',dir,'--offline','--include','text');
  assert.equal(res.status,0,res.stderr);
  const out=JSON.parse(res.stdout);
  assert.equal(out.automatic.frames,2);
  assert.equal(out.automatic.gzipFrames,2);
  assert.ok(out.automatic.payloadBytes<out.uniqueBytes);
  assert.equal(out.automatic.savingsBeforeCatalog,1-out.automatic.payloadBytes/out.logicalBytes);
});

test('small private Parquet cohorts suppress file-specific counters',posix,t=>{
  const dir=folder(t);
  const marker=Buffer.concat([Buffer.from('PAR1'),Buffer.alloc(128),Buffer.from('PAR1')]);
  writeFileSync(join(dir,'fixture.parquet'),marker);
  const res=run('--root',dir,'--offline','--include','parquet');
  assert.equal(res.status,0,res.stderr);
  const out=JSON.parse(res.stdout);
  assert.equal(out.automatic.payloadBytes,marker.length);
  assert.equal(out.selectedPayloadBytes,marker.length);
  assert.ok(!Object.hasOwn(out,'parquetUnique'));
  assert.ok(!Object.hasOwn(out,'identityRangesVerified'));
});
