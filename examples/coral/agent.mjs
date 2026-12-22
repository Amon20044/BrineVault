// Run with Node 26 after installing brinevault and cloud-mcpfs side by side.
// Everything here is synthetic. No external model, object store or credentials are needed.
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createSelfHostedMcpfs } from 'cloud-mcpfs'
import { BrineVault } from 'brinevault/sdk'
import { serve } from 'brinevault/server'
import { DatabaseSync } from 'node:sqlite'
import { storagePlugin, sqliteReferences, referenceSchema } from 'brinevault/plugin'

const dir = await mkdtemp(join(tmpdir(), 'brinevault-agent-'))
const token = randomBytes(32).toString('hex')
const workspace = 'studio'
const principal = 'producer'
const appDb = new DatabaseSync(':memory:')
appDb.exec(referenceSchema)
let service, client, drive
try {
  service = await serve({dir, port: 0, credentials: [{token, workspace, principal}]})
  client = new BrineVault({baseUrl: 'http://127.0.0.1:' + service.server.address().port, token})
  drive = createSelfHostedMcpfs({sqlitePath: ':memory:', env: {}})
  const storage = storagePlugin({
    client, workspace, principal, references: sqliteReferences(appDb),
    // Replace these demo identities with your application's membership and purpose checks.
    authorize: async request => request.workspace === workspace && request.principal === principal && request.slot === 'board-1'
  })
  const text = 'The campaign opens with a shot of the fishing harbour.'
  const ref = await storage.save('board-1', Buffer.from(text), {
    requestId: 'upload-1',
    name: 'brief.txt',
    policy: {database: 'fulltext', ai_search: 'hybrid', processing: 'self_hosted', model_context: true}
  })
  const deadline = Date.now() + 10000
  while ((await client.status(ref.id)).state !== 'ready') {
    if (Date.now() >= deadline) throw Error('Index did not become ready within ten seconds')
    await pause(30)
  }
  const runId = 'storyboard'
  await storage.remember('board-1', drive.vfs, {runId, expectedVersion: 0})
  const saved = JSON.parse(await drive.vfs.readText('/work/' + runId + '/' + ref.id + '.json'))
  assert.deepEqual(saved, ref)
  const evidence = await storage.context('board-1', saved)
  assert.equal(evidence.kind, 'untrusted_evidence')
  assert.equal(evidence.text, text)
  assert.equal(evidence.external_egress, false)
  await assert.rejects(storage.context('board-1', {...saved,revision:saved.revision+1}), {code:'stale_reference'})
  const before = await client.search('harbour', {kind: 'hybrid'})
  assert.ok(before.items.some(hit => hit.id === ref.id))
  await client.updatePolicy(ref.id, {
    database: 'off', ai_search: 'off', model_context: false
  }, {expected: await client.status(ref.id)})
  await assert.rejects(storage.context('board-1', saved), {code: 'stale_reference'})
  assert.equal((await client.search('harbour', {kind: 'hybrid'})).items.length, 0)
  assert.equal((await client.verify(ref.id)).verified, true)
  console.log('PASS · Cloud-MCPFS stored only the pointer. Revocation blocked the next read. The original verified.')
} finally {
  client?.logout()
  drive?.close()
  appDb.close()
  await service?.close()
  await rm(dir, {recursive: true, force: true})
}
