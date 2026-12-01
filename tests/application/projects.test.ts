import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { deferred } from '../helpers/capture'
import { circuitPage, projectPage, projectStore, remoteCircuit, remoteProject } from './nativeProjectFixtures'

test('project and canonical circuit discovery follow separate cursors and merge duplicate revisions', async context => {
  const requests: string[] = []
  const second = remoteCircuit({ document_id: 'd2' })
  const projects = projectStore(context, async url => {
    const path = String(url)
    requests.push(path)
    if (path === '/api/projects?limit=50') return projectPage([remoteProject()], 'next-project')
    if (path === '/api/projects?limit=50&cursor=next-project') {
      return projectPage([remoteProject('p1', 'owner', 2), remoteProject('p2')])
    }
    if (path === '/api/projects/p1') return Response.json(remoteProject('p1', 'owner', 2))
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([remoteCircuit()], 'next-circuit')
    if (path === '/api/v3/projects/p1/circuits?limit=50&cursor=next-circuit') {
      return circuitPage([remoteCircuit({ revision: 2 }), second])
    }
    throw new Error('Unexpected request ' + path)
  })

  assert.equal(await projects.loadProjects(), true)
  assert.equal(await projects.loadProjects(true), true)
  assert.deepEqual(projects.projects.map(project => [project.project_id, project.revision]), [['p1', 2], ['p2', 1]])
  assert.equal(await projects.selectProject('p1'), true)
  assert.equal(await projects.loadCircuits(true), true)
  assert.deepEqual(projects.circuits.map(circuit => [circuit.document_id, circuit.revision]), [['d1', 2], ['d2', 1]])
  assert.equal(projects.nextProjectCursor, null)
  assert.equal(projects.nextCircuitCursor, null)
  assert.equal(requests.length, 5)
})

test('late project discovery cannot restore a previous principal’s private list', async context => {
  const requested = deferred<AbortSignal>()
  const late = deferred<Response>()
  let calls = 0
  const projects = projectStore(context, async (_url, options) => {
    if (++calls === 1) {
      requested.resolve(options!.signal!)
      return late.promise
    }
    return projectPage([remoteProject('p2', 'next-owner')])
  })

  const first = projects.loadProjects()
  const signal = await requested.promise
  projects.setPrincipal('next-owner')
  assert.equal(signal.aborted, true)
  assert.equal(await projects.loadProjects(), true)
  late.resolve(projectPage([remoteProject('p1')], 'private-cursor'))
  assert.equal(await first, false)
  assert.deepEqual(projects.projects.map(project => project.project_id), ['p2'])
  assert.equal(projects.nextProjectCursor, null)
  assert.equal(projects.projectsLoading, false)
})

test('renaming and confirmed deletion send current revisions and keep native authorship independent', async context => {
  const mutations: { method: string; path: string; body: unknown }[] = []
  const projects = projectStore(context, async (url, options) => {
    const path = String(url)
    if (options?.method !== 'GET') mutations.push({
      method: options!.method!, path, body: JSON.parse(String(options?.body)),
    })
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([remoteCircuit({ revision: 3 })])
    if (path === '/api/projects/p1' && options?.method === 'GET') return Response.json(remoteProject())
    if (path === '/api/projects/p1' && options?.method === 'PATCH') {
      return Response.json({ ...remoteProject('p1', 'owner', 2), name: 'Renamed', description: 'Revised' })
    }
    if (path === '/api/circuits/d1' && options?.method === 'DELETE') {
      return Response.json({ schema_version: '1.0', document_id: 'd1', deleted: true, revision: 3 })
    }
    if (path === '/api/projects/p1' && options?.method === 'DELETE') {
      return Response.json({ schema_version: '1.0', project_id: 'p1', deleted: true, revision: 2 })
    }
    throw new Error('Unexpected request ' + path)
  })
  const native = useNativeWorkbench()
  native.setSchematic('local', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })
  assert.equal(await projects.selectProject('p1'), true)
  native.selectSavedCircuit({ documentId: 'd1', revision: 3 })
  assert.equal(await projects.renameProject('Renamed', 'Revised'), true)
  assert.equal(await projects.deleteCircuit(projects.circuits[0], false), false)
  assert.equal(await projects.deleteCircuit(projects.circuits[0], true), true)
  assert.equal(native.savedCircuit.value, undefined)
  assert.equal(await projects.deleteProject(false), false)
  assert.equal(await projects.deleteProject(true), true)
  assert.equal(native.nativeDocumentId.value, 'local')
  assert.deepEqual(mutations, [
    { method: 'PATCH', path: '/api/projects/p1', body: { base_revision: 1, name: 'Renamed', description: 'Revised' } },
    { method: 'DELETE', path: '/api/circuits/d1', body: { base_revision: 3 } },
    { method: 'DELETE', path: '/api/projects/p1', body: { base_revision: 2 } },
  ])
})

test('a deletion acknowledgement preserves the newly selected project and its circuit', async context => {
  const pending = deferred<Response>(), deleting = deferred<void>()
  const p2Circuit = remoteCircuit({ project_id: 'p2', document_id: 'd2', revision: 4 })
  const projects = projectStore(context, async (url, options) => {
    const path = String(url)
    if (path === '/api/projects/p1' && options?.method === 'DELETE') {
      deleting.resolve()
      return pending.promise
    }
    if (path === '/api/projects/p1') return Response.json(remoteProject('p1'))
    if (path === '/api/projects/p2') return Response.json(remoteProject('p2'))
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([remoteCircuit()])
    if (path === '/api/v3/projects/p2/circuits?limit=50') return circuitPage([p2Circuit])
    if (path === '/api/v3/circuits/d2') return Response.json(p2Circuit)
    throw new Error('Unexpected request ' + path)
  })
  assert.equal(await projects.selectProject('p1'), true)
  const deletion = projects.deleteProject(true)
  await deleting.promise
  assert.equal(await projects.selectProject('p2'), true)
  assert.equal(await projects.openDocument('d2'), true)
  pending.resolve(Response.json({ schema_version: '1.0', project_id: 'p1', deleted: true, revision: 1 }))
  assert.equal(await deletion, true)
  assert.deepEqual(projects.projects.map(project => project.project_id), ['p2'])
  assert.equal(projects.selectedProjectId, 'p2')
  assert.deepEqual(projects.circuits.map(circuit => circuit.document_id), ['d2'])
  assert.equal(useNativeWorkbench().savedCircuit.value?.revision, 4)
})
