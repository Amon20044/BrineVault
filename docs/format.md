# Format 1

An asset points to one current version. The catalog retains earlier versions until the reference is collected. Each version points to a workspace-local blob identified by its SHA-256 and length. A part joins that blob to a frame and carries its ordinal and logical offset. Frame filenames are random 128-bit identifiers. The checksums describe bytes, never permissions.

| Field | Rule |
| --- | --- |
| `format` | Exactly 1 |
| `size` and `sha256` | Original length and lowercase SHA-256 of the complete original |
| `parts` | Up to 65,536 ordered entries with contiguous offsets from zero |
| `index`, `offset`, `length` | Zero-based ordinal, byte offset and 1 to 1,048,576 decoded bytes |
| `codec` | `identity` or a single `gzip` member |
| `stored` and `checksum` | Stored length up to 1,114,112 bytes and SHA-256 of the encoded frame |
| `sha256` on a part | Decoded frame digest |
| `key` | Opaque local object key included in offline exports, omitted from HTTP manifests |

An empty original has zero parts. With 1 MiB frames the maximum logical length is 64 GiB. Smaller configured frames reduce the limit. Keep the manifest under the 32 MiB reader budget. All size arithmetic must be non-negative and safe. Unknown versions, missing or reordered frames and unsupported base, dictionary or encryption requirements fail closed. A range verifies the frames it consumes. A complete read additionally verifies total size and digest.

The default planner recognizes file signatures, preserves encoded media and Parquet, and tries gzip level 6 for text. It retains the smaller encoding only when savings after eight extra bytes reach both 32 bytes and 3%. Explicit gzip also respects the size threshold. The writer checks the round trip. Deduplication uses the original digest in a workspace, with a codec-specific match for reusable frames.

The writer stages private files, verifies them, syncs objects, then commits references, parts, jobs and idempotency records together. A digest of the canonical part plan detects unintended catalog drift. A trusted export receipt pins the exact manifest bytes for recovery. Hashes alone cannot defend against replacement of both data and the trusted digest.

[Golden mixed export](../crates/native/tests/golden/manifest.json) · [Native reader](native.md) · [Recovery drill](recovery.md)
