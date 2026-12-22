# BrineVault documentation

Start with [the local demo](../README.md#try-it-locally). It stores the same brief twice, makes only one reference searchable, withdraws permission and verifies both originals. The [FAQ](faq.md) covers common integration questions and the [use cases](use-cases.md) explain when the approach pays off.

## Build an integration

| I want to | Read | Try or inspect |
| --- | --- | --- |
| Connect D1, PostgreSQL, MongoDB or SQLite | [Database plugin](plugin.md) | [Adapter contract](../tools/plugin.d.mts) |
| Give a personal assistant a revocable citation | [Agent integration](agents.md) | [Two-package demo](../examples/coral/agent.mjs) |
| Save, stream or seek in a file | [Node and browser SDK](sdk.md) | [Client source](../packages/sdk/index.mjs) |
| Use existing board permissions | [CORAL and Cloud-MCPFS](coral.md) | [Demo](../examples/coral/demo.mjs) |
| Compare local files by size and SHA-256 | [Comparison and optional SQLite index](compare.md) | [Comparator](../tools/compare.mjs) |
| Read a Parquet footer | [Random access](sdk.md) | [Verified fixture](../fixtures/parquet/) |
| Preview video or extract audio | [Mediabunny and FFmpeg](media.md) | [Media tests](../scripts/media-smoke.mjs) |
| Control which text an agent can find | [Policy and offline search](policy.md) | [Search evaluation](../research/search-eval.json) |
| Build an HTTP client | [API reference](api.md) | [Server tests](../tests/api.test.mjs) |

## Run a service

- [Deploy on a VPS](operations.md) or [connect an EC2 instance to S3](ec2.md).
- [Use a Cloudflare Worker and optional decoder Container](cloudflare.md).
- [Replicate exports to R2 or S3](replica.md), then [restore an independent copy](recovery.md).
- Review the [threat model](../SECURITY.md) and [tested platforms](../SUPPORT.md) before accepting real data.

## Read the evidence

| Question | Report | Underlying data |
| --- | --- | --- |
| How much storage did a mixed workspace use? | [Storage measurements](benchmarks.md#what-the-vault-stored) | [Synthetic workload](../research/bench-synthetic.json) |
| What changes when the same original appears on 100 boards? | [Reuse chart](benchmarks.md#how-much-does-reuse-alone-save) | [Five reference counts](../research/bench-reuse.json) |
| How do concurrent clients affect a complete operation? | [SDK latency](load.md#end-to-end-sdk-traffic) | [SDK phases](../research/bench-sdk-load.json) |
| What happens during overload and recovery? | [Scheduled HTTP rates](load.md#rerun-with-the-docker-queue-set-to-48) | [k6 rerun](../research/bench-k6.json) |
| Does streaming work with unique data? | [Large-file tests](benchmarks.md#unique-data-stress) | [10 GiB run](../research/scale-unique-10g.json) |
| What was tested against S3-compatible storage? | [RustFS methodology](rustfs.md) | [Benchmark](../research/bench-rustfs.json) and [restore drill](../research/s3-drill.json) |

Use `npm run charts` in the checkout to rebuild the reuse, SDK and HTTP charts from the recorded public data. This command reads the reports without starting a new load test. To cite a result, link the underlying file at the commit you evaluated and keep its workload, denominator and exclusions alongside the number. [Citation metadata](../CITATION.cff)

## Review the implementation

[Architecture](architecture.md) · [Storage format](format.md) · [Rust engine](native.md) · [Research](research.md) · [Verification record](status.md) · [Acceptance matrix](../acceptance.csv) · [Release procedure](release.md)
