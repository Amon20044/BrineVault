# Storage benchmarks

For concurrency, tail latency and recovery under pressure see [the load report](load.md).

Run `bv bench --seed 42` for a reproducible synthetic workload. The [recorded run](../research/bench-synthetic.json) uses Node 24.22.2 on an Apple M5, macOS arm64, on 2026-12-22. Expect timing variation. The dictionary experiment needs Python 3.14 with the standard `compression.zstd` module and reports its absence explicitly. Other synthetic experiments work without Python.

## What the vault stored

![Of 1,206,093 logical bytes, the mixed fixture occupied 633,353 payload bytes and 155,648 catalog bytes.](../brand/benchmarks.svg)

The workload has 10 references, including one duplicate and one edited whiteboard. It also contains Hindi, Arabic and English transcript text, a CSV export, two pseudorandom inputs, a binary bitmap, gzipped SVG and a small PDF. A disk-backed vault ingested the inputs under one workspace with search off, reopened the catalog, streamed every restore twice and compared every byte.

| Quantity | Bytes |
| --- | ---: |
| Logical references L | 1,206,093 |
| Unique originals U | 1,068,050 |
| Stored objects P | 633,353 |
| Closed SQLite catalog M | 155,648 |
| Total P + M | 789,001 |

Whole-file reuse saved 11.45% of L. The default frame planner saved 40.70% of U. **Net savings were 34.58%** after charging this entire database to one workspace. This measures file lengths after closing SQLite. Filesystem block rounding, directories, transient journals, replicas, remote charges and backups are outside this run. Tiny workloads can cost more than their originals.

Median batch upload took 85.4 ms. The first restore sweep after reopen took 3.951 ms for all 10 references at 291.1 MiB/s, including 4.064 ms process CPU. First verified frame took 0.499 ms. The second sweep took 3.361 ms. Reopening a database leaves OS caches intact. These are local application timings with no network transfer. P95 and isolated peak restore RSS are unavailable. There were five measured batches after one warmup, with seeded upload order.

## How to read the other fields

- `automatic` runs the actual 1 MiB frame encoder once per unique input in memory, including its integrity checks. It measures payload before frame-level reuse and catalog cost.
- `codecs` compares whole-file identity, gzip 6, Brotli 4/9 and Zstandard 1/3/6/9/15. Every candidate decodes to exactly the original. Encode and decode times are medians of five corpus totals. Each file gets one warmup and a seeded permutation of the codecs for each repetition. This avoids keeping all private originals in memory.
- `selectedPayloadBytes` is a research comparison across those whole-file candidates, including codecs outside the released reader. It keeps identity unless the candidate saves at least 32 bytes and 3% after metadata. Parquet with matching PAR1 markers stays raw. `modeledMetadataBytes` charges a four-byte reference per file and one compact JSON record per unique object with schema, codec, two lengths and two SHA-256 fields. `modeledNetSavings` uses that model. For observed on-disk cost, use `localVault`.
- The fractions are `1 - U/L`, `1 - P/U` and `1 - (P + M)/L`. Zero denominators return JSON null. A 95% claim would require the total to fit within 5% of L. This run falls well short.

## Experiments kept separate from the vault format

