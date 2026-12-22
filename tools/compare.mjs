import {createHash} from 'node:crypto'
import {constants, lstatSync, mkdirSync, openSync, closeSync, readdirSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {parseArgs} from 'node:util'

const block = 256 * 1024
const stats = {bigint:true}
function failure(code) {
  return Object.assign(new Error(code), {code})
}
function scopedHash(workspace, type, data) {
  return createHash('sha256').update(JSON.stringify(['bv-compare-v1',workspace,type])).update(data).digest()
}
const stamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.mode,s.nlink].join('/')

// Reject symlink components prior to opening and repeat this during final validation.
function safePath(path) {
  if (typeof path!=='string' || !path || path.split('/').includes('..')) throw failure('invalid_source')
  const absolute=resolve(path)
  for (let p=dirname(absolute);p!==dirname(p);p=dirname(p)) {
    if (!lstatSync(p).isDirectory()) throw failure('invalid_source')
  }
  return absolute
}

async function source(file, workspace) {
  let handle
  try {
    const path=safePath(file)
    const before=lstatSync(path,stats)
    if (!before.isFile() || before.size>4503599627370495n)
      throw failure('invalid_source')
    handle=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const revision=stamp(before)
    async function validate() {
      try {
        if (stamp(await handle.stat(stats))!==revision || stamp(lstatSync(safePath(path),stats))!==revision)
          throw failure('source_changed')
      } catch {throw failure('source_changed')}
    }
    await validate()
    return {handle,validate,size:Number(before.size), device:before.dev, inode:before.ino,
      source:scopedHash(workspace,'inode',before.dev+'/'+before.ino),
      revision:scopedHash(workspace,'revision',revision)}
  } catch {
    await handle?.close()
    throw failure('invalid_source')
  }
}

function privateCache(directory, workspace, pair) {
  let db
  try {
    const root=safePath(directory)
    try { mkdirSync(root,{mode:0o700}) } catch (e) { if (e.code!=='EEXIST') throw e }
    const owned=s=>s.uid===process.getuid() && (s.mode&0o077)===0
    const parent=lstatSync(root)
    if (!owned(parent) || !parent.isDirectory()) throw failure('invalid_cache')
    const path=join(root,'compare.sqlite')
    for (const name of readdirSync(root)) {
      const entry=lstatSync(join(root,name))
      if (!/^compare\.sqlite(?:-journal)?$/.test(name) || !entry.isFile() || entry.nlink!==1 || !owned(entry))
        throw failure('invalid_cache')
    }
    let fresh=false
    try {
      closeSync(openSync(path,'wx',0o600))
      fresh=true
    } catch (e) { if (e.code!=='EEXIST') throw e }
    const info=lstatSync(path,stats)
    if (!info.isFile() || pair.some(f=>f.device===info.dev && f.inode===info.ino)) throw failure('invalid_cache')
    db=new DatabaseSync(path,{timeout:2000})
    db.exec('PRAGMA trusted_schema=OFF')
    if (fresh) db.exec('PRAGMA application_id=1112953649')
    if (db.prepare('PRAGMA application_id').get().application_id!==1112953649) throw failure('invalid_cache')
    db.exec(`
      CREATE TABLE IF NOT EXISTS fingerprints(
        workspace TEXT NOT NULL, source BLOB NOT NULL, revision BLOB NOT NULL,
        digest BLOB NOT NULL CHECK(length(digest)=32), checked_at INTEGER NOT NULL,
        PRIMARY KEY(workspace, source)
      ) WITHOUT ROWID`)
    const find=db.prepare('SELECT digest FROM fingerprints WHERE workspace=? AND source=? AND revision=?')
    const upsert=db.prepare(`INSERT INTO fingerprints VALUES(?,?,?,?,?)
      ON CONFLICT(workspace,source) DO UPDATE SET revision=excluded.revision,
        digest=excluded.digest, checked_at=excluded.checked_at`)
    return {
      hint(pair) {
        const [a,b]=pair.map(f=>find.get(workspace,f.source,f.revision)?.digest)
        return !a||!b ? 'unknown' : Buffer.from(a).equals(b) ? 'likely_equal' : 'likely_different'
      },
      save(pair, hashes) {
        db.exec('BEGIN IMMEDIATE')
        try {
          pair.forEach((f,i)=>upsert.run(workspace,f.source,f.revision,
            scopedHash(workspace,'content',hashes[i]),Date.now()))
          db.exec('COMMIT')
        } catch (err) {
          db.exec('ROLLBACK')
          throw err
        }
      },
      close(){db.close()}
    }
  } catch {
    db?.close()
    throw failure('invalid_cache')
  }
}

