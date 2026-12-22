# Compare files and avoid duplicate uploads

Use `bv compare` on two files the caller can already read. It does not copy, upload, link or delete either file. Run on Linux or macOS with the Node version in `.nvmrc`. Use physical paths without symlinks or parent traversal.

```sh
bv compare left.mp4 right.mp4
mkdir -p ./private
bv compare left.mp4 right.mp4 --workspace coral --cache ./private/compare
bv compare left.mp4 right.mp4 --workspace coral --cache ./private/compare --hint-only
```

Create the cache's parent first. The tool creates the final directory privately. Use an empty dedicated directory owned by the service account. Never expose this command to remote users who provide arbitrary server paths. The CLI emits one JSON decision and accepts `--json` for consistency.

| Result | Meaning |
| --- | --- |
| `equal:false, reason:"size"` | Different lengths. No content reads or cache access. |
| `equal:false, reason:"content"` | Different bytes. Without caching the tool stops after the first differing 256 KiB block. |
| `equal:true, reason:"verified"` | Every byte and the SHA-256 digests matched. |
| `equal:null, reason:"hint_only"` | Same length and no content read. Check `cacheHint` for `likely_equal`, `likely_different` or `unknown`. |

`bytesRead` counts content bytes from both files. Different bytes are a successful comparison. Use the JSON decision, not the shell exit code. Errors including `invalid_source`, `source_changed`, `invalid_cache` and `invalid_options` produce no equality verdict. Retry a changed input once it is stable.

## Integrate on a VPS

```js
import {compareFiles} from 'brinevault/compare'

const decision = await compareFiles(authorizedLeft, authorizedRight, {
  cache: '/srv/brinevault/compare',
  workspace: authenticatedWorkspaceId
})
if (decision.equal === true) {
  // Reuse an existing, authorized asset through the vault reference API.
}
```

The opt-in SQLite cache uses a composite primary key over workspace and a workspace-scoped digest of device and inode. The freshness tag covers device, inode, nanosecond modification and change times, size, mode and link count. A normal comparison reads both equal-size files even on a warm cache, then upserts both fingerprints in one short transaction. A hint never authorizes an overwrite, deletion, reference, or read. Use `--hint-only` to prioritize a queue of likely duplicates. The cache stores no paths or raw SHA-256 digests. The scoped digests still reveal equality within the same workspace. Protect the directory like application state and remove the dedicated cache while idle to reset it.

The comparator opens regular files with no-follow and nonblocking flags and rechecks identities on the open handles and paths. Keep parent directories and the cache on a trusted local filesystem. A hostile process with the service account's privileges or a filesystem that lies about metadata can defeat these checks. For a subsequent upload use an immutable snapshot, then verify again during ingestion. The vault's own scoped uniqueness constraint settles concurrent writers.

## Relational storage

The runnable SQLite example lives in [compare.mjs](../tools/compare.mjs). The [vault migration](../migrations/001.sql) already enforces unique content per workspace and independent asset permissions. For another SQL backend, a cache equivalent in PostgreSQL is below. Bind values and take the workspace from the authenticated context.

```sql
CREATE TABLE file_fingerprints (
  workspace text NOT NULL,
  source bytea NOT NULL,
  revision bytea NOT NULL,
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace, source)
);
SELECT digest FROM file_fingerprints
 WHERE workspace=$1 AND source=$2 AND revision=$3;
INSERT INTO file_fingerprints (workspace,source,revision,digest)
 VALUES ($1,$2,$3,$4)
 ON CONFLICT (workspace,source) DO UPDATE
 SET revision=EXCLUDED.revision, digest=EXCLUDED.digest, checked_at=now();
```

## Document storage

For MongoDB, create a compound unique index, use an immutable revision for lookup and upsert a single document per source. An out-of-order writer can cost a cache miss. Only the current source revision is eligible.

```js
await fingerprints.createIndex({workspace:1,source:1}, {unique:true})
const prior = await fingerprints.findOne(
  {workspace,source,revision}, {projection:{_id:0,digest:1}}
)
await fingerprints.updateOne(
  {workspace,source},
  {$set:{revision,digest,checkedAt:new Date()}},
  {upsert:true}
)
```

For either backend, restrict access to the service role, expire stale hints, authorize each source independently and keep content and reference records separate. Never offer a global hash lookup or grant permissions from a match. PostgreSQL and MongoDB are example mappings. Only SQLite has been exercised here. See [PostgreSQL conflict handling](https://www.postgresql.org/docs/current/sql-insert.html) and [MongoDB compound unique indexes](https://www.mongodb.com/docs/manual/core/index-unique/).

Run `node --test tests/compare.test.mjs` to check short-circuiting, tampered hints, stale metadata, races and redaction.

## Cost of each check

Run `node scripts/bench-compare.mjs` to reproduce the [synthetic comparison](../research/bench-compare.json). The recorded run used Node 24.22.2 on macOS arm64 with an Apple M5. Each path had one warmup and eleven measured runs in seeded order. Equal inputs were two 8 MiB files on the same local filesystem with warm caches.

| Check | Median ms | Content bytes read | Can prove equality |
| --- | ---: | ---: | --- |
| Different size | 0.225 | 0 | Proves inequality |
| Cached hint | 0.437 | 0 | No |
| Direct verification | 6.447 | 16,777,216 | Yes |
| Verification with SQLite refresh | 7.027 | 16,777,216 | Yes |

For a single pair, use the direct check. A cache helps shortlist candidates across repeated scans. Maintaining it adds write overhead to verification.
