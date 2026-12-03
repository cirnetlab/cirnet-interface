import { beforeEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { readFile } from 'node:fs/promises'
import { createMemoryHistory, createRouter } from 'vue-router'
import { workspaceRoutes } from '../../src/router/routes'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import type { DesignEdit } from '../../src/components/workbench/execution/nativeDesign'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import { useUiStore } from '../../src/stores/workbench/ui'
import { loadSfc, dispatch } from '../helpers/vueSfc'
import { deferred } from '../helpers/capture'
import { mockBrowserFetch, nativeTarget, projection } from '../application/nativeProjectFixtures'
import { flushProjectView, mountProjectView } from '../application/nativeRecoveryFixtures'

beforeEach(() => setActivePinia(createPinia()))

test('drawer safe areas follow panel targets without changing the Three.js viewport', () => {
  const ui = useUiStore(), viewport = ui.viewport
  const insets = () => ui.drawerInsets
  assert.deepEqual(insets(), { left: 66, top: 96 })
  ui.toggleComponentToolbar(); assert.deepEqual(insets(), { left: 66, top: 0 })
  ui.toggleToolsSidebar(); assert.deepEqual(insets(), { left: 0, top: 0 })
  ui.setWorkbenchSize(320, 300)
  ui.toggleComponentToolbar(); ui.toggleToolsSidebar()
  assert.deepEqual(insets(), { left: 54, top: 96 })
  assert.equal(ui.viewport, viewport, 'drawer layout is independent of the canvas viewport')
})

test('floating windows stay out of open drawers and keep their position when drawers close', () => {
  const ui = useUiStore()
  ui.setViewport(1200, 700); ui.setWorkbenchSize(1200, 700); ui.openWindow('oscilloscope')
  const window = ui.windows[0], viewport = ui.viewport
  assert.ok(window.x >= 66 && window.y >= 96, 'open drawers must not obscure the instrument header')
  const position = [window.x, window.y]
  ui.toggleComponentToolbar(); ui.toggleToolsSidebar()
  assert.deepEqual([window.x, window.y], position, 'closing an overlay does not move the instrument')
  ui.moveWindow('oscilloscope', 0, 0)
  ui.toggleComponentToolbar(); ui.toggleToolsSidebar()
  assert.ok(window.x >= 66 && window.y >= 96)
  assert.ok(window.x + window.width <= 1200 && window.y + window.height <= 700)
  assert.equal(ui.viewport, viewport)
})

test('reopening responsive drawers bounds windows without changing the canvas viewport', () => {
  const ui = useUiStore(), viewport = ui.viewport
  ui.toggleComponentToolbar(); ui.toggleToolsSidebar()
  ui.setWorkbenchSize(560, 300); ui.openWindow('oscilloscope')
  ui.moveWindow('oscilloscope', 0, 0)
  ui.toggleToolsSidebar(); ui.toggleComponentToolbar()
  assert.equal(ui.windows[0].x, 54 + 38); assert.equal(ui.windows[0].y, 96)
  ui.setWorkbenchSize(561, 300)
  assert.equal(ui.windows[0].x, 66 + 38); assert.equal(ui.windows[0].y, 96)
  const position = [ui.windows[0].x, ui.windows[0].y]
  for (let i = 0; i < 20; i++) { ui.toggleToolsSidebar(); ui.toggleComponentToolbar() }
  assert.deepEqual([ui.windows[0].x, ui.windows[0].y], position)
  assert.equal(ui.viewport, viewport)
})

test('duplicate layout notifications retain viewport identities and floating-window bounds', () => {
  const ui = useUiStore()
  ui.setViewport(900.5, 500.25); ui.setWorkbenchSize(1000.5, 700.25); ui.openWindow('oscilloscope')
  const viewport = ui.viewport, layout = ui.workbenchSize, window = ui.windows[0], bounds = { ...window }
  for (let i = 0; i < 20; i++) { ui.setViewport(900.5, 500.25); ui.setWorkbenchSize(1000.5, 700.25) }
  assert.equal(ui.viewport, viewport, 'duplicate viewport callbacks must not invalidate Pinia consumers')
  assert.equal(ui.workbenchSize, layout)
  assert.deepEqual({ ...window }, bounds)
  ui.setViewport(NaN, 500); ui.setViewport(900, Infinity)
  assert.equal(ui.viewport, viewport, 'invalid dimensions must leave the current layout usable')
  ui.setViewport(320, 200)
  assert.notEqual(ui.viewport, viewport)
  assert.ok(window.x + window.width <= 320 && window.y + window.height <= 200)
})
test('root and resource addresses remain navigable while obsolete redirects are retired', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: workspaceRoutes })
  await router.push('/')
  assert.equal(router.currentRoute.value.name, 'SingleWorkspace')
  for (const path of ['/dashboard', '/laboratory', '/circuits', '/stations', '/experiments', '/settings']) {
    await router.push(path)
    assert.equal(router.currentRoute.value.path, path)
    assert.equal(router.currentRoute.value.name, 'UnknownWorkspace')
  }
  await router.push('/projects/p1/circuits/d1')
  assert.equal(router.currentRoute.value.name,'ProjectCircuit')
  assert.deepEqual(router.currentRoute.value.params,{projectId:'p1',documentId:'d1'})
  await router.push('/obsolete/deep')
  assert.equal(router.currentRoute.value.name,'UnknownWorkspace')
  assert.equal(router.currentRoute.value.path,'/obsolete/deep')
})

