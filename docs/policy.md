# Search is a separate permission

A member needs active workspace membership and ownership of the reference. A reader can read current references. A writer can also create, change policy and delete. Grants are trusted operator actions. Each lookup constrains workspace, principal, retention and current version. Reusing bytes does not copy permissions.

| Option | Meaning |
| --- | --- |
| `database` | `off` by default, `metadata` permits name search, `fulltext` permits supported text and names |
| `ai_search` | `off` by default, `semantic` permits local vectors, `hybrid` requires `fulltext` |
| `processing` | `local` by default, `self_hosted` for explicitly permitted server work |
| `model_context` | Off by default. Requires AI search and a separate application purpose check |
| `external_egress` | Always false. Requests for external processing fail closed |
| `extract` | The only extractor is `text`. An empty array prohibits text indexing |
| `retention_days` | Null retains the reference until deletion. A positive day count sets expiry |
| `destination` | `local` primary. Separately authorize any replica or export |

The operational catalog always contains enough information to authorize and restore data. Turning searchable metadata off does not erase internal names, integrity records or membership. Semantic-only search retains snippet text beside vectors. Do not opt into it for material that must have no searchable plaintext. Data is unencrypted at this layer.

## Lifecycle

A committed write can be restored immediately. Supported search jobs advance from queued to extracting, indexing and ready. Text support covers plain UTF-8 up to 4 MiB, 400 whitespace-separated words per window with 60 overlapping, at most 2,048 windows and 65,536 UTF-16 units per window. Malformed, unsupported or oversized inputs remain stored. A server cannot satisfy device-only extraction and reports `local_required`. Work is leased. Stale workers must still hold the correct job token, asset version and policy revision when publishing.

```js
const asset = await client.status(id)
const indexed = await client.updatePolicy(id, {
  database: 'fulltext', ai_search: 'hybrid', processing: 'self_hosted'
}, {expected: asset})
// Poll status with a bounded deadline. The storage receipt is already valid.
await client.updatePolicy(id, {
  database: 'off', ai_search: 'off', model_context: false
}, {expected: indexed})
```

Changes clear previous jobs and derived rows transactionally. A version change starts with fresh consent. A model change invalidates older vector matches. Use `client.reindex(id, {expected: asset})` after correcting a provider or changing a model. Expiry is checked on reads and collection removes expired data. Physical remnants in backups, journals, exported snapshots, caches or already received context have separate retention responsibilities.

## Offline search

The included model is a [Stanford GloVe](https://github.com/stanfordnlp/GloVe) 6B subset, 25,000 English words, 50 dimensions, normalized and quantized to signed bytes. [Metadata and checksum](../models/glove50.json) pin the read-only table. The loader checks it before opening. It is only accessed when AI search needs it. [Rebuild](../scripts/build-model.py) from a matching upstream archive in a separate clean output directory. Supply a verified archive path. No user content is sent to Stanford or any model provider.

The local model averages word vectors and normalizes the result. Queries scan authorized vectors with an exact dot product and bounded candidate storage. Hybrid search fuses lexical and semantic ranks. English vectors have weak coverage for names and no direct coverage of the tested Hindi terms, identifiers or timecodes. Keep lexical retrieval enabled for those workloads. This implementation has linear search cost in authorized vectors. Monitor latency before increasing corpus size.

Set `BV_MODEL=off` to disable the provider. A custom local JSON vocabulary uses `BV_MODEL_FILE` and the lowercase `BV_MODEL_SHA256` of the entire file. It must contain a license, revision, numeric dimension and word-to-vector `vectors` object. An invalid or missing provider produces `provider_unavailable`. Neither the SDK nor server silently switches to a network provider.

## Quality check

The [100 labeled queries](../scripts/search-eval.mjs) cover 20 synthetic scenes. Each has one relevant item. Supplied captions and OCR strings exercise retrieval only. No image recognition or transcription was measured.

| Mode | Recall@5 | MRR@10 | nDCG@10 | Correct citation at rank 1 |
| --- | ---: | ---: | ---: | ---: |
| Lexical | 79% | 0.7900 | 0.7900 | 79% |
| Semantic | 40% | 0.3808 | 0.3856 | 37% |
| Hybrid | 100% | 0.9808 | 0.9856 | 97% |

[Per-category results](../research/search-eval.json) include all zero scores. The small authored corpus is a regression check. Evaluate real user queries with consent before making accuracy claims.
