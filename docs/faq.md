# BrineVault FAQ

[Quickstart](../README.md#try-it-locally) · [Who should use it](use-cases.md) · [Storage measurements](benchmarks.md) · [Limits](../SUPPORT.md)

## What is BrineVault?

BrineVault is an open-source file deduplication library and self-hosted storage service for Node.js and browser applications. Within one workspace, two board cards can share the same stored file while keeping different names, lifetimes and search permissions. The original bytes remain recoverable even if indexing fails.

## When will it save storage?

It saves the most when people upload the same originals repeatedly. In a [controlled test](benchmarks.md#how-much-does-reuse-alone-save), storing one 4 MiB file on two boards saved 48.14% against two independent copies. Reusing it on 100 boards saved 98.95%. Both measurements include the entire closed SQLite catalog and exclude backups.

A single copy cost 3.71% extra. The [mixed synthetic test](benchmarks.md#what-the-vault-stored) saved 34.58%. If your application already stores a single object and shares its key, you already capture much of the benefit of file reuse. Measure against what you store today.

## Does it change video or audio quality?

No. Restoring a file returns its original bytes. When your application requests a preview or PCM audio stream, the decoder produces it separately. Two visually similar exports with different bytes remain distinct originals. See [media handling](media.md).

## Does BrineVault compare two files without storing them?

Yes. From the checkout, run `./bv compare left.mp4 right.mp4` on files you can already read. Different sizes rule out equality immediately. For equal sizes the tool compares the bytes and verifies SHA-256. Optional SQLite hints can prioritize likely matches. A hint alone never proves equality. See [comparison and database examples](compare.md).

## Can different customers share a stored file?

Deduplication is scoped to a workspace. Identical uploads in different workspaces stay separate. Inside one workspace a reference still requires the correct identity and permission. Keep customers who must never learn about one another's uploads in separate workspaces. See [security boundaries](../SECURITY.md).

## What happens if I delete one copy?

Deleting a reference removes that path to the file. A second live reference keeps the original available. Garbage collection can reclaim unreachable data later. Backups and exported snapshots have independent retention. The [CORAL demo](../examples/coral/demo.mjs) deletes one reference, runs collection and verifies the survivor.

## Does uploading a file send it to an AI provider?

No. Text and semantic search start off, as does permission to use content in a model's context. Version 1 rejects external model processing. If you opt into local semantic search, the included English model runs on the host. The operational catalog still keeps the information needed to authorize reads and restore files. See [search controls and retention](policy.md).

## Can I revoke access after an agent has used a file?

You can block future reads. An agent may already hold a copy, so the host must expire its saved context separately. The [Cloud-MCPFS integration](coral.md) stores a small, versioned pointer for a run and checks permission again when resolving it. Keep raw documents and credentials out of run memory.

## Can I search PDFs, videos or non-English text?

The built-in extractor accepts plain UTF-8 text up to 4 MiB. It does not transcribe audio or run optical character recognition. Store an authorized transcript or caption as a separate text asset. Lexical search handles exact terms that the small English embedding model can miss. Check the [query results by category](../research/search-eval.json) before choosing a search mode.

## What runs in a browser?

The [browser SDK](sdk.md) can restore in a worker with a bundled Rust WebAssembly gzip decoder. If local decoding is unavailable it can request a verified, version-pinned range from the server. Corrupt frames fail verification. Video and audio playback have a separate codec check. Applications can provide Mediabunny for supported tracks or request an authorized [FFmpeg preview](media.md). Chromium was tested. Firefox and WebKit remain open checks.

## Can it read part of a Parquet file?

Yes. Open a pinned file with `client.openFile(id)` and pass it to `parquetFooter(file)`. You can then use `file.readAt` to request selected offsets. Only the frames covering those reads are verified. Supply your own Parquet reader for row groups, predicates or SQL. [Random access example](sdk.md)

## Can I use Amazon S3 or Cloudflare R2 as the primary store?

The current live vault needs a persistent local filesystem and a SQLite catalog. You can put immutable export snapshots in [S3 or R2](replica.md), read verified ranges remotely and recover from them. Keep a separate catalog backup for permissions and history. Docker RustFS was tested with real S3-compatible requests. Live AWS, R2 and MinIO drills remain outstanding.

## Can I run it on a VPS or Cloudflare Workers?

The [VPS service](operations.md) runs the Node API with a bounded worker pool and optional native Rust helpers. A [Cloudflare Worker](cloudflare.md) can authorize requests and forward them to that service. The optional Container decodes individual frames. Keep the live vault on a persistent host.

## How large can one file be?

Version 1 allows up to 65,536 frames. At 1 MiB per frame the format ceiling is 64 GiB. Smaller frames reduce the ceiling. Individual endpoints and preview jobs have lower limits. The [10 GiB test](../research/scale-unique-10g.json) exercised distinct frames, random reads, cancellation, resume and full verification. See the [format limits](format.md).

## Is it encrypted at rest?

BrineVault does not encrypt the vault itself. Use an encrypted volume, TLS and private backups. Digests detect changed bytes when the expected digest is trusted. They do not prevent someone with disk access from reading the file. See [deployment controls](../SECURITY.md).

## Where can I install it and which license applies?

Run `npm install brinevault@0.1.0` and follow the [local quickstart](../README.md#try-it-locally). The [npm package](https://www.npmjs.com/package/brinevault) has no third-party JavaScript runtime dependencies. The project uses [GPL-3.0-or-later](../LICENSE). Review the [separate component notices](../NOTICE) before redistributing a build.

## How do I connect a database I already use?

Use [the storage plugin](plugin.md) with an existing PostgreSQL pool, MongoDB collection, D1 binding or Node SQLite connection. Keep your normal authentication and authorization checks. The database stores a reference per workspace, principal and application record. The live vault owns the original.

## Will it cut my memory cost by 90%?

The [ten-board test](../research/bench-reuse.json) saved 89.63% of stored bytes when one 4 MiB original replaced ten independent copies. This measures disk use. To estimate a bill, measure your own reuse, storage class, backups, requests, transfer and worker memory. A [separate 10 GiB test](../research/scale-unique-10g.json) measured peak Node memory during streaming.

## Is it ready for production?

Use 0.1.0 for a supervised pilot with a rollback path. Review the [27 acceptance cases](../acceptance.csv), especially cloud recovery, browser coverage and concurrent updates. Test restore from an independent backup and replay your workload before making it the only copy of a file.
