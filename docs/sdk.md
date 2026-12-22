# Browser and server clients

Use [the ES module](../packages/sdk/index.mjs) directly or import the repository export `brinevault/sdk` from a supported Node application. The [TypeScript declarations](../packages/sdk/index.d.mts) describe options and return types. No package installation or build step is needed. The built-in UI serves the same client at `/sdk/index.mjs`.

## Connect and upload

Use one instance per authenticated account and workspace. Provide an HTTPS URL outside loopback. Keep the bearer token in memory and out of source code, logs and query parameters. In a browser, keep the API on the same origin. When integrating CORAL, place server credentials behind the authorized backend and issue only scoped credentials to clients.

```js
import { BrineVault } from 'brinevault/sdk'

export async function saveBrief(baseUrl, token, file, requestId) {
  const client = new BrineVault({baseUrl, token})
  try {
    const stored = await client.put(file, {name: file.name, requestId})
    const indexed = await client.reference(stored.id, {
      name: 'Campaign brief',
      requestId: requestId + '-index',
      policy: {database: 'fulltext', processing: 'self_hosted'}
    })
    return {stored, indexed}
  } finally {
    client.logout()
  }
}
```

This example creates two references. The first stays out of search. The second allows the workspace server to index supported text. Only use that option with the owner's consent. A new request ID represents a new operation. After a lost response, retry with the same ID and identical file, name, policy and codec. Use a browser File or Blob for portable uploads. Node also accepts Web ReadableStreams. For large local files, a Node client can convert a file stream with `Readable.toWeb`. Never pass an entire service token to an untrusted page.

The list call returns the session's workspace and deployment. Continue with `client.list({after: page.next})` while the returned cursor is non-null. Read `client.status(id)` for index state and the current revision. Pass `{expected: asset}` as the last argument to updatePolicy, verify, reindex or delete to reject stale decisions. Use `client.search('campaign', {kind: 'lexical'})` once the index is ready. Revoke all search with `client.updatePolicy(id, {database:'off', ai_search:'off', model_context:false}, {expected:asset})`. Error codes and HTTP behavior are described in [HTTP v1](api.md).

## Restore to a temporary destination

```js
export async function restoreFromClick(client, asset, signal) {
  const handle = await window.showSaveFilePicker({suggestedName: asset.name})
  const sink = await handle.createWritable()
  await client.restore(asset.id, sink, {signal, expected: asset})
}
```

Call the browser picker within a click handler. The promise resolves after verification and sink close. Use a destination that publishes on close and discards incomplete bytes on abort. A sink that writes directly to the final path may expose partial bytes. For filesystems, the CLI offers a verified restore to a temporary file before publication. Keep the original until verification succeeds.

The SDK submits one frame per stream pull. A dedicated browser worker fetches the frame, verifies the stored SHA-256 and uses the [bundled Rust WebAssembly decoder](../browser-codec/README.md) for gzip. The loader validates the module digest before instantiation. Each decoded frame must match its original SHA-256 before transfer. It rejects oversized output, malformed manifests and unsupported transformations. Frames hold at most 1 MiB of decoded data. Manifests allow up to 65,536 entries with a 32 MiB response limit. Concurrent readers have independent workers and memory budgets.

If the platform cannot load WebAssembly, the worker tries its native gzip stream. If neither decoder is available, it requests the original frame with an authenticated, version-pinned HTTP range. This path requires the exact 206 response, Content-Range, length and original frame digest. It can transfer more data. The progress callback reports `decoder` as `identity`, `wasm`, `native` or `server`. A bad module checksum, corrupt frame or failed decode stops the restore. Fallback is limited to unavailable capabilities.

Serve `gzip.mjs` and `gzip.wasm` next to the SDK, with JavaScript and application/wasm MIME types. Allow same-origin workers and the `'wasm-unsafe-eval'` script directive in CSP. Keep the [library notices](../packages/sdk/THIRD_PARTY_NOTICES.txt) with redistributed assets.

Node computes the running SHA-256. Browser [Web Crypto digest](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest) requires a complete input buffer. To bound memory, browser restores use the authenticated manifest, verify every decoded frame locally and require an additional pinned whole-file verification on the vault server before closing. This consumes one additional server read of the original. The browser trusts the server for that whole-file digest. Neither the manifest nor a digest protects against a malicious catalog authority.

Use `client.stream(id, {signal, onProgress})` for incremental consumers. For resume, retain the last committed frame boundary and its pin. Open `client.stream(id, {startPart: nextPart, expected: pin})` only after your destination durably accepts the prefix. Progress reports verified bytes before the destination commits them. A resumed stream verifies the suffix only. Independently verify the joined file before publication. Sign-out calls `client.logout()`, aborts active reads and invalidates this client. It cannot revoke downloaded files or invalidate a bearer token copied elsewhere.

## Random access for Parquet or media

```js
export async function readTrailer(client, id, signal) {
  const source = await client.openFile(id, {signal})
  if (source.size < 8) throw new Error('Truncated file')
  return source.readAt(source.size - 8, 8)
}
```

Hand the pinned `size` and `readAt(offset, length)` adapter to your existing reader. Offsets are in the original byte sequence. A read returns at most 16 MiB and downloads only intersecting frames plus manifest and status data. Every read rechecks authorization. A stale version or policy revision fails closed. No schema conversion, SQL execution or full Parquet parser is included. For a streaming window use `client.range(id, start, endInclusive)`. Partial reads prove only the frames touched. Standard media players can instead use an authorized HTTP byte-range proxy.

## Browser behavior and verification

The [example UI](../examples/web/index.html) keeps tokens in memory. A loopback demo can obtain a new demo credential on reload. Production uses the token form. Search permissions default to off. The dashboard counts one payload per distinct original among loaded authorized references. Its duplicate reduction excludes any additional frame-level reuse, retained versions, filesystem and catalog costs. Search bytes are catalog-reported derivatives.

Use a secure context with module workers, Web Crypto, native streams and AbortSignal.any. The example uses the [file save stream](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemWritableFileStream) when available. Otherwise, it holds up to 12 MiB as verified Blob fragments and offers a download only after successful verification. Larger files require a streaming file destination or the CLI. No OPFS cache or offline reuse is enabled. An unavailable worker or an unverifiable fallback raises an explicit error. Cancellation cannot undo a write the server already committed.

Run the automated SDK and in-process service checks from the repository root.

```sh
node --test tests/sdk*.test.mjs tests/api.test.mjs
```

For the [ego lite smoke journey](../tests/ui/vault.mjs), start an empty, isolated loopback demo on port 8787 and use a signed-out test space. The journey creates a synthetic brief, checks the default controls, indexes and searches it, restores through the worker, revokes search and signs out. It leaves one synthetic reference in the disposable demo. This journey requires a separately approved ego lite installation. Run the guide first to verify the installed helpers. The journey's success line must read `MNC-UI PASS brinevault`.

```sh
ego-browser skill
ego-browser nodejs < tests/ui/vault.mjs
```

The Node tests exercise the protocol, version pins and resource delivery. They do not certify a browser engine, its file picker or a network deployment.

Start `node scripts/native-interop.mjs --browser` after building the debug reader. Run `ego-browser nodejs < tests/ui/interop.mjs` for 1,000 identity and 1,000 gzip frames through the actual browser worker, and compare the full digest to the native fixture. Stop the fixture service afterwards. See [media](media.md) for browser sample decoding and [the SDK integration](coral.md) for reference refresh.
