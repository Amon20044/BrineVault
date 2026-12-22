# Security and reporting

Use [GitHub private vulnerability reporting](https://github.com/Amon20044/BrineVault/security/advisories/new) to reach the maintainers. Keep security reports out of public issues. Include a minimal synthetic reproducer, affected version and impact. Never include live credentials, customer media, prompts, asset IDs or signed URLs. No public incident mailbox or response time is currently guaranteed.

## Threat model

- The caller, file bytes, document text, URLs, query strings, manifests and provider responses can be malicious. Use TLS, a trusted origin, bounded request bodies, short-lived scoped credentials and per-tenant rate limits. Do not expose the demo or the administrative CLI.
- A member may try to enumerate another principal's content. The service derives identity from credentials and restricts current references, jobs and results. Deduplication is workspace-local. Within a workspace a reuse flag or timing can reveal equality. Do not group mutually distrustful users in one deduplication domain.
- A corrupted object must fail integrity checks before a verified restore is published. The catalog, executable paths, host, ACL callbacks and trusted export receipts remain trust anchors. Use an encrypted volume and private backups. An operator with disk access can read data. Secure deletion cannot be promised on flash media or snapshots.
- Indexing data and snippets can be sensitive. Treat retrieved text as untrusted evidence. Keep analysis authorization separate from ingestion and enforce it again before a model or tool receives anything. Revocation cannot retract external copies.
- Keep the Docker socket outside all public services. Isolate the optional FFmpeg job runner, bound concurrency and use an updated runtime. Only accept authenticated media sources. Disable direct URL ingestion and playlists. Store previews only under an explicit retention policy.
- SQLite is a single-host catalog. Plan for disk exhaustion, a failed indexer, unavailable models and orphan cleanup. Back up and restore on independent storage. Large repeated inputs can consume CPU even when deduplication eliminates storage.

## Supply chain

Use the locked toolchains, [SBOM](research/sbom.cdx.json), [release checks](docs/release.md) and [component notices](NOTICE). The base npm package has no third-party JavaScript dependencies. The two browser-codec dependencies are pinned. Scan the exact image and lockfiles before each rollout. Static RustFS and FFmpeg binaries have limited scanner visibility. An empty scanner report does not establish safety. The final VPS image contains selected runtime files from the build stages. Check the source OS package inventory separately because scratch images lack package metadata.
