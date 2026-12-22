# Integrate into CORAL

For a ready-made mapping table, use [the database plugin](plugin.md). If you already have one, start at the existing upload boundary. CORAL owns the authenticated session, D1 asset row, organization membership, board ACLs, provider intake and credit decisions. BrineVault manages the bytes and their search permissions. Collection must not start analysis or bill an AI job.

```js
import { BrineVault } from 'brinevault/sdk'
import { coralAdapter } from 'brinevault/coral'

export function storageFor(session, services) {
  const client = new BrineVault({
    baseUrl: services.vaultOrigin,
    token: services.scopedVaultToken
  })
  const storage = coralAdapter({
    client, orgId: session.orgId, principal: session.memberId,
    authorize: request => services.authorize(session, request)
  })
  return {storage, client, close: () => client.logout()}
}
```

Create this on the trusted side of the request. The credential must match **both** the authenticated member and organization. The host callback returns exactly `true` after checking the action and any specific asset. Do not put a service-wide credential into browser code. A [Worker deployment](cloudflare.md) can resolve a short-lived session to the authorized upstream scope.

1. Pass a stream or File to `await storage.collect(body, {name, requestId})`. Use an opaque operation ID per intentional upload. When an authorized source changes, pass fresh bytes to `storage.refresh(ref, body, {name, requestId})`. The prior pin is checked at commit. A refreshed version starts with search off unless explicitly enabled. Use the SDK for retrying a lost response with the original pin and key.
2. Save the returned `{id, version, revision}` against the existing `(org_id, asset_id)`, with a separate mapping for the member when required. Keep source identity and signed URL handling in the intake service. Never deduplicate on a URL. A PUT and D1 update span two systems. Use an outbox and reconcile interrupted mappings by the same request ID.
3. For a second board with the same principal, use `client.reference(id, {name, expected: asset})` if it needs independent consent. For another principal, create a separately authorized reference by ingesting permitted bytes under that principal. The physical representation is scoped to the workspace. Direct cross-principal reads are denied.
4. Feed `await storage.range(ref, start, endInclusive, signal)` to a playback response. Retain the player's 206 and 416 semantics. For JavaScript decode, use `await storage.media(ref)` with [the media adapter](media.md). For Parquet use `client.openFile(id)` and `parquetFooter` after checking access.
5. When policy changes, replace the saved pin with the response's current version and revision. Deny stale cards and refresh their metadata through the host. Log out and close decoders on account changes.

## Agent runs

[Cloud-MCPFS](https://github.com/Amon20044/cloud-mcpfs) gives an agent a scoped filesystem for its work. Use the run-specific working directory for pointers to evidence. Keep originals, bearer tokens and signed links out of long-lived agent memory.

```js
await storage.remember(ref, drive.vfs, {runId, expectedVersion: 0})
const evidence = await storage.context(ref)
```

Here `drive` is an open Cloud-MCPFS drive for this trust boundary. Follow the [runnable agent example](agents.md) to create it. Both calls need explicit model-context consent, self-hosted AI search, a ready text index, the current pin and a successful purpose check. The pointer goes to `/work/{runId}/{id}.json`. A context read returns at most 16 KiB of source bytes tagged as untrusted evidence. Recheck host authorization before forwarding evidence to any tool. External egress is disabled. Revocation stops future reads. The host must expire or delete copies already received.

## Rollout

Begin with synthetic data in a new namespace. Shadow a small authorized cohort, compare size, digest, seek behavior and per-board revocation with the existing R2 originals, and keep rollback reads on the old path. Existing multipart uploads, shared objects and analysis workflows remain untouched. The [executable example](../examples/coral/demo.mjs) uses a loopback service and an isolated workspace. The [contract tests](../tests/coral.test.mjs) exercise model context, memory and revocation. No migration of a live CORAL project is included.
