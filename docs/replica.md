# Replicate a private export

The optional [replica bridge](../tools/replica.mjs) copies authorized v1 export snapshots to a private Cloudflare R2 binding or an existing S3-compatible client. This is a disaster recovery path. The live application still consults its own catalog and access rules for every request. The snapshot contains recoverable originals and survives online revocation. A caller must separately authorize storage, retention and retrieval of this copy.

**Test status.** The binding and client interfaces passed [local contract tests](../tests/replica.test.mjs) with in-memory providers. The [S3-compatible drill](ec2.md) also used Docker RustFS. No live Cloudflare, AWS or MinIO request was made. Deploy only after running the opt-in check below in your own isolated account.

## Connect from a server

Use the Node release in `.nvmrc`. Inject a trusted, configured AWS SDK for JavaScript v3 client and its `GetObjectCommand`, `PutObjectCommand` and `ListObjectsV2Command` constructors. There is no bundled vendor SDK. Set the client's own attempt limit to one to keep the operation budget explicit. Restrict read, conditional create and list access to a private prefix. Credentials remain with the injecting application. Never send a privileged client to the browser.

```js
import { replica, s3Store, uploadDirectory, recoverDirectory } from 'brinevault/replica'

export async function recoveryDrill({
  client, commands, bucket, profile, scope, snapshot, source, destination, trustedDigest
}) {
  const store = s3Store({ client, commands, bucket, profile })
  const copy = replica({ store, scope, snapshot, attempts: 3, timeoutMs: 15000 })
  const sent = await uploadDirectory(copy, source, trustedDigest)
  const received = await recoverDirectory(copy, destination, trustedDigest)
  return { sent, received }
}
```

Use the `manifestSha256` from the trusted export receipt, independent of the stored bytes. `source` must be a private export directory. `destination` must be a new path beneath a private directory. The bridge reserves a directory with mode 0700, writes objects first and publishes `manifest.json` by rename only after all checks succeed. A handled error removes the directory created by that operation. A killed process can leave an incomplete directory without a manifest. Quarantine it and recover into a fresh path.

| Profile | Supply on the existing client | Verify before use |
| --- | --- | --- |
| `aws` | Regional endpoint for a general-purpose private bucket | Conditional create, scoped list and read access including missing-key behavior |
| `minio` | Private MinIO endpoint and the deployment's addressing mode | Server version honors `If-None-Match: *` under contention |
| `r2` | Account-specific R2 S3 endpoint and applicable region | S3 conditional writes, request checksum configuration and list pagination |

The profile identifies the intended target. All three share the S3 wire operations. The bridge neither chooses an endpoint nor switches providers. A missing key must return 404 or `NoSuchKey`. The adapter treats 403 as access denied, even if a policy hides whether a key exists.

## Connect from a Worker

Use a private R2 bucket binding and a Worker with `nodejs_compat` for incremental SHA-256. No filesystem APIs run on this path. Derive both opaque IDs server-side after authorizing the caller. Each must contain 32 lowercase hexadecimal characters. Keep the scope stable within one authorized tenant and allocate a new snapshot ID per export. Retain it separately with the trusted digest for retries and restore.

```js
import { replica, r2Store } from 'brinevault/replica'

export async function replicateExport(env, authorizedExport) {
  const { scope, snapshot, manifest, manifestSha256, readObject } = authorizedExport
  const copy = replica({ store: r2Store(env.PRIVATE_REPLICAS), scope, snapshot })
  return copy.upload({ manifest, manifestSha256, readObject })
}
```

`manifest` is the original UTF-8 byte array. `readObject(key, size)` returns a bounded `Uint8Array` for one encoded object. To restore, call `copy.recover({manifestSha256, sink})`. The sink owns three asynchronous methods. `stage(key, bytes)` writes private temporary data. `commit(manifestBytes)` publishes the staged snapshot as one unit. `abort()` removes or quarantines the staged bytes. A sink must never expose partially recovered bytes through its public interface.

Each upload performs a preflight manifest GET followed by at least one conditional PUT and verification GET per distinct object, including the manifest. Recovery reads the manifest and fetches one object per logical frame. Check the Worker's memory, duration and subrequest budget before choosing this path. Use a background server worker for large exports. The default 32 MiB manifest ceiling alone does not bound the total memory required by the JSON parser.

## Integrity, retries and lifecycle

- Keys stay under `bv/v1/<scope>/<snapshot>/`. Frames use `objects/<opaque-id>`. The commit marker is `manifest.json`. Listing with `for await (const key of copy.keys())` follows opaque pagination tokens. It rejects foreign keys, repeated cursors and oversized pages. A listing alone never establishes completeness.
- The bridge verifies the manifest digest, version, offsets, sizes, encoded and decoded frame hashes and whole-file SHA-256. Identity and gzip frames decode independently. Decoded frames are at most 1 MiB. The encoded limit is 1 MiB plus 64 KiB. Even the largest accepted manifest fits one PUT. There are no multipart uploads to resume or abort.
- Every PUT is conditional. A successful response, a timeout and a precondition conflict all lead to a GET and SHA-256 comparison. An existing different manifest yields `snapshot_conflict`. Changed payloads yield `integrity`. A missing object on restore yields `missing_object`. Mark the snapshot for operator repair. Never serve a partial restore or silently replace a mismatched key.
- Each operation gets up to three attempts by default, configurable from one to five. Each provider call has its own deadline, 15 seconds by default. Recoverable errors back off with jitter. A lost PUT can require both a timed-out write and a verification GET per attempt. The S3 client receives an abort signal. In-flight R2 binding calls can finish after the local timeout, so retries always retain the original conditional key. Persist final failures in the application's outbox for review.
- A failed or racing upload can leave objects without a committed manifest. Restrict cleanup to the application's own expired snapshot prefixes after active operations end. Retention and authorized deletion belong to the operator. The bridge exposes no bucket-wide delete capability.

See the [R2 binding API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/), [R2 S3 compatibility table](https://developers.cloudflare.com/r2/api/s3/api/), [S3 conditional PUT](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html) and [S3 list pagination](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html).

## Verify the deployment

Run `node --test tests/replica.test.mjs` offline first. For an explicitly authorized live drill, use an empty private test prefix, a fresh pair of IDs and only the [synthetic golden export](../crates/native/tests/golden/). Use the independent expected digest in the [native reader guide](native.md). Inject the actual binding or client into the functions above.

1. Upload the snapshot twice with the same IDs. With `pageSize: 1`, enumerate three keys across pages. Verify the provider rejects a conditional overwrite using a disposable test key outside the snapshot.
2. Restore to a new private destination. Run the native reader with the original trusted digest and confirm `helloworld`. A wrong digest must leave no committed destination.
3. Remove one test frame in the isolated bucket and repeat recovery. Expect `missing_object`. Retry upload with the original export to restore the missing key. Confirm recovery again.
4. Record the service version, endpoint type, observed result and operation counts without credentials or object names. Remove only the disposable prefix and test key under the approved retention policy.

## Read without a whole export directory

Use [the EC2 guide](ec2.md) for `replicateAsset` and `copy.open`. The same methods work with the R2 binding or a configured S3-compatible client. A trusted manifest receipt and a fresh per-read authorization callback are mandatory. On Workers the replica module needs Node compatibility for incremental SHA-256. The separate gateway has no Node dependency.
