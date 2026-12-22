# Evidence for storage and search choices

Reviewed 2026-12-22. The practical choice for Coral is to reuse exact content within an authorized workspace, preserve independently readable frames, and keep searchable projections under a separate policy. Measure the entire catalog when comparing deployments. A smaller payload can still increase total cost if it takes many more requests to restore.

## Local evidence

| Workload | Measured result | Interpretation |
| --- | --- | --- |
| [Disk-backed local vault](../research/bench-synthetic.json) | 1,206,093 logical bytes became 633,353 object bytes plus 155,648 catalog bytes. Net savings were 34.58%. | Ten synthetic references in one workspace, including a deliberate duplicate. The catalog is charged in full. |
| [Docker RustFS 1.1.0](../research/bench-rustfs.json) | Five references across two workspaces comprised 4,028,000 logical bytes. Objects used 1,434,602 bytes and manifests 2,443 bytes. Each round restored all five references and verified three ranges. | The 64.32% object-side saving includes shared frames and whole-file reuse. It excludes RustFS filesystem overhead and the source SQLite database. This corpus differs from the local vault run. |
| [File comparison](../research/bench-compare.json) | Comparing two equal 8 MiB files read 16 MiB. Disagreeing sizes and advisory cache queries read zero payload bytes. | A hint helps select candidates for verification. The access decision remains separate. |

Run `bv bench --seed 42`, `node scripts/bench-compare.mjs` and the [RustFS procedure](rustfs.md) separately. The [methodology](benchmarks.md) explains warmups, repeated measurements and the difference between experimental codecs and released readers. Private Downloads files and identifiers are excluded from this research corpus. None of these results establishes a general savings percentage.

## Peer-reviewed work

Each experiment below is a local comparison inspired by a paper. The original systems, private traces and hardware have not been reproduced here. No paper implementation was imported.

### Exact matches before block matches