**Shifted edits.** One 12 MiB pseudorandom source, an eight-byte insertion and a 41-byte deletion total 37,748,703 bytes. At 256 KiB, fixed blocks retained every byte. The content-defined experiment needed 13,132,531 unique bytes and 109.1 ms of scanning plus 11.4 ms of SHA-256. The report also covers 64 KiB, 1 MiB and 4 MiB. The benchmark-only `gear32-v1` variant uses a SHAKE-derived table from the run seed, minimum target/4, maximum target×4 and two masks around the target. Its boundaries differ from other [FastCDC implementations](https://www.usenix.org/conference/atc16/technical-sessions/presentation/xia). Each plan verifies reconstructed file hashes. Chunk counts and scan time matter as well as byte reuse.

**Packing and dependent frames.** The 1,024 independently readable buffers require 5, 2 and 1 simulated object writes at 4, 16 and 64 MiB respectively. Every slice was compared in memory. Deleting the first frame in the 16 MiB design wastes 16,384 bytes until compaction rewrites 16,747,514 bytes. A separate DEFLATE experiment uses a 30,000-byte base as a preset dictionary. The edited input produced a 247-byte dependent frame. The unrelated input expanded and retained identity. These are deterministic byte and operation counts. No cloud requests ran.

**Trained dictionary.** A 4,096-byte Zstandard dictionary trained on 1,200 generated story-board records reduced 600 held-out product-board records from 79,145 compressed bytes to 37,219 including the dictionary. Both families share a schema. Median round-trip time rose from 2.47 to 6.78 ms. Real data can behave differently.

**Index.** A separate in-memory SQLite FTS5 experiment rebuilt 2,000 generated rows in 3.68 ms and used 344,064 allocated bytes. It measures index construction and BM25 queries independently of asset processing.

## Private offline run

Choose a dedicated local sample folder when possible. On Linux or macOS with Python 3, check the counts first.

```sh
bv bench --root "$HOME/Downloads/BenchmarkSamples" --offline --dry-run
bv bench --downloads --offline --dry-run
bv bench --downloads --offline --max-files 500 --max-total 512MiB --max-file 16MiB --seed 42
bv bench --downloads --offline --include parquet
```

The size and count options above are the defaults. Positive byte limits accept B, KiB, MiB and GiB. Maximum settings are 100,000 files, 1 GiB per file and 1 TiB total. Large individual files require several times their size in available memory for compression and comparison. The scanner samples across small, medium and large files by extension group, with boundaries at 64 KiB and 1 MiB. Use a comma-separated allowlist of `text`, `media`, `document`, `archive`, `parquet` or recognized extensions such as `md,csv,pdf`. Parquet identity checks include the final eight bytes and a middle slice. Group-specific counts are suppressed below five unique Parquet files.

The scanner opens paths relative to directory handles, rejects symlinks and hardlinks, checks identities before and after reading, and skips detectable cloud placeholders, other devices, nested repositories and sensitive-looking names. The traversal is bounded to 100,000 entries and 24 nested levels. File contents stay on a private local pipe and in memory. No private data goes through SQLite, search, models, archive extraction, shell execution or network clients. Keep results private and do not publish small cohorts. Disconnect networking for independent isolation. The flag selects the offline code path and does not alter OS settings.

Name filters cannot recognize every sensitive item. Avoid cloud-synced folders and mounts. File size limits disproportionately exclude videos and other large files. A private run reports aggregate counts, sizes and timings only. The downloadable JSON in this repository contains synthetic measurements only. A separately licensed public corpus, cloud bill and forced cold-cache run remain unmeasured.

## How much does reuse alone save?

![The first 4 MiB file costs 3.71% extra. A second reference saves 48.14% and 100 references save 98.95%.](../brand/reuse.svg)

One pseudorandom 4 MiB file reused within one workspace, search off. This experiment verifies every reference, closes the database and measures payload plus the full catalog. Run `node scripts/bench-reuse.mjs`. [Raw output](../research/bench-reuse.json).

| References | Logical bytes | Payload + catalog | Net saved |
| ---: | ---: | ---: | ---: |
| 1 | 4,194,304 | 4,349,952 | −3.71% |
| 2 | 8,388,608 | 4,349,952 | 48.14% |
| 10 | 41,943,040 | 4,349,952 | 89.63% |
| 20 | 83,886,080 | 4,358,144 | 94.80% |
| 100 | 419,430,400 | 4,411,392 | **98.95%** |

The highest measured saving depends on all 100 references pointing to identical bytes. It excludes indexes, backups and additional replicas. It cannot be generalized to unique videos or billing.

## Engine trade-offs

Run `npm run bench:engine` after building the release helper. [Raw medians](../research/bench-engine.json) came from five repetitions after warmup on Apple M5 arm64, Node 26.15.1. Each iteration writes and fully restores 8 MiB. Text must compress and pseudorandom data must stay raw.

| Input | Engine | Write ms | Read ms | First frame ms |
| --- | --- | ---: | ---: | ---: |
| Text | Node | 59.900 | 7.680 | 1.012 |
| Text | Rust | 55.172 | 9.291 | 1.300 |
| Pseudorandom | Node | 56.927 | 11.986 | 1.588 |
| Pseudorandom | Rust | 48.482 | 12.145 | 1.616 |

Rust wrote faster in both cases. Node read faster. Peak Node RSS was 174,464 KiB for the built-in path and 168,576 KiB for the Rust path, whose two helpers used 4,496 and 3,952 KiB at the final sample. The counters do not measure simultaneous peak memory. Use cgroup memory measurements on a representative VPS before sizing a worker pool.

## Scale and recovery

The [1 GiB](../research/scale.json) and [10 GiB](../research/scale-10g.json) streams cycled 16 synthetic media frames. Both verified the first, middle and final seeks, interrupted and resumed a read, and verified the whole original. Peak Node RSS was 167,936 and 215,200 KiB respectively, excluding helpers. These workloads exercise stream size and metadata growth with heavy reuse. We also ran separate fully unique workloads below. The [S3-compatible drill](ec2.md) includes remote audio, Parquet and authorization changes. The [search evaluation](policy.md) covers 100 labeled queries.

## Unique-data stress

Run `BV_ENGINE=rust node scripts/scale.mjs --unique` and add `--nightly` for 10 GiB. A deterministic generator supplies distinct 1 MiB pseudorandom frames. Every measured frame occupied its full logical size. Both runs checked the actual object count and byte total, verified three 4 KiB seeks, interrupted after three frames, resumed from a pinned boundary, compared each byte to the regenerated stream and verified the full SHA-256 again.

| Original | Distinct objects | Ingest MiB/s | Full verify MiB/s | First / middle / last seek ms | Node peak MiB |
| --- | ---: | ---: | ---: | --- | ---: |
| [1 GiB](../research/scale-unique.json) | 1,024 | 115.78 | 712.04 | 6.04 / 4.01 / 2.70 | 207.8 |
| [10 GiB](../research/scale-unique-10g.json) | 10,240 | 71.72 | 335.86 | 47.14 / 31.85 / 28.32 | 220.7 |

One run per size on the local M5 with a Rust helper. Ingest includes data generation, staged writes and fsync. Verification includes disk reads, decoding and integrity checks. The second read can benefit from OS cache. The process peak excludes separate helper processes. Background activity was not isolated. These are scale and correctness observations, with no confidence interval or cold-storage throughput claim. The 10 GiB test needs 12 GiB or more free in the system temporary directory and removes its own generated files.
