import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import type { AssignmentAuthoringCreateV3, AssignmentAuthoringDocumentV3, StudentAssignmentViewV3 } from '@cirnet/contracts/dto'
import { useAssignmentStore } from '../../src/stores/documents/assignments'
import { useExperimentStore } from '../../src/stores/lab/experiment'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { configureApiClient } from '../../src/services/api/client'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'
import { flushProjectView } from '../application/nativeRecoveryFixtures'
import { mockBrowserFetch, nativeTarget, projection } from '../application/nativeProjectFixtures'

const Window = await loadSfc('components/lab/AssignmentWindow.vue')
const publishedPath = '/api/v3/assignments'
const documentsPath = '/api/v3/assignment-documents'

function authoringDocument(assignment_id: string, title: string): AssignmentAuthoringDocumentV3 {
  return {
    schema_version: '3.0', assignment_id, title, owner_id: 'teacher', revision: 1, published: false,
    published_revision: null, feedback_policy: 'observed_only', created_at: 1, updated_at: 1,
    definition: { schema_version: '3.0', assignment_id, title, lab_endpoints: [], assessment_policy: 'FUNCTIONAL_ONLY' },
  }
}

function assignmentPage(documents: AssignmentAuthoringDocumentV3[] = []) {
  return Response.json({
    schema_version: '3.0', items: documents.map(({ definition: _definition, ...row }) => row), next_cursor: null,
  })
}

function setup(context: TestContext, principal: string, role: 'STUDENT' | 'INSTRUCTOR', fetcher: typeof fetch) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const author = useAssignmentStore(), experiment = useExperimentStore(), native = useNativeWorkbench()
  author.setScope(principal, role)
  native.setSchematic('schematic', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })
  native.selectSavedCircuit({ documentId: 'own-circuit', revision: 3, graph: projection() })
  configureApiClient({ fetcher })
  mockBrowserFetch(context, fetcher)
  context.after(() => { author.dispose(); experiment.cancelPending(); configureApiClient({}) })
  const mount = () => {
    const view = mountSfc(Window, pinia)
    context.after(() => view.app.unmount())
    const button = (label: string) => view.find('button', 'aria-label', label)
    const click = (label: string) => dispatch(button(label), 'onClick')
    const input = (label: string, value: string) => dispatch(view.find('input', 'aria-label', label), 'onInput', value)
    return { view, button, click, input }
  }
  return { author, experiment, native, mount }
}

test('student sees the published canonical exercise and selects it without changing native authorship', async context => {
  const calls: string[] = []
  const publicAssignment = {
    schema_version: '3.0', assignment_id: 'public-and', title: 'Public AND', assessment_policy: 'FUNCTIONAL_ONLY',
    lab_endpoints: [{ endpoint_id: 'y', role: 'OUTPUT_SENSE', channel: 1, required: true }],
    document_kind: 'student', published: true, feedback_policy: 'observed_only',
  } satisfies StudentAssignmentViewV3
  const { mount, experiment, native } = setup(context, 'student', 'STUDENT', async url => {
    calls.push(String(url))
    assert.equal(String(url), publishedPath)
    return Response.json([publicAssignment])
  })
  const { view, button, click } = mount()
  await flushProjectView()
  assert.match(view.text(), /Public AND/)
  assert.equal(button('New assignment draft'), undefined)
  assert.equal(view.find('textarea', 'aria-label', 'Assignment definition JSON'), undefined)
  click('Use assignment Public AND')
  await nextTick()
  assert.equal(experiment.assignmentId, 'public-and')
  assert.match(view.text(), /OUTPUT_SENSE/)
  assert.doesNotMatch(view.text(), /Expected behavior|Reference circuit/)
  assert.equal(native.nativeDocumentId.value, 'schematic')
  assert.equal(native.savedCircuit.value?.documentId, 'own-circuit')
  assert.deepEqual(calls, [publishedPath])
})

