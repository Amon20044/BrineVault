CREATE TABLE IF NOT EXISTS members (
 workspace TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('writer','reader','disabled')),
 expires INTEGER, PRIMARY KEY(workspace,principal)
) STRICT;
CREATE TABLE IF NOT EXISTS blobs (
 id TEXT PRIMARY KEY, workspace TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL CHECK(size BETWEEN 0 AND 68719476736),
 stored INTEGER NOT NULL CHECK(stored>=0), mediaType TEXT NOT NULL, root TEXT NOT NULL,
 UNIQUE(workspace,sha256), UNIQUE(workspace,id)
) STRICT;
CREATE TABLE IF NOT EXISTS frames (
 key TEXT PRIMARY KEY CHECK(length(key)=32), workspace TEXT NOT NULL, sha256 TEXT NOT NULL,
 codec TEXT NOT NULL CHECK(codec IN ('identity','gzip')), length INTEGER NOT NULL CHECK(length BETWEEN 1 AND 1048576),
 stored INTEGER NOT NULL CHECK(stored BETWEEN 1 AND 1114112), checksum TEXT NOT NULL,
 UNIQUE(workspace,sha256,codec), UNIQUE(workspace,key)
) STRICT;
CREATE TABLE IF NOT EXISTS parts (
 workspace TEXT NOT NULL, blob TEXT NOT NULL, idx INTEGER NOT NULL CHECK(idx BETWEEN 0 AND 65535),
 offset INTEGER NOT NULL CHECK(offset>=0), key TEXT NOT NULL, PRIMARY KEY(blob,idx),
 FOREIGN KEY(workspace,blob) REFERENCES blobs(workspace,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace,key) REFERENCES frames(workspace,key)
) STRICT;
CREATE INDEX IF NOT EXISTS parts_key ON parts(key);
CREATE TABLE IF NOT EXISTS assets (
 id TEXT PRIMARY KEY, workspace TEXT NOT NULL, principal TEXT NOT NULL, name TEXT NOT NULL,
 version INTEGER NOT NULL, revision INTEGER NOT NULL, policy TEXT NOT NULL CHECK(json_valid(policy)),
 state TEXT NOT NULL, reused INTEGER NOT NULL, derivativeBytes INTEGER NOT NULL DEFAULT 0,
 expires INTEGER, deleted INTEGER, UNIQUE(workspace,id),
 FOREIGN KEY(workspace,principal) REFERENCES members(workspace,principal)
) STRICT;
CREATE INDEX IF NOT EXISTS assets_owner ON assets(workspace,principal,id) WHERE deleted IS NULL;
CREATE TABLE IF NOT EXISTS versions (
 workspace TEXT NOT NULL, asset TEXT NOT NULL, version INTEGER NOT NULL, blob TEXT NOT NULL, created INTEGER NOT NULL,
 PRIMARY KEY(asset,version), FOREIGN KEY(workspace,asset) REFERENCES assets(workspace,id),
 FOREIGN KEY(workspace,blob) REFERENCES blobs(workspace,id)
) STRICT;
CREATE INDEX IF NOT EXISTS versions_blob ON versions(blob);
CREATE TABLE IF NOT EXISTS requests (
 workspace TEXT NOT NULL, principal TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
 asset TEXT NOT NULL REFERENCES assets(id), PRIMARY KEY(workspace,principal,request)
) STRICT;
CREATE TABLE IF NOT EXISTS jobs (
 asset TEXT PRIMARY KEY REFERENCES assets(id), version INTEGER NOT NULL, revision INTEGER NOT NULL,
 state TEXT NOT NULL, lease INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0,
 token TEXT, extractor TEXT NOT NULL, model TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS audit (
 asset TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL,
 PRIMARY KEY(asset,revision)
) STRICT;
CREATE VIRTUAL TABLE IF NOT EXISTS segments USING fts5(asset UNINDEXED, revision UNINDEXED, ordinal UNINDEXED, body, tokenize='unicode61');
CREATE TABLE IF NOT EXISTS staging (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
PRAGMA user_version=1;
CREATE TABLE IF NOT EXISTS vectors (
 asset TEXT NOT NULL REFERENCES assets(id), revision INTEGER NOT NULL, ordinal INTEGER NOT NULL,
 body TEXT NOT NULL, model TEXT NOT NULL, embedding BLOB NOT NULL,
 PRIMARY KEY(asset,revision,ordinal)
) STRICT;
