"""Optional synthetic-only dictionary experiment using Python 3.14's standard library."""
import json
import random
import statistics
import sys
from time import perf_counter

try:
    from compression import zstd
except ImportError:
    sys.exit(2)


def rows(family, n):
    return [json.dumps({'board': f'{family}-{k//25}', 'event': f'{family}/{k}',
                        'action': ['move', 'line', 'scale'][k % 3], 'actor': k % 7,
                        'coordinates': [40+k % 16, k % 256], 'opacity': (k % 10)/10,
                        'tool': 'brush', 'created': k+1750000000}).encode() for k in range(n)]


train, test = rows('story', 1200), rows('product', 600)
start = perf_counter()
dictionary = zstd.train_dict(train, 4096)
train_ms = (perf_counter()-start)*1000
sizes = {}
rng = random.Random(42)
times = {'plain':[], 'trained':[]}
for rep in range(-1, 5):
    names=list(times)
    rng.shuffle(names)
    for name in names:
        d = dictionary if name=='trained' else None
        start = perf_counter()
        frames = [zstd.compress(b, level=3, zstd_dict=d) for b in test]
        for b, frame in zip(test, frames):
            if zstd.decompress(frame, zstd_dict=d) != b:
                raise ValueError('Failed dictionary round trip')
        if rep>=0:
            times[name].append((perf_counter()-start)*1000)
        sizes[name] = sum(map(len,frames))
print(json.dumps(dict(status='measured', python=sys.version.split()[0], zstd=zstd.zstd_version,
    trainRows=len(train), testRows=len(test), logicalBytes=sum(map(len,test)), trainMs=round(train_ms,3),
    plainBytes=sizes['plain'], trainedBytes=sizes['trained'], dictionaryBytes=len(dictionary.dict_content),
    amortizedBytes=sizes['trained']+len(dictionary.dict_content),
    roundTripMs={k:round(statistics.median(v),3) for k,v in times.items()})))
