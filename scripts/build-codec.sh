#!/bin/sh
# Reproducible browser build from the same locked crates in different checkouts.
set -eu
cd "$(dirname "$0")/.."
registry=$(cd "${CARGO_HOME:-$HOME/.cargo}/registry/src" && pwd -P)
root=$(pwd -P)
# Cargo separates encoded flags with ASCII unit separators. Paths may contain spaces.
sep=$(printf '\037')
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$registry=/cargo/registry/src${sep}--remap-path-prefix=$root=/brinevault"
cargo build --manifest-path browser-codec/Cargo.toml --locked --release --offline --target wasm32-unknown-unknown
