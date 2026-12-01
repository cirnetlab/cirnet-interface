import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { deferred } from '../helpers/capture'
import { mockBrowserFetch, nativeTarget, projection } from './nativeProjectFixtures'

test('projection pins the selected schematic, assembly and exact helper revisions', async context => {
  setActivePinia(createPinia())
  const native = useNativeWorkbench()
  const target = { ...nativeTarget, assembly: 'board-layout', assemblyRevision: 'e'.repeat(64), projectId: 'local-project' }
  native.selectReferenceSource(Symbol(), target)
  mockBrowserFetch(context, async (url, options) => {
    assert.equal(String(url), 'http://127.0.0.1:18173/project')
    assert.equal(options?.method, 'POST')
    assert.equal(options?.credentials, 'omit')
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + target.token)
    assert.deepEqual(JSON.parse(String(options?.body)), {
      action: 'project', schematic: target.schematic, assembly: target.assembly,
      manifest_revision: target.manifestRevision, document_revision: target.documentRevision,
    })
    const graph = projection(target)
    assert.equal(graph.provenance.kind, 'native')
    return Response.json({ graph: JSON.stringify({
      ...graph,
      provenance: { ...graph.provenance, assembly_id: target.assembly, resources: [...graph.provenance.resources,
        { kind: 'assembly', id: target.assembly, sha256: target.assemblyRevision }] },
    }) })
  })

  const graph = await native.projectReference()
  assert.equal(graph.provenance.kind, 'native')
  if (graph.provenance.kind === 'native') assert.equal(graph.provenance.assembly_id, 'board-layout')
  assert.equal(native.projectedReference.value, graph)
})

test('a helper result from an older native revision cannot publish a stale projection', async context => {
  setActivePinia(createPinia())
  const native = useNativeWorkbench(), owner = Symbol()
  const first = deferred<Response>(), requested = deferred<void>()
  const next = { ...nativeTarget, documentRevision: 'd'.repeat(64) }
  mockBrowserFetch(context, async (_url, options) => {
    if (JSON.parse(String(options?.body)).document_revision === nativeTarget.documentRevision) {
      requested.resolve()
      return first.promise
    }
    return Response.json({ graph: JSON.stringify(projection(next)) })
  })

  native.selectReferenceSource(owner, nativeTarget)
  const old = native.projectReference()
  const rejected = assert.rejects(old, /selected native schematic changed/)
  await requested.promise
  native.selectReferenceSource(owner, next)
  const current = await native.projectReference()
  first.resolve(Response.json({ graph: JSON.stringify(projection()) }))
  await rejected
  assert.deepEqual(native.projectedReference.value, current)
})

test('clearing an old native editor owner preserves the replacement owner and independent Pinia contexts', () => {
  setActivePinia(createPinia())
  const first = useNativeWorkbench(), stale = Symbol(), current = Symbol()
  first.selectReferenceSource(stale, nativeTarget)
  first.selectReferenceSource(current, { ...nativeTarget, documentRevision: 'd'.repeat(64) })
  first.selectSavedCircuit({ documentId: 'saved', revision: 3 })

  setActivePinia(createPinia())
  const other = useNativeWorkbench()
  assert.equal(other.referenceAvailable.value, false)
  assert.equal(other.savedCircuit.value, undefined)
  first.selectReferenceSource(stale, undefined)
  assert.equal(first.referenceAvailable.value, true)
  first.selectReferenceSource(current, undefined)
  assert.equal(first.referenceAvailable.value, false)
  assert.equal(first.savedCircuit.value?.revision, 3)
})

test('a cancelled or nonnative projection cannot replace the previously selected saved revision', async context => {
  setActivePinia(createPinia())
  const native = useNativeWorkbench()
  native.selectReferenceSource(Symbol(), nativeTarget)
  native.selectSavedCircuit({ documentId: 'saved', revision: 5 })
  const fetcher = mockBrowserFetch(context, async () => Response.json({ graph: JSON.stringify({
    ...projection(),
    provenance: { kind: 'legacy', source_version: '1.2', source_sha256: 'd'.repeat(64) },
  }) }))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(native.projectReference(controller.signal), { name: 'AbortError' })
  assert.equal(fetcher.mock.callCount(), 0)
  await assert.rejects(native.projectReference(), /invalid native projection/)
  assert.equal(native.projectedReference.value, undefined)
  assert.equal(native.savedCircuit.value?.revision, 5)
})

test('a structurally valid projection from a different assembly revision is refused before preview', async context => {
  setActivePinia(createPinia())
  const native = useNativeWorkbench()
  native.selectReferenceSource(Symbol(), { ...nativeTarget, assembly: 'board-layout', assemblyRevision: 'e'.repeat(64) })
  const graph = projection()
  const provenance = graph.provenance
  assert.equal(provenance.kind, 'native')
  mockBrowserFetch(context, async () => Response.json({ graph: JSON.stringify({
    ...graph, provenance: { ...provenance, assembly_id: 'board-layout', resources: [...provenance.resources,
      { kind: 'assembly', id: 'board-layout', sha256: 'f'.repeat(64) }] },
  }) }))
  await assert.rejects(native.projectReference(), /invalid native projection/)
  assert.equal(native.projectedReference.value, undefined)
})
