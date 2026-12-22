<p align="center"><img src="brand/card.svg" width="920" alt="BrineVault. Keep every byte. Choose what AI can find."></p>

# BrineVault

**BrineVault is an open-source file deduplication library and self-hosted storage service for Node.js and browsers.** Store a file once per workspace, reuse it across projects and restore the exact original. Each reference has its own search permissions.

For example, a producer can put the same clip on ten boards and keep one original. A private transcript can stay out of search while an approved copy appears in the team's results. Revoking search access leaves the file available for authorized playback.

[Quickstart](#try-it-locally) · [Who should use it](docs/use-cases.md) · [FAQ](docs/faq.md) · [Benchmarks](docs/benchmarks.md) · [Documentation](docs/README.md)

**0.1.0 release candidate** for supervised pilots. [GPL-3.0-or-later](LICENSE) · [Platform support](SUPPORT.md) · [27 acceptance cases](acceptance.csv)

## Try it locally

Use Node.js 26.15.1 on macOS or Linux. The demo needs no npm install, cloud account, Docker image or model API key.

```sh
git clone https://github.com/Amon20044/BrineVault.git
cd BrineVault
node examples/coral/demo.mjs
./bv serve --demo
```

The [demo](examples/coral/demo.mjs) runs a complete storage test. Look for `PASS` after it verifies both copies, revokes search, deletes one reference and checks the survivor.

Open [the local vault](http://127.0.0.1:8787) for the interactive demo. Start with the sample, allow text search, find “campaign”, then turn search off and restore the file. Use synthetic data. Any process on this computer can join the demo. Stop it with Ctrl+C to discard its temporary storage.

![BrineVault running locally with four synthetic files, storage totals and search controls](docs/vault.png)

## Who should use BrineVault?

| What you're building | Where to begin |
| --- | --- |
| A collaborative board or creative asset library with repeated uploads | [Reuse files in CORAL](docs/coral.md) |
| A media editor that seeks through recordings or extracts audio | [Stream with Mediabunny and FFmpeg](docs/media.md) |
| An AI agent that must cite a source and respect revocation | [Search permissions](docs/policy.md) and [Cloud-MCPFS pointers](docs/coral.md) |
| A browser or server tool that reads selected Parquet ranges | [Random reads and the Parquet footer](docs/sdk.md) |
| A service that only needs to check whether two files match | [Compare by size and SHA-256](docs/compare.md) without starting a vault |

A workload made mostly of unique, already compressed files may take more space. The live catalog needs one persistent host. Read [when to use a different approach](docs/use-cases.md#when-a-smaller-tool-is-enough) before migrating.

## Install the library

The npm registry release is pending. Build the package from the cloned repository, then install it in your application. Replace `/path/to/BrineVault` with your checkout path.

```sh
# In BrineVault
npm pack --ignore-scripts --offline

# In your application
npm install --ignore-scripts --offline /path/to/BrineVault/brinevault-0.1.0.tgz
npx --no-install bv help
```

Save this as `example.mjs` in a fresh project and run `node example.mjs`. It verifies the restored bytes, checks a search result, withdraws permission and checks the remaining reference. A successful run exits without output.

```js
import assert from 'node:assert/strict'
import { Vault } from 'brinevault'

const vault = new Vault('./my-vault')
const ctx = {workspace: 'coral', principal: 'editor'}
try {
  vault.grant(ctx) // Trusted bootstrap only. Authenticate callers in your app.
  const bytes = Buffer.from('Campaign brief • shot 08\r\n')
  const asset = await vault.put(ctx, [bytes], {name: 'brief.md'})
  const copy = vault.reference(ctx, asset.id, {name: 'Board copy'})
  const restored = Buffer.concat(await Array.fromAsync(vault.stream(ctx, copy.id)))
  assert.deepEqual(restored, bytes)
  const enabled = vault.update(ctx, asset.id, {database: 'fulltext'})
  await vault.drain()
  assert.ok(vault.search(ctx, 'campaign').items.some(hit => hit.id === asset.id))
  vault.update(ctx, asset.id, {database: 'off'}, enabled)
  assert.equal(vault.search(ctx, 'campaign').items.some(hit => hit.id === asset.id), false)
  assert.equal((await vault.verify(ctx, copy.id)).verified, true)
} finally {
  vault.close()
}
```

Use a fresh directory for this example. The embedded API uses synchronous SQLite and filesystem operations. Run it in a dedicated thread for interactive work. The HTTP service already provides a bounded worker pool. For large files, pass a readable stream to `put` and stream into a temporary destination instead of concatenating bytes.

## Choose your integration

| Import or command | What it provides |
| --- | --- |
| `brinevault` or `brinevault/node` | Embedded Node vault, policies, verified local restore, recovery |
| `brinevault/server` | Node API, background indexing, authenticated ranges and browser UI |
| `brinevault/sdk` or `brinevault/browser` | [Browser and service client](docs/sdk.md), async streaming, restore workers, [Parquet footer and random reads](docs/sdk.md) |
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

![Net savings for one 4 MiB original including the full catalog. One reference costs 3.71% extra, ten save 89.63% and a hundred save 98.95%.](brand/reuse.svg)

| Measurement | Result | Included costs |
| --- | ---: | --- |
| [One asset on 100 boards](research/bench-reuse.json) | **98.95%** | 100 references to one identical 4 MiB file, search off, payload and full catalog |
| [Mixed local corpus](research/bench-synthetic.json) | **34.58%** | Ten synthetic references, payload and full catalog |
| [Docker RustFS](research/bench-rustfs.json) | **64.32%** | Five synthetic references in two scopes, objects and manifests only |

These percentages measure stored bytes on different workloads. Search indexes, backups, extra copies and request charges can erase savings. [Reproduce the measurements](docs/benchmarks.md) before forecasting a bill.

[Mixed workload chart and byte counts](docs/benchmarks.md#what-the-vault-stored) · [Repeat the RustFS test](docs/rustfs.md)

## What happens under load

In a two-core, 512 MiB local Docker test, all 13,184 mixed SDK operations passed byte, digest or authorization checks. At eight concurrent clients p95 was 119 ms. At 64 clients it rose to 686 ms. The separate [scheduled HTTP test](docs/load.md) shows where rate limiting begins and how the service recovers.

![Measured latency by SDK concurrency](brand/load.svg)

The separate HTTP test served 80 small requests per second at 8.79 ms p95 with no failed requests. At 900 per second, 22.37% received HTTP 429. The recovery run at 80 per second had no failures. [See the rate limits and recovery chart](docs/load.md#rerun-with-the-docker-queue-set-to-48).

## How it works

1. **Write.** The vault checks the workspace, hashes the input, reuses identical content and stores new data in independently verified frames.
2. **Read.** The browser or server requests the frames it needs. A full restore also checks the original length and SHA-256 digest.
3. **Search.** A separate worker indexes permitted text. The service checks the current reference and access policy before returning a result.

![Storage, authorization and reader layers](brand/layers.svg)

[Architecture](docs/architecture.md) · [Format v1](docs/format.md) · [Policy and offline search](docs/policy.md) · [HTTP API](docs/api.md) · [Research](docs/research.md)

Workspace membership and ownership are checked on each reference. Search, model context and external processing start off. Only supported text is indexed. Storage survives an index failure. The browser verifies frame hashes and uses a bundled Rust/WASM gzip decoder. Media decoding has its own capability and authorization checks. Use an encrypted volume and TLS. There is no built-in encryption at rest.

## Frequently asked questions

**Does storing a file send it to an AI service?** No. Search and model access are separate, opt-in permissions. The included semantic search runs locally.

**Can I run this on S3 or R2?** Keep the primary vault on a persistent host. [S3 and R2 snapshots](docs/replica.md) support recovery and verified reads. The live S3-compatible test ran on Docker RustFS.

**Will the browser change my video?** Restoring returns the original bytes. Playback depends on track support. The [media guide](docs/media.md) covers browser decoding and isolated FFmpeg previews.

[Read all 17 answers](docs/faq.md) · [Check the supported platforms](SUPPORT.md) · [Report a security issue privately](https://github.com/Amon20044/BrineVault/security/advisories/new)

## Development and operations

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
