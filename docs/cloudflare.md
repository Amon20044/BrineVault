# Put BrineVault behind a CORAL Worker

Use the Worker as a same-origin gateway to a persistent BrineVault service. CORAL remains responsible for session, workspace membership and purpose checks. The vault keeps its own authorization checks and private catalog. An optional decoder container processes one authorized frame at a time. Its disk never holds the catalog.

## Mount the gateway

The [factory](../cloudflare/index.mjs) uses Workers and Web APIs only. It has no Node imports. The [declarations](../cloudflare/index.d.mts) describe the host callbacks and record shapes. The Worker module can be imported from the package subpath `brinevault/cloudflare`. For an existing CORAL entry point, dispatch only requests under `/brinevault/v1/` to this handler.

```js
import { createBrineVaultWorker } from 'brinevault/cloudflare'

export function coralGateway(env) {
  return createBrineVaultWorker({
    origin: env.CORAL_ORIGIN,
    upstream: env.BV_UPSTREAM,
    allowedHosts: [env.BV_ALLOWED_HOST],
    authorize(request, bindings, target) {
      return bindings.CORAL_AUTH.authorize({
        session: request.headers.get('authorization'),
        cookie: request.headers.get('cookie'),
        target
      })
    },
    credentialFor(scope, bindings) {
      return bindings.CORAL_AUTH.credentialFor(scope)
    }
  })
}
```

Call `coralGateway(env).fetch(request, env)` inside the host's fetch handler. Pass origins as canonical HTTPS origins without trailing slashes. Pin the vault host, including a nondefault port if applicable, in trusted configuration independent of request data. The gateway refuses redirects and duplicate or unrecognized query keys. Writes require an Origin header equal to CORAL's configured origin. A cross-origin request is denied even with a valid session.

### Implement the private auth service

The example expects a **host-provided** service binding. CORAL can supply the same functions in-process. The host must implement all identity and policy decisions against its current database.

- `authorize` receives session evidence and a target containing method, path, optional search kind, asset and version pins. Validate the real session and its expiry, check active membership, permitted operation and resource access. Return `{ workspace, principal }` or null. Resolve both identifiers on the server. For the proxy, the vault also checks the scoped principal before releasing any results. Never accept caller-supplied workspace or principal headers as proof.
- `credentialFor` looks up a separate server-held vault credential for that exact tuple. Return `{ workspace, principal, token }` or null. Provision a different credential for each authorized tenant and principal in the vault's own credential map. A mismatch fails closed. A shared administrator token would defeat isolation. Keep these credentials in private bindings or a secret manager, outside browser code and repository files.
- `resolveFrame` is required only for private R2 decoding. It must authorize reads of the **current** reference, resolve the indicated frame from its authenticated manifest, and return the [Frame fields](../cloudflare/index.d.mts) or null. A private backup alone grants no read permission. Never construct the mapping from user-supplied object paths, digests or lengths.

The gateway forwards only data endpoints from [HTTP v1](api.md). It strips browser authorization, cookies, Origin, forwarding hints and scope headers before building the upstream request. It sets the scoped bearer itself. Search strings are not sent to the container. Enforce workload limits and avoid logging URLs, headers, session evidence, filenames or search text in the host Worker.

Uploads and responses stream with backpressure. The host callback runs before dispatch, before releasing the response, and as chunks cross the boundary. Keep it read-only, cheap and independent of the request body. Repeated service calls count toward Worker limits. Test larger files under actual account constraints and prefer independent part reads or bounded media ranges. On revocation the gateway stops the stream. An already committed upload may still exist after a lost acknowledgement. Reconcile it with the original idempotency key.

For browser uploads, pass the original File and let the browser supply Origin. If using the [SDK](sdk.md) at `location.origin + '/brinevault'`, supply a CORAL session bearer that the host explicitly recognizes. The SDK omits cookies. A cookie-only CORAL application can use its own same-origin fetch handler instead. Keep the actual vault bearer exclusively on the server.

## Decode one frame from private R2

The [complete example](../cloudflare/worker.mjs) adds a private service binding, R2 and a container-backed Durable Object. The extra GET route is `/brinevault/v1/assets/{assetId}/decoded/{index}?version=N&revision=N`. Both pins are mandatory. It returns one original octet stream, with no claim of whole-file integrity. A full restore still needs a verified manifest and the final digest.

1. The trusted resolver returns the authorized workspace, principal, asset ID, frame index, version and revision. It also supplies three opaque 32-character lowercase hex identifiers, `scope`, `snapshot` and `key`, plus codec, stored and original sizes and both SHA-256 digests.
2. The Worker reads only `bv/v1/<scope>/<snapshot>/objects/<key>` through `PRIVATE_FRAMES`, matching the [replica layout](replica.md). It validates exact stored length and checksum, then rechecks the current mapping and session.
3. The private Durable Object selects a container by opaque scope. It starts the container with `BV_MODE=decoder`, internet disabled and no vault, R2 or application credentials. It polls port 8080 at `/healthz` with bounded attempts and sets a 60-second inactivity timeout.
4. The only permitted internal operation is POST `/decode`. It sends one identity or gzip frame with `X-BV-Codec`, `X-BV-Length`, `X-BV-Sha256` and `X-BV-Checksum`. Original length is capped at 1 MiB and stored length at 1 MiB plus 64 KiB. The container uses the [native engine](../src/decoder.mjs). The binding and Worker independently verify the decoded result. The Worker rechecks access and mapping before returning bytes.

Keep the decoder and bucket private. Do not expose the container port as a public route. The application is stateless inside the container. Any direct R2 access is separate from the ordinary gateway and is disabled unless the bindings and resolver exist.

## Configuration and local evidence

The [Wrangler example](../cloudflare/wrangler.example.jsonc) uses the [root Dockerfile](../Dockerfile) with its build context set to the repository root. The example intentionally has reserved example domains, placeholder resource names and no public route. Map the CORAL private auth service, real origins, private bucket and decoder namespace in a controlled environment. Merge the class export and binding into the existing Worker if that Worker owns the CORAL route. Do not enable access logs containing private material.

Run `node --test tests/cloudflare.test.mjs` from the repository root. The tests exercise a real in-process vault API and SQLite with two accounts, including upload, partial and unsatisfiable ranges. Local stand-ins check R2 scope, corrupt inputs and outputs, isolated VM options, session revocation, redirect denial and request header filtering. This does not exercise workerd, live R2, Container cold starts or real cloud routing. Wrangler configuration and cloud resource limits still require deployment-specific checks. No cloud deployment is included in the test command.

For the platform contracts see [Workers streams](https://developers.cloudflare.com/workers/runtime-apis/streams/), [R2 get](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/), [the Durable Object container API](https://developers.cloudflare.com/containers/api/durable-object-container/) and [container configuration](https://developers.cloudflare.com/containers/configuration/wrangler/).
