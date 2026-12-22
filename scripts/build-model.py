"""Build an optional, local, read-only table of real GloVe word vectors."""
import hashlib
import json
import math
from pathlib import Path
import sqlite3
import sys
import zipfile

source = Path(sys.argv[1])
with source.open("rb") as f:
    assert hashlib.file_digest(f, "sha256").hexdigest() == "6471382cdd837544bf3ac72497a38715e845897d265b2b424b4761832009c837"
target = Path("models/glove50.sqlite")
if target.exists():
    sys.exit("Move the previous model first.")
db = sqlite3.connect(target)
db.execute("CREATE TABLE vectors (word TEXT PRIMARY KEY, vector BLOB NOT NULL CHECK(length(vector)=50)) WITHOUT ROWID")
with zipfile.ZipFile(source) as archive, archive.open("glove.6B.50d.txt") as data:
    count = 0
    for raw in data:
        word, *row = raw.decode("utf8").split()
        if not word.isalpha() or len(row) != 50:
            continue
        vector = list(map(float,row))
        length = math.sqrt(sum(n*n for n in vector))
        if not length:
            continue
        packed = bytes(round(127*n/length) % 256 for n in vector)
        count += db.execute("INSERT OR IGNORE INTO vectors VALUES (?,?)", (word,packed)).rowcount
        if count == 25000:
            break
db.commit()
db.execute("VACUUM")
db.close()
revision = hashlib.sha256(target.read_bytes()).hexdigest()
print(json.dumps({"source":"stanfordnlp/glove@1db2080b2d94def6e5b0386a523102f9d8849e9d","words":count,
                  "dimension":50,"format":"normalized-int8","license":"ODC-PDDL-1.0","sha256":revision},indent=2))
