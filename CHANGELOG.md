# Changelog

## 0.1.0

Install with `npm install brinevault@0.1.0`. The project targets supervised pilots.

- Added [database adapters](docs/plugin.md) for SQLite, Cloudflare D1, PostgreSQL and MongoDB, plus a [working Cloud-MCPFS integration](docs/agents.md).
- Added scoped exact-file and fixed-frame reuse, identity and gzip, verified streaming, transactional policy updates, backup, collection and a standalone Rust reader.
- Added a multicore Node service with an optional persistent Rust byte engine, TypeScript declarations, browser workers and a bundled Rust WebAssembly decoder.
- Added metadata, FTS5, offline semantic and hybrid retrieval, checkpointed SQL or document projections, a CORAL integration and Cloud-MCPFS evidence pointers.
- Added R2 and S3 snapshot adapters, a Cloudflare gateway, a stateless decoder profile, Parquet random reads, optional Mediabunny samples and an isolated FFmpeg 9.1 preview job.
- Added a separate size-first comparator, optional SQLite hints, synthetic performance and search reports, a Docker RustFS drill and a private offline benchmarking path.

See [support](SUPPORT.md) and the [acceptance matrix](acceptance.csv) for release limitations.