async function fill(handle, buffer, n, offset) {
  for (let done=0;done<n;) {
    const {bytesRead}=await handle.read(buffer,done,n-done,offset+done)
    if (!bytesRead) throw failure('source_changed')
    done+=bytesRead
  }
}

/**
 * Compare two authorised local files. Calling with hintOnly returns equal=null
 * for same-size files. Never authorize deletion based on a hint.
 * @param {string} left
 * @param {string} right
 * @param {{cache?: string, workspace?: string, hintOnly?: boolean}} options
 */
export async function compareFiles(left,right,{cache,workspace='',
  hintOnly=false}={}) {
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw failure('unsupported_platform')
  if (typeof hintOnly!=='boolean' || typeof workspace!=='string' ||
      (cache!==undefined && (typeof cache!=='string' || !cache || !/^[\w.-]{1,96}$/.test(workspace))) ||
      (!cache && (hintOnly || workspace))) throw failure('invalid_options')
  const pair=[]
  let db
  try {
    pair.push(await source(left,workspace))
    pair.push(await source(right,workspace))
    const validate=()=>Promise.all(pair.map(file=>file.validate()))
    const [{size},b]=pair
    if (size!==b.size) {
      await validate()
      return {equal:false,reason:'size',bytesRead:0}
    }
    db=cache ? privateCache(cache,workspace,pair) : null
    const hints=db ? {cacheHint:db.hint(pair)} : {}
    if (hintOnly) {
      await validate()
      return {equal:null,reason:'hint_only',bytesRead:0,...hints}
    }
    const buffers=pair.map(()=>Buffer.allocUnsafe(block))
    const sha=pair.map(()=>createHash('sha256'))
    let equal=true,bytesRead=0
    for (let p=0;p<size;p+=block) {
      const n=Math.min(size-p,block)
      await Promise.all(pair.map((file,i)=>fill(file.handle,buffers[i],n,p)))
      const chunks=buffers.map(buffer=>buffer.subarray(0,n))
      bytesRead+=2*n
      if (!chunks[0].equals(chunks[1])) {
        equal=false
        if (!db) break
      }
      chunks.forEach((chunk,i)=>sha[i].update(chunk))
    }
    await validate()
    if (equal || db) {
      const digests=sha.map(hash=>hash.digest())
      if (equal && !digests[0].equals(digests[1])) throw failure('integrity_error')
      db?.save(pair,digests)
      await validate()
    }
    return {equal,reason:equal?'verified':'content',bytesRead,...hints}
  } catch (error) {
    if (['invalid_source','source_changed','invalid_cache','integrity_error'].includes(error.code)) throw error
    throw failure('comparison_failed')
  } finally {
    db?.close()
    await Promise.all(pair.map(file=>file.handle.close()))
  }
}

/** CLI adapter for bv compare. Only aggregate decisions leave this module. */
export async function compareCommand(args) {
  let parsed
  try {
    parsed=parseArgs({args,allowPositionals:true,options:{
      cache:{type:'string'},workspace:{type:'string'},'hint-only':{type:'boolean'},json:{type:'boolean'}
    }})
    if (parsed.positionals.length!==2) throw failure('invalid_options')
  } catch {throw failure('invalid_options')}
  const {cache,workspace,'hint-only':hintOnly}=parsed.values
  const [a,b]=parsed.positionals
  console.log(JSON.stringify(await compareFiles(a,b,{cache,workspace,hintOnly})))
}
