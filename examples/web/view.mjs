/** Presentation rules shared by the vault summary and the file sheet. */
export function bytes(value) {
  if (!Number.isSafeInteger(value) || value < 0) return 'Unavailable'
  const i = Math.max(0, Math.min(5, Math.floor(Math.log2(value || 1) / 10)))
  const amount = value / 1024 ** i
  return amount.toLocaleString(undefined, {maximumFractionDigits: amount < 10 ? 2 : 1}) +
    ' ' + ['B','KiB','MiB','GiB','TiB','PiB'][i]
}

export function totals(items) {
  const seen = new Set()
  let logical = 0, physical = 0, duplicates = 0, indexes = 0
  for (const file of items) {
    logical += file.size
    indexes += file.derivativeBytes
    if (seen.has(file.sha256)) duplicates += file.size
    else physical += file.stored
    seen.add(file.sha256)
  }
  return {logical,physical,duplicates,indexes}
}

export function consent({name, inside, ai, deployment}) {
  return {
    database: inside ? 'fulltext' : name ? 'metadata' : 'off',
    ai_search: ai ? (inside ? 'hybrid' : 'semantic') : 'off',
    processing: deployment === 'server' && (inside || ai) ? 'self_hosted' : 'local',
    model_context:false,
    external_egress:false
  }
}

export function stateLabel(state) {
  return {
    stored:'Stored', ready:'Ready', local_required:'Device required',
    unsupported:'Unsupported', provider_unavailable:'Model unavailable',
    revoked:'Revoked', failed:'Failed', extracting:'Extracting', stale:'Stale',
    indexing:'Indexing', queued:'Queued', dead_letter:'Failed'
  }[state] ?? String(state).replaceAll('_',' ')
}
