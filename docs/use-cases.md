# Who should use BrineVault?

BrineVault fits applications where the same asset appears in multiple places, but each use needs its own access, search or retention settings. Start with one workspace and keep the existing originals until you verify recovery.

## Creative teams and collaborative boards

An editor puts a source clip on a campaign board. Another editor needs that clip on a review board under a different name. Store the clip once, keep the returned reference on the first card and create a new reference for the second. The host checks each board's permissions. Removing the review card leaves the campaign original available.

**Try it** with `npm run demo` from the repository root. The [executable CORAL example](../examples/coral/demo.mjs) uses text so you can also verify search revocation. It checks that the two references restore identical bytes, deletes one, runs garbage collection and verifies the other.

[Integrate CORAL](coral.md) · [Understand reference ownership](architecture.md) · [Measure repeated files](benchmarks.md#how-much-does-reuse-alone-save)

## Media editors and transcription services

A user scrubs to a moment near the end of a recording. Open a pinned file and give Mediabunny a range source. For an authorized transcription job, request a time window of mono PCM on a separate FFmpeg worker. Stop decoding if access changes. The application supplies the transcription model and decides where any transcript can be stored.

**Check first** that the browser can decode the track or the isolated preview job supports it. A successful lossless restore says nothing about playback support. Test stereo, seeking and revocation on the codecs your users upload.

[Browser and FFmpeg examples](media.md) · [S3 range reads on EC2](ec2.md)

## AI agents that need to cite a source

A research agent needs evidence from a brief during a single run. Give the brief a searchable reference only after consent. Store its pointer in [Cloud-MCPFS](https://github.com/Amon20044/cloud-mcpfs), then check the current version and purpose again when resolving the pointer. After revocation, confirm the pointer no longer yields text.

**Check first** whether a keyword lookup is enough. In the [100-query synthetic evaluation](policy.md), lexical search found the correct item in the top five on 79 queries. Semantic search alone did so on 40. The included English model missed tested identifiers and Hindi terms.

[Run-scoped memory example](coral.md) · [Policy defaults](policy.md) · [Revocation tests](../tests/coral.test.mjs)

## Data tools that open large files

An analytics UI needs to inspect a Parquet footer before deciding which bytes to fetch. Use the browser or server SDK for seekable reads, and pass metadata to a Parquet library. For searchable records from a relational or document store, select allowed fields and replay changes with a monotonically increasing checkpoint.

**Check first** that your reader accepts random access. A one-byte request can require a full integrity frame. Measure bytes transferred and storage operations as well as local disk savings.

[Browser and service SDK](sdk.md) · [Database projections](../tools/projections.mjs) · [Access and replay tests](../tests/lifecycle.test.mjs)

## When a smaller tool is enough

| Your situation | Where to start |
| --- | --- |
| You only want to compare two files | Run [the standalone comparator](compare.md). No server or catalog is required. |
| You already reuse one object key everywhere | Measure the incremental benefit of frame reuse and per-reference policy before migrating. |
| Most files are unique compressed videos or encrypted backups | Expect little compression. A separate catalog can increase total storage. |
| You need several simultaneous primary hosts or a bucket-only service | Keep your existing primary storage. This version coordinates writes through one local catalog. |
| You require client-side encryption with keys the server never sees | The current service handles plaintext. Use an architecture that satisfies that requirement before ingesting data. |

## How to evaluate a pilot

1. Pick a representative mixture of repeated originals, unique media and edited versions. Count the bytes stored today, including any existing deduplication.
2. Run [the storage benchmark](benchmarks.md) and count the catalog, search data, retained versions, replicas and backups your deployment requires.
3. Verify a restored file byte for byte, revoke one reference and confirm the other still works. Recover from an independent [backup](recovery.md).
4. Replay expected concurrency. Compare [p95 latency, rejected requests and memory](load.md) against your service limits before switching reads.

[Quickstart](../README.md#try-it-locally) · [FAQ](faq.md) · [Support and remaining checks](../SUPPORT.md)
