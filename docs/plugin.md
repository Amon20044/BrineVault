# Connect BrineVault to an existing app

Use `brinevault/plugin` when a card, message or record in your app needs a file. Your app checks permissions and owns the database connection. The plugin saves three fields against the record. BrineVault stores and verifies the original. An agent can later ask for an approved excerpt.

The plugin accepts existing clients. There is no database driver to install, no new connection pool, no schema change on import and no automatic indexing. An application that already stores its own file pointers can use the smaller [CORAL adapter](coral.md) directly.

## Run the whole path locally

Use a fresh project and Node 26.15.1. This example creates a local service, a real in-memory SQLite application table and a disposable Cloud-MCPFS drive. No external model or cloud account is involved.

```sh
npm install --save-exact brinevault@0.1.0 cloud-mcpfs@0.1
node node_modules/brinevault/examples/coral/agent.mjs
```

Look for `PASS`. The [example](../examples/coral/agent.mjs) reads a saved pointer, checks the original, rejects a changed pointer and withdraws search permission. It then proves that the saved pointer cannot fetch another excerpt. The original still verifies.

## Connect a Cloudflare Worker to D1

Bind your application database as `DB`. Run this once during setup with a migration identity.

```js
import { referenceSchema } from 'brinevault/plugin'

export async function migrate(env) {
  await env.DB.prepare(referenceSchema).run()
}
```

For the request path, pass an authenticated session from your application. Its vault token must belong to this workspace **and** principal. Keep the service behind HTTPS. Create the client per request and keep it alive until any response stream finishes or is cancelled.

```js
import { BrineVault } from 'brinevault/sdk'
import { d1References, storagePlugin } from 'brinevault/plugin'

export function filesFor(env, session, canAccess) {
  const client = new BrineVault({
    baseUrl: env.VAULT_ORIGIN,
    token: session.vaultToken
  })
  const files = storagePlugin({
    client,
    references: d1References(env.DB),
    workspace: session.orgId,
    principal: session.memberId,
    authorize: request => canAccess(session, request)
  })
  return { files, close: () => client.logout() }
}
```

In an upload handler, derive `cardId` from a validated route and use one stable operation ID per upload. Never take a service credential, authorization decision or workspace from the upload body.

```js
const { files, close } = filesFor(env, session, canAccess)
try {
  const ref = await files.save(cardId, request.body, {
    name: 'brief.txt', requestId: operationId, signal: request.signal
  })
  return Response.json(ref, { status: 201 })
} finally {
  close()
}
```

For a download, `await files.stream(cardId, signal)` returns a Web readable stream. Pipe it to a private temporary destination and publish only on success. For HTTP responses handle disconnects, finish the stream before logout and use `Cache-Control: private, no-store`. A streamed response can already have delivered some bytes when the final digest fails. The [SDK guide](sdk.md) covers range reads, cancellation and the browser worker.

## Use PostgreSQL, MongoDB or local SQLite

Only the `references` option changes. Run the setup statements once per deployment. Reuse the existing pool, collection or connection for later requests. These stores hold a mapping for each combination of workspace, principal and record ID. The vault's own catalog stays on its persistent host.

### PostgreSQL with a node-postgres pool

```js
import { postgresReferences, referenceSchema } from 'brinevault/plugin'

await pool.query(referenceSchema)
const references = postgresReferences(pool)
```

The adapter uses parameterized statements, `ON CONFLICT DO NOTHING` and conditional updates. Grant the runtime account select, insert, update and delete access to `brinevault_refs`. Run DDL using a separate migration role.

### MongoDB with an existing MongoClient

```js
import { mongoReferences } from 'brinevault/plugin'

const collection = mongoClient.db('coral').collection('brinevault_refs')
await collection.createIndex({ workspace: 1, principal: 1, slot: 1 }, { unique: true })
const references = mongoReferences(collection)
```

Resolve duplicate rows before building the unique index. Use acknowledged writes. A conflicting create or update fails unless the stored pointer already equals the requested result.

### Node.js with SQLite

```js
import { DatabaseSync } from 'node:sqlite'
import { referenceSchema, sqliteReferences } from 'brinevault/plugin'

const db = new DatabaseSync('./app.sqlite')
db.exec(referenceSchema)
const references = sqliteReferences(db)
```

