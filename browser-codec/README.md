# BrineVault browser gzip decoder

The worker ships with [a compiled module](../packages/sdk/gzip.wasm). It requires no runtime downloads from third parties. Its Rust entry point accepts one gzip member and an exact output length supplied by a validated manifest. The host never supplies a memory address. Input is bounded to 1,114,112 bytes, output to 1,048,576 bytes, and WebAssembly memory to 8 MiB. The decoder consumes the trailer and checks CRC32, ISIZE and EOF. It rejects trailing data or another member. The client also verifies the stored and decoded SHA-256 digests.

The module has no WebAssembly imports, filesystem or network access. Every restore worker has its own instance. A failed decoder never releases partial output. Examine the [loader](../packages/sdk/gzip.mjs) and the [protocol](../packages/sdk/protocol.mjs) for the separate capability and integrity checks.

## Rebuild and check

The bundled artifact was built with Rust 1.100.1, target wasm32-unknown-unknown. This separate Cargo workspace uses two pinned packages and no host bindings. The [build script](../scripts/build-codec.sh) gives dependency and checkout paths stable names so local directory names never reach the module. From the repository root, with the approved crate archives and target already present, run the following.

```sh
cargo tree --manifest-path browser-codec/Cargo.toml --offline --locked --target wasm32-unknown-unknown
cargo test --manifest-path browser-codec/Cargo.toml --offline --locked
cargo clippy --manifest-path browser-codec/Cargo.toml --offline --locked --all-targets -- -D warnings
./scripts/build-codec.sh
cmp browser-codec/target/wasm32-unknown-unknown/release/brinevault_browser_codec.wasm packages/sdk/gzip.wasm
node --test tests/sdk-wasm.test.mjs tests/sdk-static.test.mjs
```

The bundled module is 73,922 bytes. SHA-256 is `b727e0b7b547b6bb9897344c3fac47ae400a54fa87970ac084db471587455e77`. Different Rust toolchains may produce different artifacts. Investigate any mismatch. After reviewing a deliberate rebuild, replace the bundled binary and update SIZE and SHA256 in the loader, then rerun the checks above. Keep the [third-party notices](../packages/sdk/THIRD_PARTY_NOTICES.txt) with the module.

| Crate | Version | Role | License |
| --- | --- | --- | --- |
| [flate2](https://docs.rs/flate2/1.1.11/flate2/bufread/struct.GzDecoder.html) | 1.1.11 | Single gzip member and trailer validation | MIT option |
| [zlib-rs](https://docs.rs/zlib-rs/0.6.10/zlib_rs/) | 0.6.10 | Rust inflater and checksum support | Zlib |

Cargo.lock records both registry archive checksums. Both default feature sets are disabled. The first-party build script sets the maximum WASM linear-memory size at link time.
