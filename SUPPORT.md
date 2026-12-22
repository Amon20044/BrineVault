# Support and compatibility

Version 0.1.0 is for development and supervised pilots. There is no production SLA. The current support target is one private POSIX host per live catalog and one scoped session per client.

| Surface | Evidence | Remaining work |
| --- | --- | --- |
| macOS arm64 | Node 26.15.1, native Rust 1.100.1, browser, package install and recovery | Independent hardware and long-duration load |
| Linux x64 | [Hosted native, WASM and Node checks](https://github.com/Amon20044/BrineVault/actions/runs/51097320102) | VPS deployment with live data |
| Application databases | SQLite and HTTP integration, D1, PostgreSQL and MongoDB client contracts | Live D1, PostgreSQL and MongoDB drills |
| Linux arm64 | Dockerized Rust helper, Node API, persistent volume restart, stateless decoder and FFmpeg | Independent Linux arm64 host |
| Windows | Portable Rust and SDK checks passed on Windows CI | No native restore or POSIX file comparator claim |
| Browser | Chromium worker restore, actual VP9 and Opus sample decode, mobile-width layout | Firefox, WebKit, low-memory devices, offline caching |
| Workers | Gateway and private decoder contracts in Node | Live workerd, R2, IAM and Container deployment |
| S3 family | RustFS Docker benchmark and R2/S3 adapter contract tests | Independent MinIO, AWS and R2 drills |

Use the exact Node release in `.nvmrc` for reproduction. Package engines also admit patched Node 24 starting at 24.24.0. Older runtimes are outside the declared range. The v1 reader rejects unknown formats. Test a restored copy on upgrade and retain the previous application plus matching backup. Before 1.0, minor releases may change the public API. Published data formats require explicit reader compatibility tests and migration notes.

For support, include version, platform, command, error code and a synthetic reproduction. Keep private measurements and data out of public issues.
