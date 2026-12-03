import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, reactive } from 'vue'
import { loadSfc, mountSfc, dispatch, type HostNode } from '../helpers/vueSfc'
import { useUiStore } from '../../src/stores/workbench/ui'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { executeFileCommand } from '../../src/components/workbench/chrome/fileCommands'
import { nativeTarget, projection } from '../application/nativeProjectFixtures'

const Header = await loadSfc('components/workbench/chrome/AppTitleBar.vue')

function setup(context: TestContext) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const keyboard = new EventTarget()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: keyboard })
  const pinia = createPinia()
  setActivePinia(pinia)
  const ui = useUiStore(), native = useNativeWorkbench()
  const calls: string[] = []
  const panel = reactive({
    projectName: 'Native lab', documentId: 'schematic',
    dirty: false, busy: false, canSave: false, canExport: true, canImport: true,
    canUndo: true, canRedo: false,
    newProject: () => calls.push('new'), openProjectForm: () => calls.push('open'),
    saveDocument: () => calls.push('save'), importProjection: () => calls.push('import'),
    exportPackage: () => calls.push('export-package'), restorePackage: () => calls.push('restore-package'),
    undoEdit: () => calls.push('undo'), redoEdit: () => calls.push('redo'),
  })
  const view = mountSfc(Header, pinia, { nativePanel: panel }, node => {
    Object.assign(node, { focus() {}, close() {}, showModal() {} })
  })
  context.after(() => {
    view.app.unmount()
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const key = (key: string, shiftKey = false) => keyboard.dispatchEvent(
    Object.assign(new Event('keydown', { cancelable: true }), { ctrlKey: true, key, shiftKey }),
  )
  return { view, panel, native, ui, calls, key }
}

test('header tabs use manual keyboard activation without changing the native document or invoking history', async context => {
  const { view, ui, native, calls } = setup(context)
  const schematic = { kind: 'schematic' as const, sheets: [], symbols: [], points: [], wires: [] }
  native.setSchematic('schematic', schematic)
  native.selectReferenceSource(Symbol(), nativeTarget)
  native.selectSavedCircuit({ documentId: 'd1', revision: 7, graph: projection() })
  const component = view.find('button', 'id', 'workbench-tab-component')
  const run = view.find('button', 'id', 'workbench-tab-run')
  assert.equal(component.props.role, 'tab')
  assert.equal(component.props['aria-controls'], 'workbench-panel-component')
  assert.equal(run.props.role, 'tab')
  assert.equal(run.props['aria-controls'], 'workbench-panel-run')
  assert.equal(component.props['aria-selected'], true)
  assert.equal(run.props['aria-selected'], false)

  const focused: string[] = []
  const onKeydown = component.props.onKeydown as (event: unknown) => void
  onKeydown({
    key: 'ArrowRight', preventDefault() {}, stopPropagation() {},
    currentTarget: { parentElement: { querySelector: (selector: string) => ({ focus() { focused.push(selector) } }) } },
  })
  await nextTick()
  assert.deepEqual(focused, ['#workbench-tab-run'])
  assert.equal(ui.activeRibbonTab, 'component')
  assert.equal(run.props.tabindex, 0)
  ui.componentToolbarCollapsed = true
  dispatch(run, 'onClick')
  await nextTick()
  assert.equal(ui.activeRibbonTab, 'run')
  assert.equal(ui.componentToolbarCollapsed, false)
  assert.equal(component.props['aria-selected'], false)
  assert.equal(run.props['aria-selected'], true)
  assert.equal(native.nativeSchematic.value, schematic)
  assert.equal(native.nativeDocumentId.value, 'schematic')
  assert.equal(native.savedCircuit.value?.revision, 7)
  assert.deepEqual(calls, [])

  assert.equal(view.find('button', 'id', 'workbench-file-trigger'), undefined)
  const file = view.find('button', 'id', 'workbench-tab-file')
  assert.equal(file.props.role, 'tab')
  assert.equal(file.props['aria-controls'], 'workbench-panel-file')
})

test('header file shortcuts and quick actions dispatch through native Project Manager availability', async context => {
  const { view, panel, calls, key } = setup(context)
  const button = (label: string) => view.find('button', 'aria-label', label)
  const save = button('Save native document')
  assert.equal(save.props.disabled, true)
  key('s')
  assert.deepEqual(calls, [])

  dispatch(button('Browse project files'), 'onClick')
  assert.deepEqual(calls, ['open'])
  key('o')
  key('n')
  key('z')
  key('z', true)
  assert.deepEqual(calls, ['open', 'open', 'new', 'undo'])

  panel.dirty = true
  panel.canSave = true
  panel.canUndo = false
  await nextTick()
  key('n')
  key('z')
  assert.deepEqual(calls, ['open', 'open', 'new', 'undo'])
  assert.equal(save.props.disabled, false)
  assert.ok(view.all().some(node => node.props['aria-label'] === 'Unsaved changes'))
  dispatch(save, 'onClick')
  key('s')
  assert.deepEqual(calls, ['open', 'open', 'new', 'undo', 'save', 'save'])
})

test('the command palette routes projection import and package exchange to native commands', async context => {
  const { view, panel, calls, key } = setup(context)
  const labelOf = (node: HostNode): string => [node.text, ...node.children.filter(child => child.tag !== '#comment').map(labelOf)].join(' ').trim()
  const paletteCommand = async (label: string) => {
    key('q')
    await nextTick()
    const command = view.all().find(node => node.tag === 'button' && labelOf(node) === label)
    assert.ok(command, label + ' is present in the command palette. Visible labels ' +
      view.all().filter(node => node.tag === 'button').map(labelOf).filter(Boolean).join(', '))
    return command
  }
  dispatch(await paletteCommand('Import Projection'), 'onClick')
  dispatch(await paletteCommand('Export Project Package'), 'onClick')
  dispatch(await paletteCommand('Restore Project Package'), 'onClick')
  panel.canExport = false
  const disabled = await paletteCommand('Export Project Package')
  assert.equal(disabled.props.disabled, true)
  dispatch(disabled, 'onClick')
  assert.deepEqual(calls, ['import', 'export-package', 'restore-package'])
})

test('the File executor guards unlisted and disabled actions', () => {
  const calls: string[] = []
  const items = [
    { id: 'save' as const, label: 'Save', disabled: true },
    { id: 'open' as const, label: 'Open Project', disabled: false },
  ]
  assert.equal(executeFileCommand(items, 'save', id => calls.push(id)), false)
  assert.equal(executeFileCommand(items, 'export', id => calls.push(id)), false)
  assert.equal(executeFileCommand(items, 'open', id => calls.push(id)), true)
  assert.deepEqual(calls, ['open'])
})
