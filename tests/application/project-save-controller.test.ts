import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { deferred } from '../helpers/capture'
import { circuitPage, mockBrowserFetch, nativeTarget, projection, projectStore, remoteCircuit, remoteProject } from './nativeProjectFixtures'

test('explicit canonical saves pin one authored projection and advance the server CAS basis after an ACK', async context => {
  const requested = deferred<void>(), ack = deferred<Response>()
  const bases: number[] = [], submitted: unknown[] = []
  const next = { ...nativeTarget, documentRevision: 'd'.repeat(64) }
  let saved = remoteCircuit()
  const projects = projectStore(context, async (url, options) => {
    if (String(url) === '/api/projects/p1') return Response.json(remoteProject())
    if (String(url) === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([saved])
    assert.equal(String(url), '/api/v3/circuits/d1')
    if (options?.method === 'GET') return Response.json(saved)
    assert.equal(options?.method, 'PUT')
    const mutation = JSON.parse(String(options?.body))
    bases.push(mutation.base_revision)
    submitted.push(mutation.graph)
    saved = remoteCircuit({ revision: mutation.base_revision + 1, graph: mutation.graph, name: mutation.name })
    if (bases.length !== 1) return Response.json(saved)
    requested.resolve()
    return ack.promise
  })
  mockBrowserFetch(context, async (_url, options) => {
    const { document_revision } = JSON.parse(String(options?.body))
    const target = document_revision === nativeTarget.documentRevision ? nativeTarget : next
    return Response.json({ graph: JSON.stringify(projection(target)) })
  })
  const native = useNativeWorkbench(), owner = Symbol()
  native.selectReferenceSource(owner, nativeTarget)
  assert.equal(await projects.selectProject('p1'), true)
  assert.equal(await projects.openDocument('d1'), true)
  assert.deepEqual(bases, [], 'opening a native source and Remote circuit never writes automatically')

  const saving = projects.saveProjection('Version N', true)
  await requested.promise
  native.selectReferenceSource(owner, next)
  assert.equal(await projects.saveProjection('Duplicate save', true), false)
  ack.resolve(Response.json(saved))
  assert.equal(await saving, true)
  assert.deepEqual(native.savedCircuit.value, { documentId: 'd1', revision: 2, graph: projection() })
  assert.equal(native.projectedReference.value, undefined, 'the old ACK cannot publish a projection of the new source')

  assert.equal(await projects.saveProjection('Version N+1', true), true)
  assert.deepEqual(bases, [1, 2])
  assert.deepEqual(submitted, [projection(), projection(next)])
  assert.deepEqual(native.savedCircuit.value, { documentId: 'd1', revision: 3, graph: projection(next) })
})

test('a stale Remote revision conflicts without replaying or mutating the native source, and Save As forks', async context => {
  const mutations: { method: string; path: string; body: unknown }[] = []
  const old = remoteCircuit({ revision: 3 })
  const fork = remoteCircuit({ document_id: 'fork', name: 'Forked projection' })
  const projects = projectStore(context, async (url, options) => {
    const path = String(url)
    if (options?.method !== 'GET') mutations.push({ method: options!.method!, path, body: JSON.parse(String(options?.body)) })
    if (path === '/api/projects/p1') return Response.json(remoteProject())
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([old, fork])
    if (path === '/api/v3/circuits/d1' && options?.method === 'GET') return Response.json(old)
    if (path === '/api/v3/circuits/d1' && options?.method === 'PUT') {
      return Response.json({ code: 'REVISION_CONFLICT', message: 'Server revision changed.', request_id: 'test-request', current_revision: 4 }, { status: 409 })
    }
    if (path === '/api/v3/projects/p1/circuits' && options?.method === 'POST') return Response.json(fork, { status: 201 })
    throw new Error('Unexpected request ' + path)
  })
  mockBrowserFetch(context, async () => Response.json({ graph: JSON.stringify(projection()) }))

  const native = useNativeWorkbench()
  native.selectReferenceSource(Symbol(), nativeTarget)
  native.setSchematic('native-source', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })
  assert.equal(await projects.selectProject('p1'), true)
  assert.equal(await projects.openDocument('d1'), true)
  assert.equal(await projects.saveProjection('Conflicting projection', true), false)
  assert.equal(projects.error, 'Server revision changed.')
  assert.equal(native.savedCircuit.value?.revision, 3)
  assert.deepEqual(native.projectedReference.value, projection())
  assert.equal(native.nativeDocumentId.value, 'native-source')

  assert.equal(await projects.saveProjection('Forked projection', false), true)
  assert.equal(native.savedCircuit.value?.documentId, 'fork')
  assert.deepEqual(mutations, [
    { method: 'PUT', path: '/api/v3/circuits/d1', body: { base_revision: 3, name: 'Conflicting projection', graph: projection() } },
    { method: 'POST', path: '/api/v3/projects/p1/circuits', body: { name: 'Forked projection', graph: projection() } },
  ])
})

test('an abandoned project selection fences an in-flight projection before writing to Remote', async context => {
  const requested = deferred<void>(), reply = deferred<Response>()
  let writes = 0
  const projects = projectStore(context, async (url, options) => {
    if (options?.method !== 'GET') writes++
    const path = String(url)
    if (path === '/api/projects/p1') return Response.json(remoteProject())
    if (path === '/api/projects/p2') return Response.json(remoteProject('p2'))
    return circuitPage()
  })
  mockBrowserFetch(context, async () => {
    requested.resolve()
    return reply.promise
  })
  const native = useNativeWorkbench()
  native.selectReferenceSource(Symbol(), nativeTarget)
  assert.equal(await projects.selectProject('p1'), true)
  const saving = projects.saveProjection('Abandoned projection', false)
  await requested.promise
  assert.equal(await projects.selectProject('p2'), true)
  reply.resolve(Response.json({ graph: JSON.stringify(projection()) }))

  assert.equal(await saving, false)
  assert.equal(writes, 0)
  assert.equal(native.savedCircuit.value, undefined)
  assert.equal(projects.saving, false)
})
