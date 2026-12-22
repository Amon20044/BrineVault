# HTTP v1

Use a Bearer credential over TLS or loopback. Each credential maps to one principal and workspace. Responses are private and never cacheable. No caller-selected tenant. An absent or inaccessible asset returns 404. Errors use JSON with an error code. The CLI is the trusted local operator surface.

| Method | Path | Body or result |
| --- | --- | --- |
| GET | /v1/assets?limit=50&after=ID | items, next, workspace, destination, deployment |
| POST | /v1/assets | raw bytes, percent-encoded X-BV-Name, JSON X-BV-Policy, X-BV-Codec, Idempotency-Key. Returns Asset |
| GET, DELETE | /v1/assets/{id} | Asset or deletion acknowledgement |
| POST | /v1/assets/{id}/reference | name and independent policy, returns Asset |
| PATCH | /v1/assets/{id}/policy | policy patch, returns Asset |
| POST | /v1/assets/{id}/reindex | Asset |
| POST | /v1/assets/{id}/verify | verified, sha256, size |
| GET | /v1/assets/{id}/manifest | v1 ordered frame metadata, no storage keys |
| GET | /v1/assets/{id}/parts/{index} | stored octets without Content-Encoding |
| GET, HEAD | /v1/assets/{id}/bytes | entire original or one HTTP range, 206 or 416 |
| GET | /v1/search?q=words&kind=lexical | items with id, name if allowed, snippet, score and citation |

Pin reads with version and revision query parameters. Stale pins return 409. Limit is 1 to 100. Retry failed uploads with the same key and identical arguments. Never replay a changed request with the same key. Use a new key for an intentional new reference. Other writes should be reconciled by reading status before retry. No cross-origin requests by default.

## Revision uploads

GET `/v1/assets/{id}/versions` returns version metadata. POST to that path with the same upload headers as a new asset and both `version` and `revision` query parameters to atomically replace the current version. Provide a new policy with each changed file. Search is off when omitted. Use `client.replace(id, bytes, {name, expected: asset, requestId})`. A stale pin fails with 409. An exact replay of the same request ID does not create another version. Use an expected pin when creating a reference if the caller selected a particular version.
