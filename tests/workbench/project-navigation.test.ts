import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRenderer, reactive } from 'vue'
import { routeLocationKey, type RouteLocationNormalizedLoaded } from 'vue-router'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { useProjectWorkspace } from '../../src/composables/workbench/useProjectWorkspace'
import { useAuthStore } from '../../src/stores/auth'
import { deferred } from '../helpers/capture'
import { circuitPage, projectStore, remoteCircuit, remoteProject, session } from '../application/nativeProjectFixtures'
import { flushProjectView } from '../application/nativeRecoveryFixtures'

function mountNavigation(route: object) {
  const renderer = createRenderer<object, object>({
    insert() {}, remove() {}, createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null, patchProp() {},
  })
  const app = renderer.createApp({ setup() { useProjectWorkspace(); return () => null } })
  app.provide(routeLocationKey, route as RouteLocationNormalizedLoaded)
  app.mount({})
  return () => app.unmount()
}

test('a direct circuit route waits for clearance, loads the project and then selects its saved revision', async context => {
  const requests: string[] = [], selected = deferred<Response>(), selecting = deferred<void>()
  const projects = projectStore(context, async url => {
    const path = String(url)
    requests.push(path)
    if (path === '/api/projects/p1') {
      selecting.resolve()
      return selected.promise
    }
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([remoteCircuit({ revision: 4 })])
    assert.equal(path, '/api/v3/circuits/d1')
    return Response.json(remoteCircuit({ revision: 4 }))
  })
  const auth = useAuthStore(), native = useNativeWorkbench()
  const route = reactive({ name: 'ProjectCircuit', fullPath: '/projects/p1/circuits/d1', params: { projectId: 'p1', documentId: 'd1' } })
  const unmount = mountNavigation(route)
  context.after(unmount)
  await flushProjectView()
  assert.deepEqual(requests, [])
  auth.acceptSession(session('owner'))
  await selecting.promise
  assert.deepEqual(requests, ['/api/projects/p1'])
  assert.equal(Boolean(native.savedCircuit.value), false)
  selected.resolve(Response.json(remoteProject()))
  await flushProjectView()

  assert.deepEqual(requests, ['/api/projects/p1', '/api/v3/projects/p1/circuits?limit=50', '/api/v3/circuits/d1'])
  assert.equal(projects.selectedProjectId, 'p1')
  assert.equal(native.savedCircuit.value?.documentId, 'd1')
  assert.equal(native.savedCircuit.value?.revision, 4)
})

test('latest route wins over stale circuit hydration and disposal aborts pending work', async context => {
  const first = deferred<Response>(), requested = deferred<void>()
  const third = deferred<Response>(), cancelling = deferred<AbortSignal>()
  const projects = projectStore(context, async (url, options) => {
    const path = String(url)
    if (path === '/api/projects/p1') return Response.json(remoteProject())
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage()
    if (path === '/api/v3/circuits/d1') { requested.resolve(); return first.promise }
    if (path === '/api/v3/circuits/d2') return Response.json(remoteCircuit({ document_id: 'd2', revision: 6 }))
    assert.equal(path, '/api/v3/circuits/d3')
    cancelling.resolve(options!.signal!)
    return third.promise
  })
  useAuthStore().acceptSession(session('owner'))
  const native = useNativeWorkbench()
  const route = reactive({ name: 'ProjectCircuit', fullPath: '/d1', params: { projectId: 'p1', documentId: 'd1' } })
  const unmount = mountNavigation(route)
  let mounted = true
  context.after(() => { if (mounted) unmount() })
  await requested.promise
  route.fullPath = '/d2'
  route.params.documentId = 'd2'
  await flushProjectView()
  assert.equal(native.savedCircuit.value?.documentId, 'd2')
  first.resolve(Response.json(remoteCircuit()))
  await flushProjectView()
  assert.equal(native.savedCircuit.value?.documentId, 'd2')
  assert.equal(projects.navigationError, null)

  route.fullPath = '/d3'
  route.params.documentId = 'd3'
  const signal = await cancelling.promise
  unmount()
  mounted = false
  assert.equal(signal.aborted, true)
  third.resolve(Response.json(remoteCircuit({ document_id: 'd3', revision: 8 })))
  await flushProjectView()
  assert.equal(native.savedCircuit.value?.documentId, 'd2')
  assert.equal(projects.navigationError, null)
})
