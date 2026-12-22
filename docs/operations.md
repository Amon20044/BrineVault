# Run on a VPS

Use persistent local storage, a dedicated service user, encrypted disk and a reverse proxy providing TLS, request quotas and trusted host validation. Do not mount the project root or host credentials. The base image runs Node and the native Rust helper as uid 10001 without a shell or npm. It listens on port 8080 inside the container.

```sh
export BV_TOKEN="$(openssl rand -hex 32)"
export BV_ORIGIN=http://127.0.0.1:8788
docker compose up -d --build
curl --fail http://127.0.0.1:8788/healthz
docker compose stop
```

The random token above is for a local test. Supply production credentials through a secret manager. The sample maps one token to `BV_WORKSPACE` and `BV_PRINCIPAL`, defaulting to coral and owner. Use a separate scoped token per principal in `serve({dir, credentials, workers})` for multiple accounts. Revoking a token and disabling membership are separate operations. To block reads immediately use `bv grant --vault DIR --workspace ORG --principal USER --role disabled` against the owning catalog. Replace the credentials and restart the service to retire an old token. Avoid logging query strings, authorization headers and response bodies.

`BV_PORT` selects the host port. Set `BV_ORIGIN` to the exact public origin when behind a proxy. The service validates browser origins. Keep the published port on loopback. The Compose profile uses a named volume, 512 MiB budget, tmpfs, dropped capabilities, no privilege escalation and two request workers plus one index worker. Do not remove the volume when stopping services.

## Native mode without Docker

```sh
cargo build --release --locked --offline
export BV_ENGINE=rust
export BV_ENGINE_PATH="$PWD/target/release/bv-engine"
./bv init --local ./vault
./bv serve --vault ./vault --workers 2
```

Set `BV_TOKEN` first. Unset the Compose-only origin variable or set it to the exact local server origin when changing ports. Use an absolute helper path when the package is installed into another project. `BV_ENGINE=node` selects Node built-ins. Use one to sixteen request workers. Start with one or two on a small machine and measure combined RSS, filesystem latency, busy responses, free bytes, job state and restore throughput. The Docker profile limits its waiting queue to 48 requests. Set `BV_QUEUE_LIMIT` from 1 to 4,096 for a measured workload. The embedded `serve` option `queueLimit` defaults to 128. Excess work returns HTTP 429 with a one-second Retry-After. See [concurrency results](load.md). Health reports worker availability. Run `bv doctor` for an integrity check. Monitor and retry failed jobs explicitly. A model outage must not interrupt restoration.

## Recovery and upgrades

Back up before changing versions. Run a recovery drill on a copy, start a single canary process, verify a known original and check search revocation. On failure stop writes, preserve the new volume and restore the previous application and matching backup into a fresh directory. Schema 1 has no supported downgrade migration. Do not attach an older writer to a newer schema. [Recovery details](recovery.md) and [Cloudflare deployment](cloudflare.md).
