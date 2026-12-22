// Run only with an isolated test database. The caller owns the driver and schema.
// No Node-only imports, so the same checks can run in a Worker test harness.
export async function checkReferences(store) {
  const uuid = () => crypto.randomUUID().replaceAll('-', '')
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const scope = {workspace: 'test_' + uuid(), principal: 'reader'}
  const slot = 'case_' + uuid()
  const original = {id: uuid(), version: 1, revision: 1}
  const left = {id: uuid(), version: 1, revision: 1}
  const right = {id: uuid(), version: 1, revision: 1}
  const belongs = ref => [original, left, right].some(p =>
    ref?.id === p.id && ref.version === p.version && ref.revision === p.revision)
  check(await store.get(scope, slot) === null, 'Test slot already exists')
  try {
    await store.put(scope, slot, original)
    await store.put(scope, slot, original)
    for (const other of [{...scope, workspace: uuid()}, {...scope, principal: uuid()}]) {
      check(await store.get(other, slot) === null, 'Unexpected cross-scope read')
      check(await store.remove(other, slot, original) === false, 'Unexpected cross-scope delete')
    }

    // Both contenders saw the same previous pointer. Exactly one may replace it.
    const outcomes = await Promise.allSettled([
      store.put(scope, slot, left, original), store.put(scope, slot, right, original)
    ])
    const successes = outcomes.filter(x => x.status === 'fulfilled')
    const conflicts = outcomes.filter(x => x.status === 'rejected' && x.reason?.code === 'reference_conflict')
    check(successes.length === 1 && conflicts.length === 1, 'Conditional update did not select one winner')
    const current = await store.get(scope, slot)
    check(belongs(current) && current.id === successes[0].value.id, 'Lost the winning write')
    check(await store.remove(scope, slot, original) === false, 'A stale delete removed the winner')
    check(await store.remove(scope, slot, current) === true, 'Conditional delete failed')
    check(await store.get(scope, slot) === null, 'Unexpected record after removal')
    return {isolated: true, idempotent: true, concurrentWriters: 2, winners: 1, cleaned: true}
  } finally {
    const remaining = await store.get(scope, slot)
    if (belongs(remaining)) await store.remove(scope, slot, remaining)
  }
}