Dutch T. Meyer and William J. Bolosky, [A Study of Practical Deduplication](https://www.usenix.org/conference/fast11/study-practical-deduplication), FAST 2011. The [study](https://www.usenix.org/legacy/events/fast11/tech/full_papers/Meyer.pdf) measured four weeks of filesystem data across 857 Microsoft desktop computers. It compared whole files with increasingly fine block-level matches on live and backup images. The hardware population was Windows desktops. This was a storage trace study, without a common restore-speed test machine.

Whole-file matching captured roughly three quarters of the most aggressive block method's savings on live filesystems and 87% on backups. These percentages divide bytes saved by a different method's savings. They do not describe the fraction of original bytes removed. A creative agency's media mix can differ substantially from the desktop population.

**Local check.** In the synthetic report compare `logicalBytes` with `uniqueBytes` before any codec. Then compare `revisions` for whole and fixed blocks. The main corpus removed 11.45% through exact matches. The separate shifted-revision corpus had no exact duplicate file. A fair production trial must compare methods on the same authorized inputs.

### Shift-resistant boundaries

Wen Xia, Yukun Zhou, Hong Jiang, Dan Feng, Yu Hua, Yuchong Hu, Qing Liu and Yucheng Zhang, [FastCDC: A Fast and Efficient Content-Defined Chunking Approach for Data Deduplication](https://www.usenix.org/conference/atc16/technical-sessions/presentation/xia), USENIX ATC 2016. The [paper](https://files.usenix.org/s3fs-public/cdn/atc16-paper-xia.pdf) used source, archive, web, database and VM datasets on Intel i7-4770 and i7-930 systems. Baselines included Rabin, Gear and asymmetric-extremum chunking. It evaluated chunking speed, chunk-size distributions and redundancy detected. Its CPU and KiB-scale target sizes limit direct transfer to a browser or a networked store.

**Local check.** Compare `fixed` and `gear32-v1` in `bv bench --seed 42`. Across a 12 MiB base, insertion and deletion, the 256 KiB fixed plan retained all 37,748,703 bytes. The normalized Gear experiment retained 13,132,531 bytes but spent about 109 ms scanning and 11 ms hashing. It uses its own seed and 32-bit boundary variant. Count extra references and retrieval calls before adopting it as a persisted format.

### Native acceleration

Sreeharsha Udayashankar, Abdelrahman Baba and Samer Al-Kiswany, [VectorCDC: Accelerating Data Deduplication with Vector Instructions](https://www.usenix.org/conference/fast25/presentation/udayashankar), FAST 2025. The [evaluation](https://www.usenix.org/system/files/fast25-udayashankar.pdf) includes Debian VM images, development backups and Linux data on CloudLab AMD EPYC Rome and Intel Ice Lake hosts. It compared vectorized hashless chunkers against scalar AE and RAM, FastCDC and other baselines, measuring throughput and retained savings. SSE and AVX widths depend on the processor.

**Proposed experiment.** Replay the exact seeded revision workload at each target on x86-64, arm64 and browser engines. Compare identical algorithm variants with vectorization enabled and disabled. Check chunk offsets, restored hashes, scan CPU, wall time and peak memory separately. The current JavaScript scan on Apple M5 does not measure VectorCDC. No SIMD or WASM throughput estimate is extrapolated.

### Small immutable records

Hao Huang, Yifeng Zhang, Yanqi Pan, Wen Xia, Xiangyu Zou, Darong Yang, Jubin Zhong and Hua Liao, [Towards Condensed and Efficient Read-Only File System via Sort-Enhanced Compression](https://www.usenix.org/conference/fast26/presentation/huang), FAST 2026. The [RubikFS study](https://www.usenix.org/system/files/fast26-huang.pdf) compared read-only images such as embedded filesystems and container workloads against EROFS and Squashfs. Its 32-core, 128 GiB host ran FEMU/QEMU experiments, including a two-core, 1 GiB guest. Metrics included compression ratio, unnecessary reads and access cost. Mutable per-user assets add deletion and security constraints outside that image-building workload.

**Local check and next trial.** The `packs` experiment places 1,024 independent frames into 4, 16 or 64 MiB containers. At 16 MiB, two writes suffice, but deleting the first 16 KiB would require rewriting 16,747,514 bytes to reclaim it. These are simulated pack operations. Next compare insertion order with similarity grouping within one workspace and sensitivity class. Measure bytes fetched for a 4 KiB request, compaction work after 10% deletion and whether revocation leaves readable data. Never train a shared compression context across security domains.

### Protected backup assumptions

Jingyuan Yang, Jun Wu, Ruilin Wu, Jingwei Li, Patrick P. C. Lee, Xiong Li and Xiaosong Zhang, [ShieldReduce: Fine-Grained Shielded Data Reduction](https://www.usenix.org/conference/atc25/presentation/yang-jingyuan), USENIX ATC 2025. The [evaluation](https://www.usenix.org/system/files/atc25-yang-jingyuan.pdf) used Linux releases, website backups, Cassandra container snapshots and synthetic operating-system changes on Alibaba Cloud with Intel Xeon SGXv2 and SSD storage. It compared DEBE, ForwardDelta and other protected baselines for reduction, upload and restore performance. The design relies on trusted enclave initialization, authenticated code and inaccessible enclave memory even if the cloud host is compromised.

**Local check.** Compare the changed and unrelated versions in `deltas`. The 30,000-byte synthetic base produced a 247-byte dependent frame for a small edit. An unrelated input expanded. Before persisting dependencies, test deletion of the base, interrupted rebasing and restore from a clean backup. BrineVault has no enclave attestation path. Workspace isolation and checksums do not give the paper's confidentiality guarantees.

### Parquet and selective reads

Pascal Ginter and Viktor Leis, [Active Data Lakes: Regaining Physical Data Independence Without Losing Interoperability](https://www.vldb.org/pvldb/vol19/p1372-ginter.pdf), PVLDB 19(6), 2026, [DOI 10.14778/3797919.3797941](https://doi.org/10.14778/3797919.3797941). One experiment timed a full scan of scale-factor-50 lineitem data from S3. DuckDB 1.2.1 and a prefetch service used separate c5n.9xlarge instances in the same availability zone. Comparisons included direct DuckDB and Spark 4.0.1 reading Parquet. Objects were warmed first. Query-engine latency for full scans cannot predict selective browser reads.

**Proposed experiment.** Follow the [Apache Parquet layout](https://parquet.apache.org/docs/file-format/). Fetch the last eight bytes, validate the indicated footer bounds, then request only selected column chunks. Compare bytes fetched, round trips and time to first row with a whole-file download. Require byte-for-byte reconstruction of the original. Keep the original seekable and treat any reordered table as a separate derivative. The RustFS fixture exercises generic byte ranges. A real analytical engine and private Parquet corpus were outside that measurement.

## Proceedings search and evidence gaps

The search covered deduplication, rolling hashes, data compression, storage and Parquet. These are scope notes from the accessible proceedings, not an exhaustive literature survey.

| Venue | What was checked |
| --- | --- |
| [FAST 2026](https://www.usenix.org/conference/fast26/technical-sessions) | The read-only image study above supplied the grouping and read-amplification question. |
| [ATC 2025](https://www.usenix.org/conference/atc25/technical-sessions) | The full schedule did not load consistently. The ShieldReduce landing page and PDF were accessible. [USENIX ended ATC after 2025](https://www.usenix.org/blog/usenix-atc-announcement). |
| [OSDI 2026](https://www.usenix.org/conference/osdi26) | The conference page and indexed schedule were discoverable. Direct retrieval of the technical-session listing failed. No performance claim is drawn from it. |
| [SOSP 2026](https://sigops.org/s/conferences/sosp/2026/) | The program includes compact tensor storage. Model-specific representations are outside a format that must preserve arbitrary file bytes. |
| [EuroSys 2026](https://2026.eurosys.org/papers.html) | Found a rolling-hash reuse paper for delta compression. The [ACM full text](https://doi.org/10.1145/3767295.3803596) was unavailable. This is a lead only. |
| [SIGMOD 2026](https://2026.sigmod.org/sigmod_papers.shtml) | The list includes floating-point, LZ4 and inverted-index compression. Evaluate separately on typed derivatives before changing a general archive. |
| [VLDB 2026](https://vldb.org/2026/program.html) | The program includes multimodal storage and Parquet alternatives. The PVLDB experiment above is directly relevant to range planning. |

The EuroSys lead is *Once Rolling Hashing is Enough: Exploiting Rolling Hash Reuse in Delta Compression*, by Haoliang Tan, Wenhao Ou, Xiangyu Zou, Cai Deng, Yanqi Pan, Hao Huang, Zhaoquan Gu and Wen Xia. Workloads, hardware, baselines and measured values remain unverified. A proposed comparison would reuse boundaries across the same edited versions and compare CPU time and output size with independent scans. No preprint or publisher benchmark was treated as an independently reproduced result.

## Implementation references

These are upstream engineering references. Vendor throughput charts are excluded from the local comparison.

- [Meta Zstandard](https://github.com/meta/zstd) documents dictionary training for related small records. The local test trained on 1,200 generated rows from one family and evaluated 600 from a different family with the same schema. Total size fell from 79,145 to 37,219 bytes including the 4,096-byte dictionary. Median round-trip time increased from 2.47 to 6.78 ms. A release would need the exact dictionary pinned and recoverable with its frames.
- [Restic's repository design](https://github.com/restic/restic/blob/master/doc/design.rst) separates snapshots, packs and indexes. [Kopia's architecture](https://kopia.io/docs/advanced/architecture/) describes mapping a block to its containing object, offset and length. A future packing trial should rebuild that mapping on a clean machine and verify every live reference before deleting obsolete packs.
- [Google Brunsli](https://github.com/google/brunsli) describes reversible JPEG repacking. The safe baseline is identity. A candidate reader must recover original JPEG bytes including metadata on both native and browser clients. This experiment was not run.

## Provider contracts and limits

The [replica interface](replica.md) is distinct from live search. Local contract doubles and an isolated RustFS test cannot establish AWS, R2, AI Search or Bedrock interoperability. No third-party AI ingestion or cloud billing operation was performed for this review.

| Surface | Documented behavior and consequence |
| --- | --- |
| [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/) and [limits](https://developers.cloudflare.com/r2/platform/limits/) | Use the account endpoint and signing region `auto`. Range GETs and conditional creates are documented. Maximum single-part upload is 5 GiB, with a 4.995 TiB multipart upload ceiling and nominal 5 TiB object limit. Use independently verified frames, private prefixes and an application-owned authorization check. |
| [S3 multipart](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html) and [GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) | The documented multipart ceiling is 48.8 TiB with up to 10,000 parts. A GET takes one byte range. Validate 206, Content-Range and response length. The application has tighter limits. Do not infer full-file integrity from one range or multipart ETag. |
| [Cloudflare AI Search R2 source](https://developers.cloudflare.com/ai-search/configuration/data-source/r2/), [formats](https://developers.cloudflare.com/ai-search/configuration/data-source/) and [sync](https://developers.cloudflare.com/ai-search/configuration/indexing/syncing/) | Text and Markdown inputs are limited to 10 MiB. PDFs are limited to 4 MiB without OCR and 10 MiB with OCR. Generic octet streams are unsuitable. Include/exclude paths and custom metadata constrain ingestion and retrieval. Sync processes changes and deletions every 24 hours by default, configurable down to 15 minutes. Manual jobs have a 30-second cooldown. Extracted Markdown adds separate storage. Processing-region guarantees were not verified. |
| [Bedrock S3 source](https://docs.aws.amazon.com/bedrock/latest/userguide/s3-data-source-connector.html), [formats](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-ds.html), [configuration](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent_S3DataSourceConfiguration.html) and [deletion](https://docs.aws.amazon.com/bedrock/latest/userguide/kb-ds-delete.html) | Keep bucket and knowledge base in the same AWS Region. The S3 API configuration accepts one inclusion prefix. Document examples include UTF-8 text, Markdown and PDF with a 50 MB file quota. Incremental sync handles additions, edits and deletes. On data-source deletion, DELETE and RETAIN govern embeddings. The vector store itself survives, and cleanup can fail. |

**Revocation drill.** Use two isolated synthetic scopes with identical bytes. Authorize text extraction on one reference, then suspend the index worker. Revoke access, replay the stale job and query as both owners and as an outsider. The catalog must deny stale content, snippets, counts and citations before any remote cleanup. Repeat after the provider reports completion. A permitted storage destination grants no AI processing authority. A future provider trial requires separate consent, isolated derivative prefixes and a fresh review of region, retention and filtering guarantees.

## Request and storage economics

Rates below are in USD, reviewed 2026-12-22. Apply the account's current region, tier and contractual prices before making a purchasing decision. Metrics in the local runs are bytes and operation counts. Fees below are calculations, not observed bills.

**Cloudflare R2 Standard.** The [pricing schedule](https://developers.cloudflare.com/r2/pricing/) lists $0.015 per GB-month for the review date. It announces $0.0185 for new or restarted pay-as-you-go subscriptions from 2027-01-01 and existing subscriptions from 2027-03-15. Class A writes and lists cost $4.50 per million. Class B reads and heads cost $0.36 per million. Standard has no retrieval fee and direct R2 egress is free. Apply the monthly 10 GB-month, one million A and ten million B free allowances only once to the account, then account for rounding to billing units. Storage is based on daily peaks averaged over the billing period.

**AWS S3 Standard.** The [AWS worked example](https://aws.amazon.com/blogs/storage/monitor-data-transfer-costs-related-to-amazon-s3-replication/) uses $0.023 per GB-month and $0.005 per thousand PUTs. The [S3 pricing page](https://aws.amazon.com/s3/pricing/) gives a Standard GET example of $0.0004 per thousand. The interactive regional tariff was not independently extracted. Use these only as illustrative US rates. Price transfer, replication, retrieval for other classes and any minimum retention separately.

**Worked request comparison.** Assume an application performs one million PUTs and ten million GETs in a month, with allowances already consumed and no retries. R2 operations cost $4.50 + $3.60 = $8.10. Using the example S3 rates gives $5 + $4 = $9. These totals exclude storage and transfer. For actual budgeting, add storage of all retained objects, manifests, garbage, backups, database and derivatives, plus retrieval, transfer, compute, extraction, embeddings and index service costs. Do not treat manifest writes, range GETs or read-after-write verification as free. For example, the [replica bridge](replica.md) checks a manifest before writing, then reads back each newly persisted object.