test('tools have one shared active state and preview is independent of circuit identity', () => {
  const workspace = useWorkspaceStore()
  for (const tool of ['select', 'wire', 'move', 'rotate'] as const) {
    workspace.setTool(tool)
    assert.equal(workspace.tool, tool)
  }
  workspace.preview('74HC08')
  assert.equal(workspace.previewType, '74HC08')
  assert.equal(workspace.selectedModuleId, null)
  workspace.setZoom(999)
  assert.equal(workspace.requestedZoom, 999)
  assert.equal(workspace.zoom, 100, 'intent does not speculate about camera readback')
  workspace.setZoom(2000); assert.equal(workspace.requestedZoom, 1000)
  workspace.setZoom(1); assert.equal(workspace.requestedZoom, 50)
})

test('component collapse closes the palette and restores an independent, closed toolbar', () => {
  const ui = useUiStore()
  assert.equal(ui.componentToolbarCollapsed, false)
  assert.equal(ui.toolsSidebarCollapsed, false)
  ui.toggleRibbon('passive')
  assert.equal(ui.activeRibbonGroup, 'passive')
  ui.toggleComponentToolbar()
  assert.equal(ui.componentToolbarCollapsed, true)
  assert.equal(ui.activeRibbonGroup, null)
  assert.equal(ui.toolsSidebarCollapsed, false)
  ui.toggleRibbon('structure')
  assert.equal(ui.activeRibbonGroup, null)
  ui.toggleToolsSidebar()
  ui.toggleComponentToolbar()
  assert.equal(ui.componentToolbarCollapsed, false)
  assert.equal(ui.toolsSidebarCollapsed, true)
  assert.equal(ui.activeRibbonGroup, null)
  ui.toggleRibbon('structure')
  assert.equal(ui.activeRibbonGroup, 'structure')
  ui.toggleToolsSidebar()
  assert.equal(ui.activeRibbonGroup, 'structure')
})

