<p align="center"><img src="https://raw.githubusercontent.com/Amon20044/BrineVault/main/brand/card.svg" width="920" alt="BrineVault. Keep every byte. Choose what AI can find."></p>

# BrineVault

**Store one original across ten boards and use almost 90% less storage.** In our [controlled reuse test](docs/benchmarks.md#how-much-does-reuse-alone-save), ten copies of the same 4 MiB file went from 40 MiB to 4.15 MiB including the full catalog. That saves **89.63% of stored bytes**. A mixed workspace saved **34.58%**. One unique file cost 3.71% extra. RAM, bandwidth and cloud bills depend on how you run it.

BrineVault is an open-source file deduplication and lossless storage library for Node.js, browsers and Cloudflare Workers. Reuse an original across projects, stream only the parts you need and choose which references an AI agent may search or cite. Uploading a file starts no AI work.

[Install](#try-it-locally) · [Connect a database](docs/plugin.md) · [Personal AI agents](docs/agents.md) · [Benchmarks](docs/benchmarks.md) · [FAQ](docs/faq.md) · [All guides](docs/README.md) · [llms.txt](llms.txt)

[**npm 0.1.0**](https://www.npmjs.com/package/brinevault/v/0.1.0) for supervised pilots · [GPL-3.0-or-later](LICENSE) · [Platform support](SUPPORT.md) · [27 acceptance cases](acceptance.csv)

## Try it locally

Use Node.js 26.15.1 on macOS or Linux. Run this in a new project. No cloud account, model key, Docker container or native build is required.

```sh
npm install brinevault@0.1.0
node node_modules/brinevault/examples/coral/demo.mjs
```

Look for `PASS`. The [demo](examples/coral/demo.mjs) stores two copies, revokes search, deletes one reference and checks the survivor.

For a personal agent, add [Cloud-MCPFS](https://www.npmjs.com/package/cloud-mcpfs) and run the [two-package example](examples/coral/agent.mjs). It gives the agent a reference to an approved brief, withdraws permission and verifies that the next read fails.

```sh
npm install --save-exact cloud-mcpfs@0.1
node node_modules/brinevault/examples/coral/agent.mjs
```

For a browser demo, run `npx --no-install bv serve --demo` and open [the local vault](http://127.0.0.1:8787). Start with the sample, allow text search, find “campaign”, then turn search off and restore the file. Use synthetic data. Any process on this computer can join the demo. Stop it with Ctrl+C to discard its temporary storage.

![BrineVault running locally with four synthetic files, storage totals and search controls](https://raw.githubusercontent.com/Amon20044/BrineVault/main/docs/vault.png)

## Who should use BrineVault?

| What you're building | Where to begin |
| --- | --- |
| A collaborative board or creative asset library with repeated uploads | [Reuse files in CORAL](docs/coral.md) |
| A media editor that seeks through recordings or extracts audio | [Stream with Mediabunny and FFmpeg](docs/media.md) |
| An AI agent that must cite a source and respect revocation | [Search permissions](docs/policy.md) and [Cloud-MCPFS pointers](docs/coral.md) |
| A browser or server tool that reads selected Parquet ranges | [Random reads and the Parquet footer](docs/sdk.md) |
| A service that only needs to check whether two files match | [Compare by size and SHA-256](docs/compare.md) without starting a vault |

A workload made mostly of unique, already compressed files may take more space. The live catalog needs one persistent host. Read [when to use a different approach](docs/use-cases.md#when-a-smaller-tool-is-enough) before migrating.

## Plug it into an existing app

A CORAL board already has a database, a signed-in member and a permission check. Pass those to the [storage plugin](docs/plugin.md). Create the reference table once with `referenceSchema`. The example uses an existing Cloudflare D1 binding, an authenticated BrineVault SDK client and your application's permission callback.

```js
import { d1References, storagePlugin } from 'brinevault/plugin'

const files = storagePlugin({
  client,
  references: d1References(env.DB),
  workspace: session.orgId,
  principal: session.memberId,
  authorize: request => canAccess(session, request)
})

const ref = await files.save(cardId, request.body, {
  name: 'brief.txt', requestId: operationId
})
```

The app keeps `{ id, version, revision }`. On the next request, `await files.stream(cardId)` returns a verified stream. Choose `postgresReferences(pool)`, `mongoReferences(collection)` or `sqliteReferences(db)` to use a different database. The [setup guide](docs/plugin.md) includes the schema, MongoDB unique index, retries, conflict handling and R2 example. Keep service credentials on the trusted side of the application.

## Choose your integration

| Import or command | What it provides |
| --- | --- |
| `brinevault` or `brinevault/node` | Embedded Node vault, policies, verified local restore, recovery |
| `brinevault/server` | Node API, background indexing, authenticated ranges and browser UI |
| `brinevault/sdk` or `brinevault/browser` | [Browser and service client](docs/sdk.md), async streaming, restore workers, [Parquet footer and random reads](docs/sdk.md) |
| `brinevault/plugin` | [Attach storage to a record](docs/plugin.md) with SQLite, D1, PostgreSQL or MongoDB and current authorization checks |
| `brinevault/coral` | [Collect, refresh, read and cite](docs/coral.md) with membership checks and Cloud-MCPFS pointers |
| `brinevault/media` and `brinevault/ffmpeg` | [Mediabunny playback and isolated FFmpeg previews](docs/media.md) |
| `brinevault/cloudflare` | [Worker gateway and optional stateless decoder Container](docs/cloudflare.md) |
| `brinevault/aws` | [EC2 and S3 streaming](docs/ec2.md), verified range reads and audio directly from remote objects |
| `brinevault/replica` | [Immutable R2, AWS S3 and MinIO-compatible snapshots](docs/replica.md) |
| `brinevault/compare` and `brinevault/projections` | [Size-first comparison, optional SQLite cache and database feeds](docs/compare.md) |
| `cargo build --release --locked --offline` | [Rust byte engine and standalone export reader](docs/native.md) |

Browser and Worker root exports select the SDK. Prefer explicit subpaths in full-stack bundlers. The current primary storage engine uses a private local directory. Object-store adapters replicate and recover authorized exports. Keep the live SQL catalog on persistent disk.

## How much storage does file deduplication save?

The answer depends on how often you reuse the same bytes. The first 4 MiB file cost 3.71% extra in our controlled test. Two references to that file saved 48.14% compared with keeping two independent copies.

![Net savings for one 4 MiB original including the full catalog. One reference costs 3.71% extra, ten save 89.63% and a hundred save 98.95%.](https://raw.githubusercontent.com/Amon20044/BrineVault/main/brand/reuse.svg)

| Measurement | Result | Included costs |
| --- | ---: | --- |
| [One asset on ten boards](research/bench-reuse.json) | **89.63%** | Ten references to one identical 4 MiB file, search off, payload and full catalog |
| [One asset on 100 boards](research/bench-reuse.json) | **98.95%** | 100 references to one identical 4 MiB file, search off, payload and full catalog |
| [Mixed local corpus](research/bench-synthetic.json) | **34.58%** | Ten synthetic references, payload and full catalog |
| [Docker RustFS](research/bench-rustfs.json) | **64.32%** | Five synthetic references in two scopes, objects and manifests only |

These percentages measure stored bytes on different workloads. Search indexes, backups, extra copies and request charges can erase savings. [Reproduce the measurements](docs/benchmarks.md) before forecasting a bill.

[Mixed workload chart and byte counts](docs/benchmarks.md#what-the-vault-stored) · [Repeat the RustFS test](docs/rustfs.md)

## What happens under load

In a two-core, 512 MiB local Docker test, all 13,184 mixed SDK operations passed byte, digest or authorization checks. At eight concurrent clients p95 was 119 ms. At 64 clients it rose to 686 ms. The separate [scheduled HTTP test](docs/load.md) shows where rate limiting begins and how the service recovers.

![Measured latency by SDK concurrency](https://raw.githubusercontent.com/Amon20044/BrineVault/main/brand/load.svg)

The separate HTTP test served 80 small requests per second at 8.79 ms p95 with no failed requests. At 900 per second, 22.37% received HTTP 429. The recovery run at 80 per second had no failures. [See the rate limits and recovery chart](docs/load.md#rerun-with-the-docker-queue-set-to-48).

## How compression and decoding work

By default the encoder keeps recognized media and Parquet bytes unchanged. It tries gzip level 6 on text in independent frames up to 1 MiB. A compressed frame must save at least 32 bytes and 3% after overhead. The writer verifies the round trip. The [format guide](docs/format.md) explains exact limits.

A browser worker can decode gzip with the bundled Rust WebAssembly module. The SDK can use a verified server range if local decoding is unavailable. For audio and video, [Mediabunny and the isolated FFmpeg job](docs/media.md) handle playback and previews separately. Restoring the original never requires a media codec.

In a [10 GiB unique-data run](research/scale-unique-10g.json), the Rust-backed service verified 335.86 MiB/s. Peak Node memory was 220.7 MiB, excluding Rust helpers. This was a local measurement on one Apple M5.

## How it works

1. **Write.** The vault checks the workspace, hashes the input, reuses identical content and stores new data in independently verified frames.
2. **Read.** The browser or server requests the frames it needs. A full restore also checks the original length and SHA-256 digest.
3. **Search.** A separate worker indexes permitted text. The service checks the current reference and access policy before returning a result.

![Storage, authorization and reader layers](https://raw.githubusercontent.com/Amon20044/BrineVault/main/brand/layers.svg)

[Architecture](docs/architecture.md) · [Format v1](docs/format.md) · [Policy and offline search](docs/policy.md) · [HTTP API](docs/api.md) · [Research](docs/research.md)

Workspace membership and ownership are checked on each reference. Search, model context and external processing start off. Only supported text is indexed. Storage survives an index failure. The browser verifies frame hashes and uses a bundled Rust/WASM gzip decoder. Media decoding has its own capability and authorization checks. Use an encrypted volume and TLS. There is no built-in encryption at rest.

## Frequently asked questions

**Does storing a file send it to an AI service?** No. Search and model access are separate, opt-in permissions. The included semantic search runs locally.

**Can I run this on S3 or R2?** Keep the primary vault on a persistent host. [S3 and R2 snapshots](docs/replica.md) support recovery and verified reads. The live S3-compatible test ran on Docker RustFS.

**Will the browser change my video?** Restoring returns the original bytes. Playback depends on track support. The [media guide](docs/media.md) covers browser decoding and isolated FFmpeg previews.

[Read all 19 answers](docs/faq.md) · [Check the supported platforms](SUPPORT.md) · [Report a security issue privately](https://github.com/Amon20044/BrineVault/security/advisories/new)

## Development and operations

Clone [the source repository](https://github.com/Amon20044/BrineVault) to run the following commands.

| Goal | Run in the repository |
| --- | --- |
| Setup | `node --version` and `./bv init --local ./vault` |
| Offline demo | `npm run demo` |
| Fast tests | `npm test` |
| Rust and SDK integration | `cargo build --locked --offline && node scripts/native-interop.mjs` |
| Browser on a fresh demo | `ego-browser nodejs < tests/ui/vault.mjs` |
| Local measurement | `./bv bench --seed 42` |
| [VPS and Docker](docs/operations.md) | `docker build -t brinevault:0.1.0 . && node scripts/docker-smoke.mjs` |
| [SDK and HTTP stress](docs/load.md) | `npm run bench:load` then `npm run bench:stress` |
| [Recovery](docs/recovery.md) | `cargo build --locked --offline && node scripts/native-recovery.mjs` |
| [Release checks](docs/release.md) | `node scripts/check-release.mjs && npm run test:package` |

[Support matrix](SUPPORT.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md) · [Third-party terms](NOTICE)

The next release gates are independent cloud drills, Firefox and WebKit testing, sustained unique-media load, parser fuzzing and upgrade recovery. Packed archives, dictionaries, delta chains, arbitrary URL fetching and external AI providers remain outside format v1.
