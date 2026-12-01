import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IndexedDbRecoveryStorage } from '../../src/services/recovery/indexedDb'
import { discardNativeDraft, keepNativeDraft, readNativeDraft } from '../../src/services/recovery/nativeDrafts'
import { memoryRecovery } from './nativeRecoveryFixtures'

test('IndexedDB is lazy and makes inaccessible browser storage visible', async () => {
  let factoryCalls = 0
  const storage = new IndexedDbRecoveryStorage({ factory: () => { factoryCalls++; return undefined } })
  assert.equal(factoryCalls, 0)
  await assert.rejects(storage.read(), /unavailable/)
  assert.equal(factoryCalls, 1)
})

test('native recovery preserves authored bytes, current revision and scope across durable transactions', async context => {
  const { databases, opened, rejectNextWrite } = memoryRecovery(context)
  const first = JSON.stringify(['alice', 'helper-root', 'p1'])
  const otherPrincipal = JSON.stringify(['bob', 'helper-root', 'p1'])
  const otherProject = JSON.stringify(['alice', 'helper-root', 'p2'])
  const unrelated = { key: 'historical-record', value: { format: 'cirnet.recovery', version: 1, graph: {} } }
  databases.set('cirnet-document-recovery', new Map([[unrelated.key, unrelated]]))
  const id = 'schematic', base = 'abc', old = '{"title":"authored draft"}', edited = '{"title":"next authored draft"}'

  const pending = keepNativeDraft(first, id, base, old)
  assert.equal(databases.get('cirnet-native-document-recovery')?.size ?? 0, 0)
  await pending
  assert.deepEqual(await readNativeDraft(first, id), {
    principalId: first, draftId: id, documentRevision: base, contents: old,
  })
  assert.equal(await readNativeDraft(otherPrincipal, id), undefined)
  assert.equal(await readNativeDraft(otherProject, id), undefined)
  assert.equal(await readNativeDraft(first, 'assembly'), undefined)
  assert.deepEqual(opened, ['cirnet-native-document-recovery'])
  assert.deepEqual(databases.get('cirnet-document-recovery')?.get(unrelated.key), unrelated)

  await assert.rejects(keepNativeDraft(first, id, 'other-revision', edited), /different saved revision/)
  rejectNextWrite()
  await assert.rejects(keepNativeDraft(first, id, base, edited), /quota transaction failed/)
  assert.equal((await readNativeDraft(first, id))?.contents, old)

  await keepNativeDraft(first, id, base, edited)
  await keepNativeDraft(otherPrincipal, id, base, old)
  await discardNativeDraft(first, id, base, old)
  await discardNativeDraft(first, id, 'other-revision', edited)
  assert.equal((await readNativeDraft(first, id))?.contents, edited)
  await discardNativeDraft(first, id, base, edited)
  assert.equal(await readNativeDraft(first, id), undefined)
  assert.equal((await readNativeDraft(otherPrincipal, id))?.contents, old)

  for (let index = 1; index < 8; index++) await keepNativeDraft(first, 'native-' + index, base, old)
  await assert.rejects(keepNativeDraft(first, 'overflow', base, old), /storage is full/)
  await assert.rejects(keepNativeDraft(first, 'native-1', base, 'ắ'.repeat(700_001)), /size limit/)
  assert.equal((await readNativeDraft(first, 'native-1'))?.contents, old)
  assert.equal(await readNativeDraft(first, 'overflow'), undefined)
})