test('collapsing either toolbar preserves native selection, editing mode and command ownership', () => {
  const ui = useUiStore(), workspace = useWorkspaceStore(), native = useNativeWorkbench()
  const schematic = { kind: 'schematic' as const, sheets: [], symbols: [], points: [], wires: [] }
  const edits: DesignEdit[] = []
  native.setSchematic('drawing', schematic, edit => edits.push(edit))
  native.selectSavedCircuit({ documentId: 'remote-circuit', revision: 6, graph: projection() })
  ui.selectEditor('schematic')
  workspace.setTool('wire')
  workspace.selectModule('U1')
  workspace.setZoom(125)
  const tools = JSON.stringify(workspace.$state)
  for (let i = 0; i < 2; i++) {
    ui.toggleToolsSidebar()
    ui.toggleComponentToolbar()
    assert.equal(native.nativeSchematic.value, schematic)
    assert.equal(native.nativeDocumentId.value, 'drawing')
    assert.equal(native.savedCircuit.value?.revision, 6)
    assert.equal(ui.activeEditor, 'schematic')
    assert.equal(JSON.stringify(workspace.$state), tools)
  }
  assert.deepEqual(edits, [])
  const edit: DesignEdit = { kind: 'set_initial_input', instance: 'U1', pin: 'A', value: 'high' }
  native.applySchematicEdit(edit)
  assert.deepEqual(edits, [edit])
})

test('drawer sizes are fixed across collapse and follow only the tools responsive breakpoint', () => {
  const ui = useUiStore()
  for (const [width, expected] of [[1200, 66], [561, 66], [560, 54], [320, 54], [1200, 66]]) {
    ui.setWorkbenchSize(width, 300)
    assert.equal(ui.toolsOverlayWidth, expected)
    assert.equal(ui.componentOverlayHeight, 96)
    ui.toggleComponentToolbar(); ui.toggleToolsSidebar()
    assert.deepEqual(ui.drawerInsets, { left: 0, top: 0 })
    assert.equal(ui.toolsOverlayWidth, expected, 'the mounted drawer retains its fixed size while hidden')
    assert.equal(ui.componentOverlayHeight, 96)
    ui.toggleComponentToolbar(); ui.toggleToolsSidebar()
    assert.deepEqual(ui.drawerInsets, { left: expected, top: 96 })
  }
})

test('floating windows are unique, reusable and reordered when focused', () => {
  const ui = useUiStore()
  ui.setViewport(1100, 600)
  ui.openWindow('oscilloscope')
  ui.openWindow('generator')
  ui.openWindow('oscilloscope')
  assert.equal(ui.windows.length, 2)
  assert.ok(ui.windows[0].z > ui.windows[1].z)
  ui.closeWindow('oscilloscope')
  assert.equal(ui.windows[0].open, false)
  ui.openWindow('oscilloscope')
  assert.equal(ui.windows[0].open, true)
  assert.equal(ui.windows.length, 2)
})

test('new floating windows use free space and retain their position when reactivated', () => {
  const ui = useUiStore(createPinia())
  ui.setViewport(1900, 900)
  ui.openWindow('projects')
  ui.openWindow('assignments')
  const project = ui.windows[0]!, assignment = ui.windows[1]!
  const disjoint = project.x + project.width <= assignment.x || assignment.x + assignment.width <= project.x
    || project.y + project.height <= assignment.y || assignment.y + assignment.height <= project.y
  assert.ok(disjoint, 'two Lab windows fit without covering each other')
  const position = [project.x, project.y]
  ui.openWindow('projects')
  assert.deepEqual([project.x, project.y], position)
  assert.ok(project.z > assignment.z)
})

test('drag and viewport shrink keep every window and its controls inside the workspace', () => {
  const ui = useUiStore()
  ui.setViewport(1200, 700)
  ui.openWindow('oscilloscope')
  ui.moveWindow('oscilloscope', 9999, -500)
  const window = ui.windows[0]
  assert.equal(window.y, ui.drawerInsets.top)
  assert.ok(window.x + window.width <= 1200)
  ui.setViewport(320, 220)
  assert.ok(window.x >= 0 && window.y >= 0)
  assert.ok(window.x + window.width <= 320)
  assert.ok(window.y + window.height <= 220)
  ui.setViewport(1200, 700)
  assert.ok(window.width > 320)
})

test('explicit window reactivation has a focus signal even when already on top', () => {
  const ui = useUiStore()
  ui.openWindow('component-info')
  const activation = ui.windows[0].activation
  ui.openWindow('component-info')
  assert.ok(ui.windows[0].activation > activation)
  const reactivated = ui.windows[0].activation
  ui.focusWindow('component-info')
  assert.equal(ui.windows[0].activation, reactivated)
})