test('instructor saves a pinned native projection and private answers without changing the native drawing', async context => {
  const bodies: AssignmentAuthoringCreateV3[] = []
  const { author, mount, native } = setup(context, 'teacher', 'INSTRUCTOR', async (url, options) => {
    const path = String(url)
    if (path === 'http://127.0.0.1:18173/project') {
      assert.deepEqual(JSON.parse(String(options?.body)), {
        action: 'project', schematic: nativeTarget.schematic, assembly: null,
        manifest_revision: nativeTarget.manifestRevision, document_revision: nativeTarget.documentRevision,
      })
      return Response.json({ graph: JSON.stringify(projection()) })
    }
    if (path === documentsPath && options?.method === 'POST') {
      const body = JSON.parse(String(options.body)) as AssignmentAuthoringCreateV3
      bodies.push(body)
      return Response.json({
        ...authoringDocument(body.definition.assignment_id, body.definition.title), definition: body.definition,
      }, { status: 201 })
    }
    if (path === publishedPath) return Response.json([])
    assert.match(path, /^\/api\/v3\/assignment-documents\?/)
    return assignmentPage()
  })
  const { view, click, input, button } = mount()
  await flushProjectView()
  click('New assignment draft')
  await nextTick()
  input('Assignment title', 'AND lesson')
  await nextTick()
  assert.equal(button('Use current circuit as reference').props.disabled, true)
  native.selectReferenceSource(Symbol(), nativeTarget)
  await nextTick()
  assert.equal(button('Use current circuit as reference').props.disabled, false)
  click('Use current circuit as reference')
  await flushProjectView()
  assert.match(view.text(), /saved reference snapshot is attached/)

  input('Truth row inputs', 'x=0')
  input('Truth row outputs', 'y=1')
  click('Add expected truth row')
  await nextTick()
  assert.equal(button('Publish saved assignment').props.disabled, true)
  dispatch(view.find('select', 'aria-label', 'Assignment feedback policy'), 'onChange', 'detailed')
  click('Save assignment draft')
  await flushProjectView()
  assert.equal(author.phase, 'saved')
  assert.equal(view.find('select', 'aria-label', 'Assignment feedback policy').props.value, 'detailed')
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0].definition.schema_version, '3.0')
  assert.equal(bodies[0].definition.title, 'AND lesson')
  assert.deepEqual(bodies[0].definition.reference_design_graph, projection())
  assert.deepEqual(bodies[0].definition.expected_behavior?.truth_table, [{ inputs: { x: 0 }, outputs: { y: 1 } }])
  assert.equal(native.nativeDocumentId.value, 'schematic')
  assert.equal(native.savedCircuit.value?.revision, 3)
})

test('account switches clear unfinished private form fields before a new instructor starts a draft', async context => {
  const { author, mount } = setup(context, 'teacher-one', 'INSTRUCTOR', async url =>
    String(url).startsWith(documentsPath) ? assignmentPage() : Response.json([]))
  const { view, input, click } = mount()
  await flushProjectView()
  click('New assignment draft')
  await nextTick()
  input('Truth row outputs', 'secret=1')
  input('Endpoint target', 'PRIVATE.OUT')
  await nextTick()
  author.setScope('teacher-two', 'INSTRUCTOR')
  await flushProjectView()
  click('New assignment draft')
  await nextTick()
  assert.equal(view.find('input', 'aria-label', 'Truth row outputs').props.value, '')
  assert.equal(view.find('input', 'aria-label', 'Endpoint target').props.value, '')
})

test('unapplied canonical JSON is preserved until assignment replacement is confirmed', async context => {
  const first = authoringDocument('a', 'First'), second = authoringDocument('b', 'Second')
  const { author, mount } = setup(context, 'teacher', 'INSTRUCTOR', async url => {
    const path = String(url)
    if (path === publishedPath) return Response.json([])
    if (path === documentsPath + '/a') return Response.json(first)
    if (path === documentsPath + '/b') return Response.json(second)
    assert.match(path, /^\/api\/v3\/assignment-documents\?/)
    return assignmentPage([first, second])
  })
  assert.equal(await author.openDocument('a'), true)
  const { view, click, button } = mount()
  await flushProjectView()
  const editor = () => view.find('textarea', 'aria-label', 'Assignment definition JSON')
  const text = '{ "unapplied":"Keep these exact edits" }'
  dispatch(editor(), 'onInput', text)
  await nextTick()
  click('Edit assignment Second')
  await flushProjectView()
  assert.equal(author.binding?.assignment_id, 'a')
  assert.equal(button('Save assignment draft').props.disabled, true)
  click('Keep assignment changes')
  await nextTick()
  assert.equal(editor().props.value, text)
  click('Edit assignment Second')
  await nextTick()
  click('Replace assignment draft')
  await flushProjectView()
  assert.equal(author.binding?.assignment_id, 'b')
  assert.equal(JSON.parse(String(editor().props.value)).schema_version, '3.0')
  assert.equal(JSON.parse(String(editor().props.value)).title, 'Second')
})
