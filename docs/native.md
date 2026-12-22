# Restore an offline export with Rust

Use the native reader to recover exact bytes from an authorized snapshot or open one in a seekable analytics client. A snapshot contains independently decodable objects. Protect it like a copy of the original. Deleting the online reference cannot revoke a snapshot that has already left the service.

## Build and check a known export

Run from the project root. The root native workspace contains no registry dependencies. Auxiliary browser builds have their own manifests. Use stable Rust 1.85 or later, Node.js 24, `cc` and `ar`. The macOS target uses the system SDK's zlib and CommonCrypto. Linux needs zlib and OpenSSL development headers and libraries. This version was exercised on macOS arm64. The byte engine also passed Linux arm64 container tests. The standalone Linux reader matrix remains unverified. Other platforms expose the portable manifest checks and delegate ordinary CLI commands to Node. They return `native_restore_unsupported_platform` for native recovery.

```sh
cargo build --locked --offline
out=$(mktemp -d)
target/debug/bv native-restore crates/native/tests/golden/manifest.json \
  --manifest-sha256 9fb55b6f2492df018a2010e1567058eccc82f87bff580cae2b28e7c101edf847 \
  --objects crates/native/tests/golden/objects --out "$out/full" --json
target/debug/bv native-restore crates/native/tests/golden/manifest.json \
  --manifest-sha256 9fb55b6f2492df018a2010e1567058eccc82f87bff580cae2b28e7c101edf847 \
  --objects crates/native/tests/golden/objects --out "$out/part" --range 3:7 --json
```

The first output contains `helloworld` and reports `{"bytes":10,"integrity":"whole"}`. The second contains `lowo` and reports `{"bytes":4,"integrity":"frames"}`. Ranges start at zero and exclude the end, so this example returns bytes 3 through 6. An HTTP Range header includes its end.

For a real snapshot, retain the `manifestSha256` returned at export time in a separate trusted record. Use that digest with the exported `manifest.json` and `objects` directory. Recomputing trust from a potentially altered copy defeats authentication. Keep export roots, output directories, their ancestors and the executable search path under your control.

## Behavior and limits

- Rust checks the exact manifest bytes against the required digest before parsing. A bounded, embedded Node bridge reads those bytes from stdin with `JSON.parse`. It passes fixed-width frame fields back through a pipe. No file contents, token or storage key go into command arguments. The expected manifest digest is a CLI argument and may appear in process listings.
- The manifest is limited to 32 MiB and 65,536 frames. Each frame expands to at most 1 MiB. Encoded frames have 64 KiB of additional headroom. The JSON bridge has a 192 MiB V8 old-space limit, which excludes other runtime memory. Rust retains the validated frame table and streams payloads one frame at a time.
- The reader accepts v1 identity and single-member gzip. It rejects holes, overlaps, extra gzip data, unsupported codecs, base references, encryption and dictionaries. It hashes encoded bytes before decoding, then checks the frame's original hash. Full restores also check the reassembled SHA-256. A range checks every touched frame, even if only one byte is requested.
- The local adapter opens an object directory descriptor and uses no-follow, nonblocking opens for hexadecimal object keys. The output is a private staging file on the same filesystem as its destination. After verification and file sync, an exclusive hard link publishes it. Existing paths are never replaced. Use a local filesystem supporting hard links. An abrupt kill can leave a hidden `.bv-*.part` file. Check for active restores before cleaning it up. The publication operation does not guarantee parent directory durability across power loss.
- Exit code 0 reports success, 2 signals invalid CLI syntax and 1 signals a failed restore. With `--json`, errors go to stderr as an object with an `error` code. See [Error::code](../crates/native/src/lib.rs) for the complete mapping.
- Other commands execute the project's `src/cli.mjs` with the original argument vector. Set `BV_HOME` to the absolute project directory if relocating the executable. A standalone copy still needs Node on PATH to translate an exported JSON manifest.

## Use the library with Parquet

Call `Manifest::from_export(path, trusted_digest)`, then `LocalStore::new(objects)` and `manifest.file(&store)`. This returns a synchronous `Read + Seek` adapter. In a server, run it on a bounded blocking worker pool. It caches one verified frame for that snapshot and uses binary search to locate the next one. Repeated seeks within one frame avoid another decode.

