# Reproduce the BrineVault npm package

The [npm package](https://www.npmjs.com/package/brinevault) is `brinevault`. Source is hosted at [Amon20044/BrineVault](https://github.com/Amon20044/BrineVault). Recheck npm scope ownership, rights to the mark, license obligations and vulnerability feeds at release time. No publishing token is needed for any local step.

## Verify the published build

The public `brinevault@0.1.0` archive was built from [19c32dd](https://github.com/Amon20044/BrineVault/tree/19c32dde4f40599846874e37b7bd6cc45b14f670). That commit passed [Linux, macOS and Windows checks](https://github.com/Amon20044/BrineVault/actions/runs/51103840457). Use it for byte-for-byte reproduction. Main also carries later documentation and adapter checks.

```sh
npm view brinevault@0.1.0 dist.integrity
```

Compare the registry response with `sha512-h0n3o8FwDHIW6pv3oa1iZ029vxAclLRMlB1nZytRqisVD+sFrEG13Fhdd4wWdI/fm+orhlZEJcT8ahhZLwxnmQ==`. A verified installation in a fresh directory ran both [the CORAL demo](../examples/coral/demo.mjs) and [the agent revocation demo](../examples/coral/agent.mjs).

## Reproduce from source

Run `./scripts/verify-local.sh` to execute the source and package checks below in sequence.

Use a clean checkout, Node 26.15.1, Rust 1.100.1 and the wasm32-unknown-unknown target. Linux native builds require zlib and OpenSSL headers. Prepare the two exact archives in `browser-codec/Cargo.lock` before using offline mode. No bundled model download or npm install is needed to run tests.

```sh
cargo fmt --all --check
cargo clippy --locked --offline --all-targets -- -D warnings
cargo test --locked --offline
cargo build --locked --offline
cargo build --locked --offline --release
cargo test --manifest-path browser-codec/Cargo.toml --locked --offline
./scripts/build-codec.sh
cmp browser-codec/target/wasm32-unknown-unknown/release/brinevault_browser_codec.wasm packages/sdk/gzip.wasm
cargo build --locked --offline --target wasm32-unknown-unknown --lib --release
node scripts/native-wasm.mjs
node scripts/native-interop.mjs
node scripts/native-recovery.mjs
npm test
BV_ENGINE=rust npm test
npm run demo
node scripts/check-release.mjs
npm run test:package
```

Repeat the [browser](sdk.md), [media](media.md), [VPS](operations.md) and [RustFS](rustfs.md) drills in an isolated environment. Run `BV_ENGINE=rust node scripts/scale.mjs --nightly` for 10 GiB. Run `node scripts/search-eval.mjs` to review search quality. Report distinct findings for supported and untested platforms.

## Artifacts and review

Run `gitleaks dir --redact --no-banner .` in the clean export and `trivy fs --scanners vuln .` with a fresh advisory database. Scan the exact runtime and build images including individual copied libraries. Review the partial coverage of static binaries. The [CycloneDX inventory](../research/sbom.cdx.json) covers the npm library, bundled WASM dependencies and offline data. It excludes host libraries, Docker bases and integrations supplied by the application.

```sh
mkdir -p dist
npm pack --offline --ignore-scripts --pack-destination dist
shasum -a 256 dist/brinevault-0.1.0.tgz
```

Inspect the package manifest, install offline in a new directory and run the example against synthetic data. Keep the source archive, original third-party notices, build scripts, model provenance and exact corresponding source for redistributed binaries alongside release artifacts. Revalidate GPL compliance for any combined distribution. No workflow publishes this package, deploys to a cloud service or touches a live bucket. Resolve open acceptance gates before announcing production availability.

## Local load and security gates

With the local images built, run `npm run bench:load` for actual SDK work and `npm run bench:stress` with the reviewed k6 2.4.0 binary for scheduled request rates. Run `npm run bench:soak` separately for the optional one-hour endurance check. Use `./scripts/security.sh --images` in the clean export once the exact scanners and images are available. Browser and scanner checks are local release gates. The hosted workflow has no access to this machine, its preapproved scanners, its browsers or any deployment credentials.