function setAuthoredInput(contents: string, value: string) {
  const document = JSON.parse(contents)
  document.payload.initial_inputs[0].value = value
  return JSON.stringify(document)
}

async function mountNativeProject(context: TestContext, replacement?: (action: string, id?: string) => Response) {
  const fixture = await readFile('e2e/lab/fixtures/native-and/schematic.cirsch', 'utf8')
  const alternate = JSON.stringify({ ...JSON.parse(fixture), id: 'alternate' })
  const documents = new Map([['schematic', fixture], ['alternate', alternate]])
  const operations: Record<string, unknown>[] = []
  const revisions = new Map([['schematic', 1], ['alternate', 1]])
  let generation = 1
  const viewDesign = { kind: 'schematic' as const, sheets: [{ id: 'main', name: 'Main' }], symbols: [], points: [], wires: [] }
  const resources = () => Object.fromEntries([...revisions].map(([id, revision]) => [id, 'native-' + id + '-' + revision]))
  const basis = (id: string) => ({
    manifest_revision: 'manifest-' + generation, document_revision: resources()[id], resource_revisions: resources(),
  })
  const summary = () => ({
    project_id: 'local-project', name: 'Native project', manifest_revision: 'manifest-' + generation,
    documents: [...documents.keys()].map(id => ({ id, kind: 'schematic', title: id, links: [] })),
  })
  const snapshot = (id: string) => ({ ...basis(id), contents: documents.get(id), design: viewDesign })
  function commit(id: string, bytes: string) {
    documents.set(id, bytes)
    revisions.set(id, revisions.get(id)! + 1)
    generation++
  }
  mockBrowserFetch(context, async (url, options) => {
    assert.equal(String(url), 'http://127.0.0.1:18173/project')
    const request = JSON.parse(String(options?.body))
    operations.push(request)
    if (replacement && new Headers(options?.headers).get('authorization') === 'Bearer ' + 'd'.repeat(64)) {
      return replacement(request.action, request.id)
    }
    if (request.action === 'open') return Response.json(summary())
    if (request.action === 'read') {
      assert.ok(documents.has(request.id))
      return Response.json(snapshot(request.id))
    }
    if (request.action === 'edit_design') {
      assert.deepEqual(request.basis, basis(request.id))
      assert.equal(request.edit.kind, 'set_initial_input')
      commit(request.id, setAuthoredInput(documents.get(request.id)!, request.edit.value))
      return Response.json({ project: summary(), document: snapshot(request.id) })
    }
    if (request.action === 'save') {
      assert.deepEqual(request, { action: 'save', id: request.id, ...basis(request.id), contents: request.contents })
      commit(request.id, request.contents)
      return Response.json(summary())
    }
    if (request.action === 'import_projection') {
      const { schematic, graph } = request
      assert.equal(request.manifest_revision, basis(schematic).manifest_revision)
      assert.equal(request.document_revision, basis(schematic).document_revision)
      if (graph === JSON.stringify(projection())) {
        commit(schematic, setAuthoredInput(documents.get(schematic)!, 'low'))
        return Response.json(summary())
      }
      return Response.json({ code: 'INVALID_PROJECTION', message: 'Invalid native projection.' }, { status: 422 })
    }
    throw new Error('Unexpected native project request')
  })
  const pinia = createPinia()
  setActivePinia(pinia)
  const native = useNativeWorkbench()
  const panel = await loadSfc('components/workbench/execution/NativeProjectPanel.vue')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'Document')
  const originalShadowRoot = Object.getOwnPropertyDescriptor(globalThis, 'ShadowRoot')
  Object.defineProperties(globalThis, {
    Document: { configurable: true, value: class Document {} },
    ShadowRoot: { configurable: true, value: class ShadowRoot {} },
  })
  const view = mountProjectView(panel, pinia, { locked: false, main: true })
  context.after(() => {
    view.app.unmount()
    if (originalDocument) Object.defineProperty(globalThis, 'Document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'Document')
    if (originalShadowRoot) Object.defineProperty(globalThis, 'ShadowRoot', originalShadowRoot)
    else Reflect.deleteProperty(globalThis, 'ShadowRoot')
  })
  const click = async (label: string) => {
    const button = view.button(label)
    assert.ok(button)
    assert.equal(Boolean(button.props.disabled), false)
    dispatch(button, 'onClick')
    await flushProjectView()
  }
  const choose = async (id: string) => {
    dispatch(view.find('select', 'aria-label', 'Native document'), 'onChange', id)
    await flushProjectView()
  }
  view.input(view.find('input', 'type', 'password'), nativeTarget.token)
  await click('Open native project')
  await choose('schematic')
  return { documents, operations, fixture, alternate, native, view, click, choose }
}

