import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { useProjectStore } from '../../src/stores/documents/projects'
import { loadSfc, dispatch } from '../helpers/vueSfc'
import { circuitPage, mockBrowserFetch, nativeTarget, projectPage, projection, remoteCircuit, remoteProject } from '../application/nativeProjectFixtures'
import { flushProjectView, mountProjectView } from '../application/nativeRecoveryFixtures'

test('Project Manager saves a committed native projection as a separate private Remote revision', async context => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const projects = useProjectStore(), native = useNativeWorkbench()
  projects.setPrincipal('owner')
  const writes: { url: string; body: unknown }[] = []
  const saved = remoteCircuit({ name: 'My circuit' })
  mockBrowserFetch(context, async (url, options) => {
    const path = String(url)
    if (path === 'http://127.0.0.1:18173/project') {
      const request = JSON.parse(String(options?.body))
      assert.equal(request.document_revision, nativeTarget.documentRevision)
      assert.equal(request.action, 'project')
      return Response.json({ graph: JSON.stringify(projection()) })
    }
    if (options?.body) writes.push({ url: path, body: JSON.parse(String(options.body)) })
    if (path === '/api/projects?limit=50') return projectPage()
    if (path === '/api/projects' && options?.method === 'POST') return Response.json(remoteProject(), { status: 201 })
    if (path === '/api/v3/projects/p1/circuits' && options?.method === 'POST') return Response.json(saved, { status: 201 })
    if (path === '/api/v3/projects/p1/circuits?limit=50') return circuitPage([saved])
    throw new Error('Unexpected request ' + path)
  })
  const view = mountProjectView(await loadSfc('components/lab/ProjectManagerWindow.vue'), pinia)
  context.after(() => { view.app.unmount(); projects.dispose() })
  await flushProjectView()
  view.input(view.find('input', 'aria-label', 'New project name'), 'Lab project')
  await flushProjectView()
  dispatch(view.find('button', 'aria-label', 'Create project'), 'onClick')
  await flushProjectView()
  assert.equal(projects.selectedProjectId, 'p1')

  const projectionName = view.all().find(node => node.tag === 'input' && node.props['aria-label'] === undefined)!
  view.input(projectionName, 'My circuit')
  await flushProjectView()
  assert.equal(view.button('Save as new Remote circuit')?.props.disabled, true, 'save requires a committed native source')
  native.selectReferenceSource(Symbol(), nativeTarget)
  await flushProjectView()
  assert.equal(view.button('Save as new Remote circuit')?.props.disabled, false)
  dispatch(view.button('Save as new Remote circuit')!, 'onClick')
  await flushProjectView()
  assert.deepEqual(native.savedCircuit.value, { documentId: 'd1', revision: 1, graph: projection() })
  assert.ok(view.text().includes('Selected revision 1'))
  assert.deepEqual(writes, [
    { url: '/api/projects', body: { name: 'Lab project', description: '' } },
    { url: '/api/v3/projects/p1/circuits', body: { name: 'My circuit', graph: projection() } },
  ])
})

test('changing project selection after Delete cannot apply confirmation to another project', async context => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const projects = useProjectStore()
  projects.setPrincipal('owner')
  let deletes = 0
  mockBrowserFetch(context, async (url, options) => {
    if (options?.method === 'DELETE') deletes++
    const path = String(url)
    if (path === '/api/projects?limit=50') return projectPage([remoteProject(), { ...remoteProject('p2'), name: 'Other' }])
    if (path === '/api/projects/p1') return Response.json(remoteProject())
    if (path === '/api/projects/p2') return Response.json({ ...remoteProject('p2'), name: 'Other' })
    if (path.startsWith('/api/v3/projects/')) return circuitPage()
    throw new Error('Unexpected request ' + path)
  })
  const view = mountProjectView(await loadSfc('components/lab/ProjectManagerWindow.vue'), pinia)
  context.after(() => { view.app.unmount(); projects.dispose() })
  await flushProjectView()
  dispatch(view.find('button', 'aria-label', 'Open project Lab project'), 'onClick')
  await flushProjectView()
  assert.equal(projects.selectedProjectId, 'p1')
  dispatch(view.find('button', 'aria-label', 'Delete project'), 'onClick')
  await flushProjectView()
  dispatch(view.find('button', 'aria-label', 'Open project Other'), 'onClick')
  await flushProjectView()
  assert.equal(projects.selectedProjectId, 'p2')
  dispatch(view.find('button', 'aria-label', 'Confirm project action'), 'onClick')
  await flushProjectView()
  assert.equal(deletes, 0)
  assert.equal(projects.projects.length, 2)
})
