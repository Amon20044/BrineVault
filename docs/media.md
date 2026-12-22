# Play media or request a preview

A vault frame is a piece of the stored file. A video frame is a decoded picture. The first is always lossless. A thumbnail or a mono track is an expendable derivative. Never replace the original with it.

## Browser and background worker

The host supplies [Mediabunny 1.66.8](https://mediabunny.dev/guide/reading-media-files), the release used by CORAL in this integration. An existing app can pass its own import directly. For a separate app, pin `npm install --save-exact mediabunny@1.66.8` in that app. Nothing is fetched from a CDN.

```js
import { openMedia, mediaSource } from 'brinevault/media'

export async function renderClip(client, asset, signal, draw) {
  const source = mediaSource(client, asset, {signal})
  const media = await openMedia(source, await import('mediabunny'), {signal})
  try {
    const {video} = await media.inspect()
    if (!video?.decodable) return {previewRequired: true}
    for await (const sample of media.samples('video', {start: 0, end: 2})) {
      await draw(sample)
    }
    return {previewRequired: false}
  } finally {
    media.close()
  }
}
```

For CORAL use `const source = await storage.media(ref, {signal})` so the host's access check runs too. The input uses a [CustomSource](https://mediabunny.dev/api/CustomSource) with a 2 MiB default cache, 8 MiB maximum and no remote playlists. Mediabunny's exclusive end becomes an inclusive SDK range. The SDK pins the version, checks stored and decoded hashes and applies stream backpressure. The media adapter rechecks authorization before yielding each sample, which incurs a status request per sample. Measure latency on a representative network before using this path for high-frame-rate playback. A conventional player can also use authorized HTTP byte ranges.

Pass `'audio'` for audio samples. A sample is borrowed until the loop advances or exits. Close the media object on sign-out or cancellation. Run demuxing and application drawing inside a dedicated module worker for heavy workloads. The SDK dispatches storage decoding to a worker in a browser window and streams directly inside a worker. No whole-file Blob is required. The decoder depends on platform or application-provided codecs. `decoder_unavailable` is explicit. Corruption, cancellation and access denial never trigger server processing.

## Self-hosted fallback

The default image builds **official FFmpeg 9.1** from the [upstream release](https://ffmpeg.org/download.html). The [build recipe](../Dockerfile.ffmpeg) verifies SHA-256 `1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433` before extraction. It enables GPL and version 3, disables network and external library discovery, and allows only pipe and cache input. The smaller build covers selected H.264, HEVC, VP8, VP9, MPEG, MJPEG, AAC, MP3, Opus, FLAC, Vorbis and PCM decoders. It does not include every format in a general FFmpeg installation.

```sh
./scripts/build-ffmpeg.sh
docker run --rm --network none --read-only --cap-drop ALL brinevault-ffmpeg:9.1 -protocols
```

Only a trusted operator-side job runner with Docker access should call the next function. Keep the socket out of the public API, app container and Worker. Treat access to a Docker daemon as privileged. Require an explicit preview action approved by the host and `processing: 'self_hosted'` on the asset. Use a short bounded queue and rate limit per tenant.

```js
import { ffmpegPreview } from 'brinevault/ffmpeg'

export async function preview(storage, ref, permit, signal) {
  const source = await storage.media(ref, {signal})
  return ffmpegPreview(source, {
    at: 0.25, kind: 'video', signal,
    authorize: () => permit('preview', ref)
  })
}
```

The API returns one 320 × 180 RGB24 frame or, for `kind: 'audio'`, up to one second of signed 16-bit little-endian mono at 16 kHz. Time is in seconds. The server consumes a verified stream through stdin. FFmpeg can cache seeks in a disposable 132 MiB tmpfs. Input is limited to 128 MiB, runtime to 30 seconds, memory to 384 MiB and CPU to two cores. The container is non-root and read-only, with no mounts to host data, network or user-supplied flags. Access is checked again before releasing output. This is a preview API. Full transcoding and a universal browser playback codec are outside its contract.

## Verification

Set `BV_MEDIABUNNY_PATH` to an existing, reviewed Mediabunny 1.66.8 package directory if it is outside `node_modules`. Run `node scripts/media-smoke.mjs` to ingest synthetic MP4 and WebM, discover both tracks, decode video and audio in Docker, revoke access and byte-compare the originals. For the browser run `node scripts/ui-media.mjs` and then `ego-browser nodejs < tests/ui/media.mjs`. The fixture service binds to loopback and exposes only synthetic files, the local module and temporary demo routes. Stop it after testing.

[FFmpeg licensing](https://ffmpeg.org/legal.html) depends on the configured components. This build selects GPLv3-or-later. The separately approved community image in [the synthetic fixture generator](../scripts/media-fixtures.sh) supplies encoders only for regenerating test data. The preview service uses the official-source build.

## Longer audio and metering

Use `ffmpegAudio(source, {authorize, at, duration, rate, channels, signal})` from `brinevault/ffmpeg` for a backpressured stream of whole interleaved PCM frames. Each packet includes signed 16-bit little-endian bytes, a frame offset relative to the requested window, frame count, sample rate, channel count, absolute peak and RMS normalized to full scale. Choose 8, 16, 24, 44.1 or 48 kHz and one or two channels. The default is 30 seconds, 16 kHz, mono. The maximum is ten minutes per window and 128 MiB per input. Longer jobs have a 120-second wall-clock limit. Duration is an upper bound, and a source can end earlier.

Choose mono 16 kHz for a speech consumer or stereo 48 kHz for editing. The decoder converts samples, so preserve the source separately. Authorization is checked during delivery. Closing the iterator or aborting cancels the job. A later failure cannot retract packets already consumed. Stage outputs and publish only after successful EOF. Host applications remain responsible for separate transcription consent and all model access. See the [EC2 audio example](ec2.md) for streaming directly from an S3 snapshot.