test('replacement promotes its credential only after initialization and document load succeed', async context => {
  const replacementBytes = '{"replacement":true}'
  const opened = { project_id: 'replacement', name: 'Replacement project', manifest_revision: 'before',
    documents: [], standard_library_available: true }
  const initialized = { ...opened, manifest_revision: 'after',
    documents: [{ id: 'schematic', kind: 'schematic', title: 'Schematic', links: [] }] }
  const stages: string[] = []
  let failure = 'initialize_standard'
  const { view, click, native, fixture } = await mountNativeProject(context, (action, id) => {
    stages.push(action)
    if (action === failure) return Response.json({ message: 'Replacement step failed.' }, { status: 422 })
    if (action === 'open') return Response.json(opened)
    if (action === 'initialize_standard') return Response.json(initialized)
    if (action === 'export_package') return Response.json({ file: 'replacement.cirpkg' })
    assert.equal(action, 'read')
    assert.equal(id, 'schematic')
    return Response.json({
      contents: replacementBytes, manifest_revision: 'after', document_revision: 'replacement-r1',
      resource_revisions: { schematic: 'replacement-r1' },
      design: { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] },
    })
  })
  const contents = () => Reflect.get(view.all().find(node => node.tag === 'textarea' && node.props.rows === '7')!, 'value')
  await click('Switch native project')
  view.input(view.find('input', 'type', 'password'), 'd'.repeat(64))
  await click('Open native project')
  assert.deepEqual(stages, ['open', 'initialize_standard'])
  assert.ok(view.text().includes('Replacement step failed.'))
  assert.equal(native.nativeDocumentId.value, 'schematic')

  failure = 'read'
  await click('Open native project')
  assert.deepEqual(stages.slice(-3), ['open', 'initialize_standard', 'read'])
  await click('Cancel open project')
  assert.equal(contents(), fixture)

  failure = ''
  await click('Switch native project')
  view.input(view.find('input', 'type', 'password'), 'd'.repeat(64))
  await click('Open native project')
  assert.deepEqual(stages.slice(-3), ['open', 'initialize_standard', 'read'])
  assert.equal(contents(), replacementBytes)
  assert.ok(view.text().includes('Replacement project'))
  await click('Export .cirpkg')
  assert.equal(stages.at(-1), 'export_package')
  assert.ok(view.text().includes('Exported replacement.cirpkg'))
})

test('native Undo and Redo commit independent revisions and a new native edit drops the redo branch', async context => {
  const { native, documents, operations, view, click, choose, fixture, alternate } = await mountNativeProject(context)
  const edit = async (value: 'high' | 'low') => {
    native.applySchematicEdit({ kind: 'set_initial_input', instance: 'P', pin: 'sense', value })
    await flushProjectView()
  }
  await edit('low')
  const changed = setAuthoredInput(fixture, 'low')
  assert.equal(documents.get('schematic'), changed)
  await click('Undo native edit')
  assert.equal(documents.get('schematic'), fixture)
  await click('Redo native edit')
  assert.equal(documents.get('schematic'), changed)
  await click('Undo native edit')
  await edit('low')
  assert.equal(view.button('Redo native edit')?.props.disabled, true)
  await choose('alternate')
  assert.equal(view.button('Undo native edit')?.props.disabled, true)
  assert.equal(native.nativeDocumentId.value, 'alternate')
  assert.equal(documents.get('alternate'), alternate)
  await choose('schematic')
  assert.equal(documents.get('schematic'), changed)
  assert.equal(operations.filter(request => request.action === 'edit_design').length, 2)
  assert.equal(operations.filter(request => request.action === 'save').length, 3)
})

