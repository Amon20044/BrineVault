# Support and compatibility

This is a pre-release for development and supervised pilots. There is no production SLA. The current support target is one private POSIX host per live catalog and one scoped session per client.

| Surface | Evidence | Remaining work |
| --- | --- | --- |
| macOS arm64 | Node 26.15.1, native Rust 1.100.1, browser, package install and recovery | Independent hardware and long-duration load |
| Linux arm64 | Dockerized Rust helper, Node API, persistent volume restart, stateless decoder and FFmpeg | Full native reader matrix and amd64 host |
| Windows | Portable Rust code and SDK CI job specified | No native restore or POSIX file comparator claim |
| Browser | Chromium worker restore, actual VP9 and Opus sample decode, mobile-width layout | Firefox, WebKit, low-memory devices, offline caching |
| Workers | Gateway and private decoder contracts in Node | Live workerd, R2, IAM and Container deployment |
| S3 family | RustFS Docker benchmark and R2/S3 adapter contract tests | Independent MinIO, AWS and R2 drills |

Use the exact Node release in `.nvmrc` for reproduction. Package engines also admit patched Node 24 starting at 24.24.0. Older runtimes are outside the declared range. The v1 reader rejects unknown formats. Test a restored copy on upgrade and retain the previous application plus matching backup. Before 1.0, minor releases may change the public API. Published data formats require explicit reader compatibility tests and migration notes.

For support, include version, platform, command, error code and a synthetic reproduction. Keep private measurements and data out of public issues.
