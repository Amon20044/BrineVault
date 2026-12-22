#!/bin/sh
set -eu
node scripts/check-release.mjs
cargo fmt --all --check
cargo clippy --locked --offline --all-targets -- -D warnings
cargo test --offline --locked
cargo build --offline --locked
cargo build --release --offline --locked
cargo fmt --manifest-path browser-codec/Cargo.toml --check
cargo test --manifest-path browser-codec/Cargo.toml --locked --offline
cargo clippy --manifest-path browser-codec/Cargo.toml --offline --locked --all-targets -- -D warnings
./scripts/build-codec.sh
cmp browser-codec/target/wasm32-unknown-unknown/release/brinevault_browser_codec.wasm packages/sdk/gzip.wasm
cargo build --offline --locked --target wasm32-unknown-unknown --lib --release
node scripts/native-wasm.mjs
node scripts/native-interop.mjs
node scripts/native-recovery.mjs
npm test
BV_ENGINE=rust npm test
npm run demo
BV_ENGINE=rust npm run demo
npm run test:package
