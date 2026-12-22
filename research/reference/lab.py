"""Local reference model. No network, filesystem writes or extraction of archives."""
import argparse, collections, gzip, hashlib, json, os, stat, time
from pathlib import Path
import zstandard as z

def digest(b):
    return hashlib.sha256(b).digest()

def encode(b):
    return {'raw':b,'gzip6':gzip.compress(b,6,mtime=0),
            **{f'zstd{i}':z.ZstdCompressor(level=i,write_checksum=True).compress(b) for i in (1,3,9)}}

def restore(codec,data,size,h):
    if codec=='raw': out=data
    elif codec=='gzip6': out=gzip.decompress(data)
    elif codec in ('zstd1','zstd3','zstd9'):
        out=z.ZstdDecompressor().decompress(data,allow_extra_data=False)
    else: raise ValueError('codec')
    if len(out)!=size or digest(out)!=h: raise ValueError('integrity')
    return out

def choose(variants):
    raw=len(variants['raw'])
    best=min(variants,key=lambda k:len(variants[k]))
    return best if raw-len(variants[best])>=max(32,raw*.03) else 'raw'

class Policy:
    """Single-threaded oracle, one mutable head per workspace and asset."""
    def __init__(self):
        self.rows={}
        self.index={}
    def put(self,w,a,b,mode='off'):
        if mode not in ('off','metadata','lexical','semantic','hybrid'): raise ValueError()
        k=(w,a)
        rev=self.rows.get(k,(0,))[0]+1
        self.rows[k]=(rev,digest(b),mode)
        self.index.pop(k,None)
        return rev
    def delete(self,w,a):
        self.put(w,a,b'','off')
    def publish(self,w,a,rev,text):
        k=(w,a)
        row=self.rows.get(k)
        if not row or row[0]!=rev or row[2] in ('off','metadata'): return False
        self.index[k]=(rev,text)
        return True
    def search(self,w,allowed,term,kind='lexical'):
        if kind not in ('lexical','semantic'): raise ValueError()
        return sorted(a for (t,a),(r,text) in self.index.items() if t==w and a in allowed
            and self.rows[t,a][0]==r and self.rows[t,a][2] in (kind,'hybrid')
            and term.casefold() in text.casefold())

groups={'text':'txt md csv json jsonl html xml css js svg log','media':'mp4 mov webm jpeg jpg png webp wav mp3 m4a flac avif','document':'pdf docx pptx xlsx','archive':'gz zip xz zst 7z'}
def files(root,cap,total,limit,counts):
    if not hasattr(os,'O_NOFOLLOW') or not hasattr(os,'fwalk'): raise RuntimeError('Use Linux or macOS')
    if root.is_symlink() or not root.is_dir(): raise ValueError('Expected real directory')
    seen=0
    for _,dirs,names,fd in os.fwalk(root,follow_symlinks=False):
        dirs[:]=sorted(d for d in dirs if not d.startswith('.') and d.lower() not in ('secrets','private','credentials'))
        for name in sorted(names):
            if seen>=limit or total<=0: return
            low=name.lower()
            group=next((k for k,v in groups.items() if low.rsplit('.',1)[-1] in v.split() and '.' in low),None)
            if not group or low.startswith('.') or any(s in low for s in ('secret','token','password','credential','wallet','passport','aadhaar','private','keychain','cookie','.env','id_rsa')): counts['filtered']+=1;continue
            try:
                info=os.stat(name,dir_fd=fd,follow_symlinks=False)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_size>min(total,cap):
                    counts['excluded']+=1;continue
                with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd),'rb') as f:
                    current=os.fstat(f.fileno())
                    if not os.path.samestat(info,current) or current.st_nlink!=1: continue
                    data=f.read(info.st_size+1)
                    if len(data)!=info.st_size or os.fstat(f.fileno()).st_mtime_ns!=info.st_mtime_ns:
                        counts['changed']+=1;continue
            except OSError: counts['unreadable']+=1;continue
            total-=len(data);seen+=1
            yield group,data

def bench(items):
    stats=collections.defaultdict(collections.Counter)
    seen=set()
    start=time.monotonic()
    for group,b in items:
        c=stats[group];c['files']+=1;c['logical']+=len(b)
        h=digest(b)
        if h in seen: c['duplicates']+=1;continue
        seen.add(h);c['unique']+=len(b)
        variants=encode(b)
        for k,v in variants.items():
            if restore(k,v,len(b),h)!=b: raise RuntimeError('round trip failed')
            c[k]+=len(v)
        best=choose(variants)
        c['selected']+=len(variants[best]);c['verified']+=1
    return dict(groups=dict(stats),totals=sum(stats.values(),collections.Counter()),seconds=round(time.monotonic()-start,3))
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--downloads',action='store_true')
    p.add_argument('--root',type=Path)
    a=p.parse_args()
    if a.downloads and a.root: p.error('select one input')
    counts=collections.Counter()
    if a.downloads or a.root:
        items=files(a.root or Path.home()/'Downloads',16<<20,512<<20,500,counts)
    else:
        b=b'{"action":"move","x":5}\n'*10000
        items=[('text',b),('text',b),('archive',hashlib.shake_256(b'fixture').digest(100000))]
    report=bench(items);report['skips']=counts
    print(json.dumps(report,indent=2))
