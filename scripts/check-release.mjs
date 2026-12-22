import assert from 'node:assert/strict'
import {readFileSync,existsSync,readdirSync} from 'node:fs'
import {dirname,resolve,join} from 'node:path'
import {hash} from 'node:crypto'
const read=p=>readFileSync(p,'utf8')
const json=p=>JSON.parse(read(p))
const sha=p=>hash('sha256',readFileSync(p),'hex')
const pkg=json('package.json')
assert.equal(pkg.license,'GPL-3.0-or-later')
assert.equal(pkg.version,json('package-lock.json').version)
assert.equal(Object.keys(json('package-lock.json').packages).length,1)
assert.ok(!pkg.dependencies&&!pkg.optionalDependencies&&!pkg.scripts.postinstall)
for(const file of ['LICENSE','NOTICE','README.md','SECURITY.md','CHANGELOG.md','SUPPORT.md','CODE_OF_CONDUCT.md'])
  assert.ok(read(file).length>100,file)
for(const file of ['crates/native/Cargo.toml','browser-codec/Cargo.toml']) {
  assert.ok(read(file).includes(pkg.license)&&read(file).includes(pkg.version),file)
}
for(const [key,entry] of Object.entries(pkg.exports)){
  if(key.includes('*')) continue
  for(const module of typeof entry==='string'?[entry]:Object.values(entry)){
    assert.ok(existsSync(module),module)
    assert.ok(existsSync(module.replace(/\.mjs$/,'.d.mts')),module)
  }
}
assert.equal(sha('models/glove50.sqlite'),json('models/glove50.json').sha256)
assert.ok(read('src/model.mjs').includes(sha('models/glove50.sqlite')))
assert.ok(read('packages/sdk/gzip.mjs').includes(sha('packages/sdk/gzip.wasm')))
assert.equal(sha('fixtures/parquet/alltypes_plain.parquet'),'12a618d20a59ee0967fef45e7ec1ff6d451e724838edc1bbeac780ca15e8fcc4')
const wasm=readFileSync('packages/sdk/gzip.wasm')
for (const marker of ['/Users/', '/home/', '/private/tmp/', '/root/.cargo/', '\\Users\\'])
  assert.ok(!wasm.includes(marker),'Bundled decoder contains a developer build path')
const locks=read('browser-codec/Cargo.lock')
const sbom=json('research/sbom.cdx.json')
assert.equal(sbom.metadata.component.version,pkg.version)
assert.equal((locks.match(/^checksum = /gm)??[]).length,2)
for(const [name,version,license] of [['flate2','1.1.11','MIT'],['zlib-rs','0.6.10','Zlib']]){
  const dep=sbom.components.find(c=>c.name===name)
  assert.equal(dep.version,version)
  assert.equal(dep.licenses[0].license.id,license)
  assert.ok(locks.includes(dep.hashes[0].content)&&read('packages/sdk/THIRD_PARTY_NOTICES.txt').includes(name+' '+version))
}
const docs=['README.md','SECURITY.md','CONTRIBUTING.md','CHANGELOG.md','SUPPORT.md','browser-codec/README.md',
  ...readdirSync('docs').filter(f=>f.endsWith('.md')).map(f=>join('docs',f))]
let links=0
for(const file of docs){
  for(const [,target] of read(file).matchAll(/\]\(([^)\s]+)\)/g)){
    if(/^(https?:|#|mailto:)/.test(target)) continue
    assert.ok(existsSync(resolve(dirname(file),target.split('#')[0])),file+' → '+target)
    links++
  }
}
const faqCount=read('docs/faq.md').match(/^## .+\?$/gm)?.length
assert.ok(faqCount && read('README.md').includes('Read all '+faqCount+' answers'))
assert.ok(read('CITATION.cff').includes('version: "'+pkg.version+'"'))
const root='https://github.com/Amon20044/BrineVault'
assert.equal(pkg.repository.url,'git+'+root+'.git')
for(const [,url] of read('llms.txt').matchAll(/\]\(([^)\s]+)\)/g)){
  const base=root+'/blob/main/'
  assert.ok(url.startsWith(base) && existsSync(url.slice(base.length)),url)
}
for(const file of ['card','load','http','reuse','layers','benchmarks']) {
  const chart=read('brand/'+file+'.svg')
  assert.ok(chart.includes('<title') && !/<script|<foreignObject|onload=/i.test(chart),file)
}
const rows=read('acceptance.csv').trim().split(/\r?\n/).slice(1)
assert.equal(rows.length,27)
assert.ok(rows.every(r=>!r.includes(',Pending,')))
console.log(JSON.stringify({version:pkg.version,license:pkg.license,links,acceptance:rows.length,pinnedCrates:2,artifacts:'verified'}))
