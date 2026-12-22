# Verification record

The [acceptance matrix](../acceptance.csv) distinguishes a passing exercised path from incomplete production coverage. All local fixtures in the package are synthetic or individually licensed. Private scan results stay outside the repository.

| Exercise | Evidence |
| --- | --- |
| Store, find, revoke, recover, collect | [Executable CORAL journey](../examples/coral/demo.mjs) |
| Application plugin | [Client contracts and live SQLite](../tests/plugin.test.mjs), [disposable database check](../scripts/check-references.mjs), [agent round trip](../examples/coral/agent.mjs) |
| Browser | [Desktop](vault.png), [375 px layout](mobile.png), [WASM reader](../tests/ui/interop.mjs) and [media sample test](../tests/ui/media.mjs) |
| Compatibility | [Native comparison](../scripts/native-interop.mjs), [old mixed export](../crates/native/tests/golden/manifest.json) |
| Linux container | [Persistent VPS and private decoder smoke](../scripts/docker-smoke.mjs) |
| Storage | [Mixed](../research/bench-synthetic.json), [reuse](../research/bench-reuse.json), [RustFS](../research/bench-rustfs.json), [S3-compatible drill](../research/s3-drill.json) |
| Throughput and search | [Engine medians](../research/bench-engine.json), [unique 1 GiB](../research/scale-unique.json), [unique 10 GiB](../research/scale-unique-10g.json), [quality](../research/search-eval.json) |
| Concurrency | [Mixed SDK and scheduled HTTP](load.md) |
| npm package | [Offline install, SDK and uninstall](../scripts/package-test.mjs) |
| Release limits | [Platform table](../SUPPORT.md), [security](../SECURITY.md), [release procedure](release.md) |
