# From a board card to bytes

CORAL needs to put the same clip on several boards, refer to a prior revision, seek into a file and give an agent permission to read a specific brief. A content digest answers whether bytes match. It confers no access. The durable unit an application keeps is a reference with a version and a policy revision.

```text
CORAL / any host application
├── Session → authorized workspace and principal
├── App-owned card → {id, version, revision}
│   ├── Browser or service SDK → Web Streams and random access
│   │   ├── media → Mediabunny sample sinks
│   │   ├── analytics → Parquet metadata or readAt
│   │   └── restore → dedicated worker → verified WASM frames
│   ├── Agent run → purpose check → Cloud-MCPFS pointer
│   └── Worker gateway → optional stateless decoder Container
└── Node API → bounded request workers
    ├── Catalog → members, references, versions, leases, audit
    │   └── Index worker → text windows → FTS5 and optional vectors
    ├── Originals → manifest → independently verified frame files
    │   ├── Rust process → SHA-256, gzip, bounded decode
    │   └── Node built-ins → compatible reader and writer
    └── Recovery → backup or trusted export → R2 / S3 replica
        └── Rust reader → Read + Seek
```

## Decisions

1. **One primary writer domain.** SQLite WAL and fsynced local objects make the commit boundary explicit. A process may die between publishing files and committing the catalog. Unreachable opaque objects are then discoverable by collection. An immutable snapshot travels well across stores. A shared live directory on NFS or a stateless Worker does not have the tested durability model.
2. **References own consent.** Distinct board references can share a blob while retaining independent policy, expiry, ownership and job state. No global hash lookup is exposed. Use separate workspaces for unrelated confidentiality boundaries, even within one organization.
3. **Independent frames.** A bounded decoder can seek without reading a chain of predecessors. Identity and gzip have tested readers. The first representation of a whole file wins within a workspace. A later codec or frame-size preference cannot force a rewrite of a retained blob.
4. **Request isolation.** A Node worker isolates synchronous database and filesystem operations. With the Rust engine each request worker may launch a persistent encoder and decoder. Private pipes serialize operations on each helper. Parallelism comes from workers. The indexer has a separate worker. More workers cost memory and contend for SQLite writes.
5. **Adapters own capabilities.** The host supplies membership, SDK clients, cloud credentials, media modules and any provider-specific retry policy. Codec, manifest, policy and SQL primitives have no CORAL imports. The optional comparison cache never changes core write decisions.

Inspect [the schema](../migrations/001.sql), [storage transactions](../src/vault.mjs), [index lifecycle](../src/search.mjs), [HTTP dispatch](../src/server.mjs) and [native implementation](../crates/native).