`file.parquet_footer_range()` reads the PAR1 magic and the final eight bytes and bounds-checks the little-endian footer length against the asset. The returned byte range excludes the trailer. Enforce an application-specific metadata budget before loading it. Pass the seekable file to an approved Parquet reader for Thrift decoding, schema inspection, column selection and row-group processing. This adapter does not interpret those fields or grant access to selected columns. It requires authorization to the entire offline file. The [Apache Parquet file layout](https://parquet.apache.org/docs/file-format/) describes the footer and column locations.

For a new file, call `manifest.restore(&store, None, destination)`. For a custom sink, call `read_into` and discard all staged output on error. A late whole-file digest failure can follow successful writes of individual frames. Manually constructed `Manifest` values must already be trusted by the application.

## Reproduce the checks

```sh
cargo test --offline --locked
cargo fmt --all --check
cargo clippy --offline --locked --all-targets -- -D warnings
cargo doc --offline --locked --no-deps
node scripts/native-interop.mjs
node scripts/native-recovery.mjs
```

The interop drill compares 1,000 seeded samples for each codec against the SDK running in Node, using in-memory HTTP responses. The recovery drill uses a real temporary SQLite vault, removes its source directory and verifies seven exports plus a corruption case. Both scripts use the debug executable built above. Run the optional WebAssembly arithmetic check with the Rust target already installed.

```sh
cargo build --offline --locked --target wasm32-unknown-unknown --lib --release
node scripts/native-wasm.mjs
```

This module exports the native reader's checked frame-span calculation. The smoke test runs in Node. See the [SDK](../packages/sdk/) for browser decoding and worker support.

## Run the Rust frame worker on a server

Build the native executable with `cargo build --release --locked --offline --bin bv-engine`. The resulting `target/release/bv-engine` reads binary requests from a private stdin pipe and flushes one response to stdout for each request. It performs no file lookup or network access. The calling service owns authorization, manifest checks, request deadlines, process supervision and atomic publication. Run the worker under the service account with dedicated pipes. Never expose its raw protocol to a public socket.

Use one sequential session per worker. Hold that worker for a complete file from reset to finish. Wait for each response before advancing. Do not interleave two files or include a verification read as a second contribution to the same digest. The worker reuses three fixed buffers totaling 3,276,801 bytes in addition to the operating system, codec, digest and pipe overhead. Each gzip frame uses a new compression context. Buffers are reused without secure erasure. Separate processes by trust boundary when memory isolation is required.

Each request has a nine-byte header followed by exactly the input bytes. The first byte is the operation. The next two fields are little-endian unsigned 32-bit integers for input length and expected decoded length. Set the latter to zero for encodes and control messages.

| Operation | Request | Response body |
| --- | --- | --- |
| 0 | Encode one raw frame as identity | Original bytes |
| 1 | Try gzip level 6, round-trip any selected compressed frame and compare it byte for byte | Gzip member or original bytes |
| 2 | Decode one gzip member with an exact expected length | Original bytes |
| 3 | Validate an identity frame with an exact expected length | Original bytes |
| 4 | Finish the active file hash, both lengths zero | Empty |
| 5 | Start or reset the file hash, both lengths zero | Empty |

For operation 1 the stored payload must save at least the larger of 32 bytes and 3% after charging eight additional bytes. Raw lengths are 1 through 1,048,576 bytes. Encoded inputs can reach 1,114,112 bytes. An empty file uses operations 5 and 4 with no frame between them. With an active digest, each successful frame contributes its original bytes exactly once. Outside a file session the worker can process standalone frames.

Each 70-byte response header has a status byte (0 success, 1 failure), a codec byte (0 identity, 1 gzip), a four-byte unsigned little-endian body length, 32 raw binary bytes of original SHA-256 and 32 raw binary bytes of stored SHA-256. The body follows immediately. Operation 4 returns the completed digest in the original hash field. Unused control fields are zero. Compare the returned hashes to the trusted manifest before releasing decoded bytes. A failed frame cancels the active digest and returns an empty error response. A truncated or oversized message also terminates the session. Discard incomplete output after any transport failure and restart the whole file on a clean session.

`cargo test --offline --locked --test engine` exercises a real subprocess with 1 MiB requests, mixed round trips, 1,000 seeded inputs per encoder operation, resets, invalid lengths, corrupted gzip and oversized messages. The target uses the same macOS or Linux system libraries as the offline reader. The default `cargo run` target remains `bv`.