Close `db` at shutdown. This adapter uses synchronous SQLite statements. Keep it on a dedicated worker if other requests share a latency-sensitive event loop. For a custom database implement [ReferenceStore](../tools/plugin.d.mts) using the same atomic compare-and-set behavior. See the [contract tests](../tests/plugin.test.mjs).

## Use Cloudflare R2 or Amazon S3

The live vault needs a persistent filesystem. Use a second private bucket for recoverable snapshots. In a Worker with `nodejs_compat`, pass the existing R2 binding to a separate authorized background operation.

```js
import { r2Store, replica } from 'brinevault/replica'

export function backUp(env, receipt) {
  const { scope, snapshot, manifest, manifestSha256, readObject } = receipt
  const store = r2Store(env.PRIVATE_REPLICAS)
  return replica({ store, scope, snapshot }).upload({ manifest, manifestSha256, readObject })
}
```

Supply opaque 32-character lowercase hex IDs and an independently trusted export digest. Keep a separate catalog backup. A snapshot survives online revocation. Configure lifecycle and retrieval permissions separately. For an existing AWS SDK v3 client use `s3Store({ client, commands, bucket, profile: 'aws' })`. See [S3 and R2 examples](replica.md) and [EC2 instance roles](ec2.md).

## Authorization and consistency

The host callback receives `{ workspace, principal, slot, action, id? }`. Check current membership and record access before returning exactly `true`. Unknown actions must fail. A slot is an application record ID. Each slot, workspace, principal and request ID accepts 1–128 ASCII letters, digits, underscores or hyphens. For other identifiers use a stable, opaque application ID.

| Call | Decision and effect |
| --- | --- |
| `files.save(slot, bytes, options)` | Checks `save` before upload and before linking the resulting ID. Creates a new mapping. Search starts off. |
| `files.resolve(slot)` | Checks `read` before lookup and again with the ID. Verifies current workspace, version and policy revision. |
| `files.stream(slot, signal)` | Opens a pinned SDK stream with the current digest. The vault checks scope as it serves frames. |
| `files.attach(slot, next, previous)` | Checks `attach` and, for replacement, `unlink`. Omit `previous` to create only. A stale writer cannot replace a different current pointer. |
| `files.unlink(slot, previous)` | Removes the matching application mapping. Returns false if it changed. It leaves the vault asset intact. |
| `files.remember(slot, drive.vfs, options)` | Requires read and model-context permission. Writes a revision-bound pointer to the run directory. |
| `files.context(slot, savedPointer)` | Compares the agent's pointer to this slot and returns at most 16 KiB of approved text as untrusted evidence. Always pass the saved pointer when resuming a run. |

A vault upload and a database commit are independent. Record an outbox entry before sending data. Retry an interrupted save with the same principal, request ID, options and bytes. Reconcile unmatched uploads before collection. Never delete an asset solely because a mapping write failed.

On `reference_conflict` fetch the current mapping and resolve the conflict explicitly. On `stale_reference` recheck permissions and use `attach` with the old mapping and the authorized new pin. On `access_denied` or `reference_missing` return the application's usual private-resource response. Avoid revealing which other records exist. Cancelling an in-flight operation or removing already copied excerpts remains the host's responsibility.

## Check a real database before switching traffic

Create the table or unique index in an isolated test database. Copy [check-references.mjs](../scripts/check-references.mjs) from this repository next to your integration test. The helper accepts the same `references` instance you pass to the plugin. It uses Web Crypto and no driver imports.

```js
import { checkReferences } from './check-references.mjs'

const report = await checkReferences(references)
console.log(report)
```

Expect `isolated`, `idempotent` and `cleaned` to be true and `winners` to be 1. The check creates one synthetic mapping. It tries two competing updates against the same original, rejects a stale delete and removes its test row conditionally. Use a consistent read connection for this check. On an interruption, inspect the isolated test namespace before retrying.

## What was tested?

SQLite ran against a real database and the HTTP service. The PostgreSQL and D1 tests execute the SQL against SQLite through driver-shaped clients. The MongoDB contract uses an in-memory collection. These tests cover isolation, retries, stale writes and conditional removal. Run the same contract against a disposable database with the actual production driver before migration. The S3-compatible drill used Docker RustFS. Live PostgreSQL, MongoDB, D1, R2 and AWS checks remain open.

[Application authorization](coral.md) · [Personal agents](agents.md) · [API and errors](api.md) · [Storage measurements](benchmarks.md)
