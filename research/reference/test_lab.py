import unittest, tempfile, random
from lab import *
class Suite(unittest.TestCase):
    def test_roundtrips(self):
        rng=random.Random(4)
        for b in [b'',b'a',bytes(range(256)),b'x'*100000,'हिन्दी🌱'.encode()]+[rng.randbytes(i) for i in range(100)]:
            for k,v in encode(b).items(): self.assertEqual(restore(k,v,len(b),digest(b)),b)
    def test_damage(self):
        b=b'abc'*1000
        for k,v in encode(b).items():
            for data in [v[:-1],bytes([v[0]^1])+v[1:]]:
                with self.assertRaises((ValueError,OSError,EOFError,z.ZstdError)): restore(k,data,len(b),digest(b))
    def test_unknown_codec(self):
        with self.assertRaises(ValueError): restore('bad',b'',0,digest(b''))
    def test_length(self):
        with self.assertRaises(ValueError): restore('raw',b'a',2,digest(b'a'))
    def test_fallback(self): self.assertEqual(choose(encode(bytes(range(256)))),'raw')
    def test_duplicates(self):
        t=bench([('text',b'abc')]*20)['totals']
        self.assertEqual((t['logical'],t['selected'],t['duplicates']),(60,3,19))
    def test_filters(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);f=root/'a.txt';f.write_bytes(b'hi')
            for n in ['password.txt','x.exe','.hidden.json','token.csv']: (root/n).write_bytes(b'x')
            (root/'link.txt').symlink_to(f)
            (root/'big.txt').write_bytes(b'x'*11)
            self.assertEqual(list(files(root,10,50,10,collections.Counter())),[('text',b'hi')])
            self.assertEqual(f.read_bytes(),b'hi')
    def test_budget(self):
        with tempfile.TemporaryDirectory() as d:
            for i in range(4): (Path(d)/f'{i}.md').write_bytes(b'ab')
            self.assertEqual(len(list(files(Path(d),10,5,10,collections.Counter()))),2)
    def setUp(self): self.p=Policy()
    def test_modes(self):
        for mode in ['off','metadata','lexical','semantic','hybrid']:
            rev=self.p.put('w','a',b'x',mode)
            self.assertEqual(self.p.publish('w','a',rev,'apple'),mode not in ('off','metadata'))
            for kind in ['lexical','semantic']:
                self.assertEqual(bool(self.p.search('w',{'a'},'APPLE',kind)),mode in (kind,'hybrid'))
    def test_stale_recreate(self):
        r=self.p.put('w','a',b'x','hybrid');self.p.delete('w','a')
        self.p.put('w','a',b'x','hybrid')
        self.assertFalse(self.p.publish('w','a',r,'secret'))
    def test_acl(self):
        self.p.put('w','a',b'x','hybrid');self.p.publish('w','a',1,'apple')
        self.assertFalse(self.p.search('other',{'a'},'apple'))
        self.assertFalse(self.p.search('w',set(),'apple'))
    def test_revoke(self):
        self.p.put('w','a',b'x','hybrid');self.p.publish('w','a',1,'apple')
        self.p.put('w','a',b'x')
        self.assertFalse(self.p.search('w',{'a'},'apple'))
    def test_shared_blob(self):
        for a in ['a','b']:
            self.p.put('w',a,b'x','hybrid');self.p.publish('w',a,1,'apple')
        self.p.delete('w','a')
        self.assertEqual(self.p.search('w',{'a','b'},'apple'),['b'])
