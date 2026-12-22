# Measure BrineVault on local RustFS

The standalone runner measures a disposable S3-compatible target using generated assets. It accepts no endpoint, bucket, real workspace data or storage credentials. The workload never connects to AWS or R2. Use a local Docker context backed by a Unix socket on macOS or Linux, Docker Compose with `up --wait`, Node from `.nvmrc`, and `/usr/bin/curl` 7.84 or newer with AWS SigV4 support.

## Prepare and run

RustFS 1.1.0 is the source of the benchmark binary. The approved Docker Hub OCI index is `rustfs/rustfs@sha256:2b7ab5b97481d4670de29826b09999ec809ad94e1825cec39642023477742620`. A Trivy scan identified vulnerabilities in the upstream image's `busybox`, `busybox-binsh` and `ssl_client` packages. Use a separate minimal runtime that excludes those packages. The application advisory fixes below do not resolve vulnerabilities in base layers. Verify and scan the final runtime before launching the benchmark.

The [Compose template](../compose.rustfs.yaml) and [runner](../scripts/bench-rustfs.mjs) are intended for a local disposable deployment. Run these checks separately from the live test.

```sh
node scripts/bench-rustfs.mjs --check
node --test tests/bench-rustfs.test.mjs
docker build -f Dockerfile.rustfs -t brinevault-rustfs:1.1.0 .
node scripts/bench-rustfs.mjs --run
```

The check validates the Compose template without substitution and checks curl features. It returns `live:false`. The unit tests use an in-memory transport double, inject failures and never contact Docker. Only a successful `--run` emits `live:true`, after actual writes, reads, range checks and cleanup.

## What the numbers mean

Each invocation uses a fresh Docker project, one non-root RustFS container, disposable in-memory storage and an ephemeral port bound to 127.0.0.1. The container console is disabled. The script creates a random bucket and runs a warmup followed by five measured trials with separate key prefixes.

The source is a real temporary BrineVault SQLite vault. A first workspace has two references to the same board text, a deterministic binary asset and a changed revision. A second workspace has another copy of the same text. Only the first pair shares the text representation. The changed binary can reuse the unchanged first 1 MiB frame within its workspace. The script uploads each scoped frame once, then one portable manifest per reference. A restore reads each manifest from RustFS, checks it against the trusted original, validates its layout, decodes all frames and compares both bytes and SHA-256. Three 4 KiB range reads check the start, middle and end of an identity frame. All must return 206, the exact Content-Range and the right bytes.

| JSON field | Interpretation |
| --- | --- |
| `logicalBytes` | Sum of all original references |
| `uniqueBytes` | Exact originals counted once per workspace |
| `payloadBytes` | All distinct uploaded frame bodies |
| `manifestBytes` | Sum of the five serialized reference manifests |
| `storedBytes` | Payload plus manifests, excluding the source catalog and filesystem allocation |
| `savings` | One minus stored bytes divided by logical bytes |
| `downloadBytes` | GET response body bytes, including repeated reads and ranges |
| `requests` | PUT, GET and DELETE attempts for one trial |
| `requestsIncludingWarmupAndBucket` | All six rounds plus bucket creation and removal |
| `medianMs` | Median batch upload, full restore, time to first verified frame and range batch, in milliseconds |

A successful run makes 10 object PUTs, 15 GETs and 10 object DELETEs per round. Totals also include one bucket PUT and one bucket DELETE. Timings include curl process startup, local transfer, staging and verification. These results do not measure RustFS drive use, cluster redundancy, cold disk reads, cloud prices or production throughput. Five measurements are insufficient to report tail latency.

## Isolation and cleanup

Credentials are generated on every invocation. They reach Docker through the child process environment and curl via standard input. Do not print rendered Compose environments or inspect container credentials. Docker administrators can read the temporary environment while the container exists. Use a trusted local machine. HTTP targets are limited to the port Docker reports on loopback. The runner disables curl settings, proxies and redirects, limits response sizes, and uses an eight-second transfer timeout.

A failed PUT is still queued for deletion in case the response was lost. Object cleanup has a 30-second deadline plus any request already in progress. The runner attempts to drop the bucket and always requests `docker compose down --volumes` for its own project. Any failed verification or incomplete cleanup returns a nonzero exit. A host crash or forced kill can leave a project behind. Inspect `docker compose ls --all` and verify the exact generated `bvrustfs` project name before removing only that project's resources. Never prune unrelated Docker volumes.

## Version review

Reviewed 2026-12-22. The upstream [IAM authorization advisory](https://github.com/rustfs/rustfs/security/advisories/GHSA-5w3q-7xwp-p66h) and [multipart quota advisory](https://github.com/rustfs/rustfs/security/advisories/GHSA-f2x7-m8gh-p9q7) identify 1.1.0 as containing fixes. Recheck the [advisory list](https://github.com/rustfs/rustfs/security/advisories) before deployment. The [1.1.0 release](https://github.com/rustfs/rustfs/releases/tag/1.1.0) documents cluster upgrade and bulk-delete limitations. This benchmark uses single-node tmpfs storage and individual deletes. It exercises neither multipart requests nor cluster recovery. See [RustFS Docker instructions](https://docs.rustfs.com/en/installation/container/docker), the [release Dockerfile](https://github.com/rustfs/rustfs/blob/1.1.0/Dockerfile) and [curl option reference](https://curl.se/docs/manpage.html).
