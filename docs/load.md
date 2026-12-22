# Stress and capacity tests

These tests use generated content, a fresh container bound to an ephemeral loopback port and an isolated Docker volume. Both scripts remove their container and volume in a finally block. They accept no target URL or bucket. The remote object-store workload has its own [RustFS results](rustfs.md).

## Reproduce the runs

Build with `docker build -t brinevault:0.1.0 .`. Run the two drivers separately with Node 26.15.1. The second requires Grafana k6 2.4.0 already installed. Capture stdout as JSON and retain stderr for phase progress.

```sh
npm run --silent bench:load > sdk-result.json
npm run --silent bench:stress > http-result.json
```

The SDK driver measures complete operations. The HTTP driver schedules arrivals independently of previous request completion. That distinction matters under pressure. If requests slow down, a fixed number of clients naturally sends less traffic. A fixed arrival rate keeps attempting its schedule and records missed iterations.

**Acceptance targets** apply during normal load and recovery. The 95th percentile must remain below 300 ms, request failures below 1%, and incorrect results and unauthorized successes at zero. The HTTP driver additionally requires no dropped normal-load iterations. Deliberate overload is reported separately, including 429 responses. Treat 429 as a failed attempt for capacity planning. Retry only idempotent operations with a bounded budget and jitter, respecting Retry-After.

## End-to-end SDK traffic

![SDK latency from the median to the 99th percentile by client count](../brand/load.svg)

[Raw SDK profile](../research/bench-sdk-load.json) · [Driver](../scripts/load.mjs) · [Chart generator](../scripts/bench-report.mjs)

The Apple M5 host ran a Linux arm64 Docker service with two CPU cores, 512 MiB, two Rust-backed request workers, a separate indexer and a queue of 128. A three-second warmup preceded five 15-second target phases. The driver finishes outstanding operations before closing a phase. Operations run in a fixed mix of 30% seeks, 15% restores, 15% status checks, 15% lexical or hybrid searches, 10% duplicate writes or retries, 5% unique writes, 5% whole verifications and 5% unauthenticated attempts. Each operation checks returned bytes, digests, expected object, result membership or access denial. Some SDK operations perform multiple HTTP calls.

| Clients | Operations | Ops/s | p50 ms | p95 ms | p99 ms | Cumulative peak MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1,589 | 105.8 | 5.5 | 31.4 | 49.6 | 170 |
| 8 | 2,304 | 153.2 | 47.1 | 119.0 | 210.1 | 191 |
| 24 | 3,781 | 250.3 | 74.8 | 204.3 | 248.7 | 237 |
| 64 | 3,354 | 217.8 | 203.6 | 686.2 | 917.9 | 266 |
| 4 after overload | 2,156 | 143.4 | 22.2 | 73.6 | 119.4 | 268 |

All 13,184 measured SDK operations passed. Concurrency beyond 24 in this run raised tail latency and reduced throughput. After a container restart the service answered a health check in 627 ms, restored the target digest, returned the authorized hybrid hit and passed a complete integrity check of 682 retained originals. The Docker cgroup peak includes page cache, helpers and container-side probes. It excludes the load generator. The SDK uses nearest-rank percentiles, and k6 uses its own trend interpolation.

## Scheduled HTTP traffic

The [HTTP scenario](../scripts/http-load.js) uses 20% range reads, 20% status, 20% search and 10% each whole reads, retried writes, verification and intended 401 responses. Each request checks its expected response. The dataset is a small compressible text record, so these numbers are distinct from the media-heavy SDK profile. The [runner](../scripts/stress.mjs) disables telemetry, strips the environment, checks the loopback binding and verifies the original and catalog after overload.

The [initial run](../research/bench-k6-initial.json) reported 33 iterations missed by the generator at 80 requests/s. It failed that scheduling gate, even though all 2,368 completed normal requests returned the expected results. At 900 requests/s there were 9,125 busy responses out of 17,832 completed attempts, with p95 of 521.4 ms across responses. The next run reserved more virtual users in advance and used a shorter 48-request queue on the VPS. More than one parameter changed, so differences cannot be attributed solely to the queue.

## Rerun with the Docker queue set to 48

![Successful request p95 rose from 9.76 ms to 146.38 ms under stress, then fell to 11.45 ms. The stress phase rejected 22.37% of requests.](../brand/http.svg)

[Aggregate k6 results](../research/bench-k6.json) include all attempts and separately report latency for successful authorized requests. Fast rejections can make overall latency look artificially low under overload.

| Scheduled requests/s | Phase | Completed | Missed | HTTP 429 | All p95 ms | Successful p95 ms | Successful p99 ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 25 | warmup | 126 | 0 | 0 | 19.49 | 20.61 | 36.76 |
| 80 | normal | 2,401 | 0 | 0 | 8.79 | 9.76 | 19.29 |
| 250 | peak | 5,001 | 0 | 0 | 14.94 | 15.87 | 24.77 |
| 900 | stress | 18,000 | 0 | 4,026 | 132.12 | 146.38 | 182.17 |
| 80 | recovery | 1,601 | 0 | 0 | 9.89 | 11.45 | 18.51 |

At 80 and 250 scheduled requests/s there were no failed requests. At 900/s the service returned HTTP 429 on 22.37% of attempts. There were no server errors, transport failures, wrong results, unauthorized successes, missed iterations or out-of-memory kills in this rerun. The post-stress phase returned to zero errors. The cgroup peaked at 146.23 MiB and the post-run integrity check passed. The generator can start one extra iteration at a phase boundary. These are single-run observations on a local machine.

## How to apply these results

Start with the normal-load profile, then replay the application's real size mix using approved synthetic substitutes. Alert on p95, p99, 429 rate, replica failures, queue depth, free disk, model backlog, cgroup memory and failed integrity checks. Run `npm run bench:soak` for an optional hour at 80 scheduled requests/s. Repeat on the intended instance family and storage class. These local runs do not establish an EC2 capacity guarantee, long-term leak rate or a hosted service SLA.
