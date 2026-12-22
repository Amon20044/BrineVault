# EC2 and S3

Keep the live catalog and hot objects on an encrypted persistent EBS filesystem. Use a dedicated private S3 bucket for immutable snapshots. A remote reader can seek, play media or read a Parquet footer from S3 without downloading a complete export to the instance. A full catalog backup is still required to recover membership, policy and history.

## Instance setup

1. Use an [EC2 instance role](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html), require IMDSv2 and give only the trusted worker access to credentials. Avoid long-lived access keys. Set the correct regional S3 endpoint through the SDK's standard configuration. A [gateway endpoint](https://docs.aws.amazon.com/vpc/latest/privatelink/vpc-endpoints-s3.html) can keep S3 traffic inside the VPC.
2. Block public access, require TLS and encryption, set lifecycle and recovery windows, and review versioning and KMS permissions with the bucket owner. The [example IAM policy](../deploy/aws-policy.json) is for a dedicated bucket. Replace both occurrences of `REPLACE-WITH-PRIVATE-BUCKET` before review. ListBucket allows a missing object to be distinguished from access denial. It reveals key names, so do not use this template on a mixed-use bucket. Use a read-only role for read services. The writer has no delete permission.
3. Run the [Node/Rust service](operations.md) on a private listener. If using Compose, put Docker's named volume on persistent storage or bind a dedicated uid 10001-owned EBS directory at `/data`. Secure backups separately. Keep any FFmpeg job runner in a separate security boundary with no AWS credentials inside the media container.
4. Use one injected, reviewed AWS SDK for JavaScript v3 client per process. The helper accepts the host's `@aws-sdk/client-s3` module. It supplies no alternative credential source. On EC2, remove unintended environment or shared-file credentials that could take precedence over the instance role. Close the client at process shutdown.

## Publish and read a snapshot

```js
import * as sdk from '@aws-sdk/client-s3'
import { randomBytes } from 'node:crypto'
import { awsStorage } from 'brinevault/aws'
import { replicateAsset } from 'brinevault/replica'
import { ffmpegAudio } from 'brinevault/ffmpeg'

const storage = awsStorage({sdk, bucket: process.env.BV_BUCKET, region: process.env.AWS_REGION})

export async function archive(vault, ctx, id, scope, authorize, saveReceipt) {
  const snapshot = randomBytes(16).toString('hex')
  const copy = storage.snapshot({scope, snapshot})
  const receipt = await replicateAsset(copy, vault, ctx, id, {authorize})
  await saveReceipt({scope, snapshot, id, ...receipt})
}

export async function audioForRun(record, currentAsset, allowAudio, consume, signal) {
  const copy = storage.snapshot(record)
  const source = await copy.open({
    manifestSha256: record.manifestSha256,
    authorize: currentAsset, signal
  })
  for await (const packet of ffmpegAudio(source, {
    rate: 16000, channels: 1, at: 0, duration: 60, authorize: allowAudio, signal
  })) await consume(packet)
}
```

Allocate one opaque 32-character lowercase hex `scope` per authorization domain. Persist the intended snapshot ID in an outbox before the first attempt and reuse it for uncertain retries. The snippet illustrates the core calls. The host controls the durable outbox and trusted receipt store. Do not accept scope, snapshot or digest from an untrusted URL. The archive callback returns a boolean. The reader callback returns an authorized, current Asset or null. Match the stored reference, organization and version before returning the asset. Permission to replicate, analyze, transcribe and send model context are distinct.

A complete `source.stream()` verifies the original SHA-256 at EOF. `await source.range(start, endInclusive)` and `await source.readAt(offset, length)` validate only the frames they touch. A 12-byte read across a boundary requires two object reads. `readAt` is capped at 16 MiB. Each part is at most 1 MiB decoded. Writes use [conditional object creation](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html) plus read-back verification. No multipart upload is needed for these bounded objects. Retries are limited. Object keys live under `bv/v1/{scope}/{snapshot}/`. Two snapshots can contain duplicate payloads. Account for those copies and all S3 requests.

## Exercise locally

Build the [RustFS lab](rustfs.md) and [official FFmpeg image](media.md) first. Run `BV_ENGINE=rust node scripts/bench-rustfs.mjs --replica`. [Recorded results](../research/s3-drill.json) cover conditional replay, multi-frame ranges, exact restore, authorization changes, Parquet and FLAC decoded from S3-compatible storage. The lab uses real signed curl requests and local command constructors. It does not load the AWS SDK or contact AWS. Validate IAM, region, SSE-KMS, missing-key behavior and failure recovery in an authorized staging account before production.
