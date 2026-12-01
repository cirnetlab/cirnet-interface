import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { deferred } from '../helpers/capture'
import { circuitPage, nativeTarget, projection, projectStore, remoteCircuit, remoteProject } from './nativeProjectFixtures'

test('principal rotation clears the previous saved reference and fences its in-flight private circuit', async context => {
  const requested = deferred<AbortSignal>()
  const response = deferred<Response>()
  const projects = projectStore(context, async (url, options) => {
    if (String(url) === '/api/projects/p1') return Response.json(remoteProject())
    if (String(url) === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([remoteCircuit()])
    assert.equal(String(url), '/api/v3/circuits/d2')
    requested.resolve(options!.signal!)
    return response.promise
  })
  const native = useNativeWorkbench()
  assert.equal(await projects.selectProject('p1'), true)
  native.selectSavedCircuit({ documentId: 'd1', revision: 1, graph: projection() })

  const opening = projects.openDocument('d2')
  const signal = await requested.promise
  projects.setPrincipal('other-owner')
  assert.equal(signal.aborted, true)
  assert.equal(native.savedCircuit.value, undefined)
  assert.deepEqual(projects.projects, [])
  assert.deepEqual(projects.circuits, [])

  response.resolve(Response.json(remoteCircuit({ document_id: 'd2', revision: 4 })))
  assert.equal(await opening, false)
  assert.equal(native.savedCircuit.value, undefined)
  assert.equal(projects.error, null)
})

test('a malformed or foreign Remote circuit cannot replace the committed native source or saved selection', async context => {
  const projects = projectStore(context, async url => {
    if (String(url) === '/api/projects/p1') return Response.json(remoteProject())
    if (String(url) === '/api/v3/projects/p1/circuits?limit=50') return circuitPage()
    if (String(url).endsWith('/other')) return Response.json(remoteCircuit({ document_id: 'other', project_id: 'p2' }))
    return Response.json({ ...remoteCircuit(), graph: { ...projection(), nets: null } })
  })
  const native = useNativeWorkbench()
  native.selectReferenceSource(Symbol(), nativeTarget)
  native.selectSavedCircuit({ documentId: 'kept', revision: 7, graph: projection() })
  assert.equal(await projects.selectProject('p1'), true)

  assert.equal(await projects.openDocument('other'), false)
  assert.equal(await projects.openDocument('invalid'), false)
  assert.match(projects.error ?? '', /operation contract/)
  assert.deepEqual(native.savedCircuit.value, { documentId: 'kept', revision: 7, graph: projection() })
  assert.equal(native.referenceAvailable.value, true)
})

test('opening a saved circuit selects its exact revision without replacing the native schematic', async context => {
  const persisted = remoteCircuit({ revision: 5 })
  const projects = projectStore(context, async url => {
    if (String(url) === '/api/projects/p1') return Response.json(remoteProject())
    if (String(url) === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([persisted])
    assert.equal(String(url), '/api/v3/circuits/d1')
    return Response.json(persisted)
  })
  const native = useNativeWorkbench()
  native.selectReferenceSource(Symbol(), nativeTarget)
  native.setSchematic('authoring-source', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })

  assert.equal(await projects.selectProject('p1'), true)
  assert.equal(await projects.openDocument('d1'), true)
  assert.deepEqual(native.savedCircuit.value, { documentId: 'd1', revision: 5, graph: persisted.graph })
  assert.equal(native.nativeDocumentId.value, 'authoring-source')
  assert.equal(native.referenceAvailable.value, true)
})
