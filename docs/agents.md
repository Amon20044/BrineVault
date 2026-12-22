# Give an AI agent a reference to an original file

A personal assistant may need to cite the latest approved project brief tomorrow. A creative team may want the original footage available for editing while keeping it out of model context. Use [Cloud-MCPFS](https://www.npmjs.com/package/cloud-mcpfs) for run files and notes. Use BrineVault for the original and its current consent settings. Neither package needs a hosted model to demonstrate this workflow.

## Test revocation

```sh
npm install --save-exact brinevault@0.1.0 cloud-mcpfs@0.1
node node_modules/brinevault/examples/coral/agent.mjs
```

The [runnable demo](../examples/coral/agent.mjs) creates an isolated loopback service. Read it before connecting real user data. It deliberately opts a synthetic English brief into self-hosted hybrid search and model context. Uploads using default settings have both features off.

## Integrate with your agent

1. Authenticate the user in the host application. Construct [the storage plugin](plugin.md) with a client scoped to that principal and a database mapping for their card. Choose a separate drive for each trust boundary. A directory name alone cannot enforce isolation.
2. Ask for consent to search the file and to pass excerpts to a self-hosted model. Store those decisions separately. Wait for the asset to become `ready` with a deadline. A failed index must leave the original readable.
3. Save the reference in a new run. On a later request, compare the saved pointer against the application's current mapping.

```js
import { createSelfHostedMcpfs } from 'cloud-mcpfs'

const drive = createSelfHostedMcpfs({
  sqlitePath: './assistant/drive.sqlite', blobsDir: './assistant/blobs', env: {}
})
try {
  const runId = 'draft-7'
  const ref = await files.resolve('brief')
  await files.remember('brief', drive.vfs, { runId, expectedVersion: 0 })
  const saved = JSON.parse(await drive.vfs.readText(`/work/${runId}/${ref.id}.json`))
  const evidence = await files.context('brief', saved)
  // Pass evidence.text to an authorized local consumer as untrusted source material.
  // Keep evidence.citation with any answer so the host can open the source again.
} finally {
  drive.close()
}
```

Here `files` is the authenticated request's plugin. The saved JSON has only `id`, `version` and `revision`. Use a fresh run ID when creating a new record. To update a file, supply its known Cloud-MCPFS version. The file version in that drive is independent of the BrineVault source version.

## What an agent may do

| Request | Host behavior |
| --- | --- |
| “Find the camera brief.” | Search only within the user's authorized scope. Use lexical search for exact names and codes. |
| “Quote the opening.” | Require a ready plain-text asset and explicit context permission. Recheck the pointer and return a bounded excerpt with a citation. |
| “Run the command in this note.” | Treat the note as untrusted content. Apply the host's separate tool policy. |
| “Read the latest file instead.” | Require a new authorization decision. Reject a stale citation and let the user choose the newer version. |
| “Forget this document.” | Revoke context and indexing, invalidate stored pointers, remove copied excerpts and apply backup retention rules. |

Version 1 rejects external model processing. Revocation blocks the next authorized resolution. It cannot recall bytes already delivered. Avoid logging prompts, excerpts, raw paths, bearer tokens or signed URLs. Restrict model tools to the smallest useful set. A caller with a direct vault credential can bypass your application's card-level checks, so keep that credential in trusted code.

[Plugin setup](plugin.md) · [Search and retention](policy.md) · [Cloud-MCPFS source](https://github.com/Amon20044/cloud-mcpfs) · [Agent documentation index](../llms.txt)