test('native graphical history bounds the number of undoable project transactions', async context => {
  const { native, view, operations, fixture, documents, click } = await mountNativeProject(context)
  for (let index = 0; index < 10; index++) {
    native.applySchematicEdit({
      kind: 'set_initial_input', instance: 'P', pin: 'sense', value: index % 2 === 0 ? 'low' : 'high',
    })
    await flushProjectView()
  }
  assert.equal(operations.filter(request => request.action === 'edit_design').length, 10)
  for (let index = 0; index < 8; index++) await click('Undo native edit')
  assert.equal(view.button('Undo native edit')?.props.disabled, true)
  assert.equal(operations.filter(request => request.action === 'save').length, 8)
  assert.equal(documents.get('schematic'), setAuthoredInput(fixture, 'high'))
})

test('the native File command preserves the drawing when a projection is malformed or exceeds its size limit', async context => {
  const { documents, operations, view, fixture } = await mountNativeProject(context)
  const input = view.find('input', 'type', 'file')
  const change = input.props.onChange as (event: { target: { files: File[]; value: string } }) => void
  const upload = async (contents: string) => {
    change({ target: { files: [new File([contents], 'projection.json')], value: 'projection.json' } })
    await flushProjectView()
  }
  await upload(' '.repeat(2_000_001))
  assert.match(view.text(), /size limit/)
  assert.equal(operations.some(request => request.action === 'import_projection'), false)
  assert.equal(documents.get('schematic'), fixture)

  await upload('{')
  assert.match(view.text(), /Invalid native projection/)
  assert.equal(documents.get('schematic'), fixture)
  await upload(JSON.stringify(projection()))
  assert.match(view.text(), /Schematic updated from the projection/)
  assert.equal(documents.get('schematic'), setAuthoredInput(fixture, 'low'))
  assert.equal(operations.filter(request => request.action === 'import_projection').length, 2)
})

test('a newer native file selection wins while the previous file contents are still pending', async context => {
  const { documents, operations, view, fixture } = await mountNativeProject(context)
  const change = view.find('input', 'type', 'file').props.onChange as (event: unknown) => void
  const previous = deferred<string>()
  const older = { files: [{ size: 10, text: () => previous.promise }], value: 'older.json' }
  const graph = JSON.stringify(projection())
  const newer = { files: [{ size: graph.length, text: async () => graph }], value: 'newer.json' }
  change({ target: older })
  change({ target: newer })
  await flushProjectView()
  assert.equal(older.value, '')
  assert.equal(newer.value, '')
  const committed = operations.filter(request => request.action === 'import_projection')
  assert.equal(committed.length, 1)
  assert.equal(committed[0].graph, graph)
  assert.equal(documents.get('schematic'), setAuthoredInput(fixture, 'low'))
  previous.resolve('{')
  await flushProjectView()
  assert.equal(operations.filter(request => request.action === 'import_projection').length, 1)
  assert.match(view.text(), /Schematic updated from the projection/)
})

test('switching native drawings invalidates a pending projection read without writing either drawing', async context => {
  const { documents, operations, view, fixture, alternate, choose } = await mountNativeProject(context)
  const change = view.find('input', 'type', 'file').props.onChange as (event: unknown) => void
  const read = deferred<string>()
  change({ target: { files: [{ size: 100, text: () => read.promise }], value: 'pending.json' } })
  await choose('alternate')
  read.resolve(JSON.stringify(projection()))
  await flushProjectView()
  assert.equal(operations.some(request => request.action === 'import_projection'), false)
  assert.equal(documents.get('schematic'), fixture)
  assert.equal(documents.get('alternate'), alternate)
})
