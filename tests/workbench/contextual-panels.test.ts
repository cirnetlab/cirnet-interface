import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { Vector3 } from 'three'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import type { DesignEdit, NativeAssembly } from '../../src/components/workbench/execution/nativeDesign'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import { dispatch, loadSfc, mountSfc, type HostNode } from '../helpers/vueSfc'
import { deferred } from '../helpers/capture'
import { mockBrowserFetch, nativeTarget, projection } from '../application/nativeProjectFixtures'

test('native Inspector shows the active drawing and validation while the footer keeps inventory out', async context => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const native = useNativeWorkbench()
  native.setSchematic('drawing-main', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })
  const inspector = mountSfc(await loadSfc('components/editor/InspectorWindow.vue'), pinia)
  const footer = mountSfc(await loadSfc('components/workbench/execution/SimulationStatusBar.vue'), pinia)
  context.after(() => { inspector.app.unmount(); footer.app.unmount() })
  assert.match(inspector.text(), /Document drawing-main/)
  assert.match(inspector.text(), /Validate native projection/)
  assert.doesNotMatch(footer.text(), /Components|Wires|drawing-main/)
  assert.equal(footer.all().some(node => node.props.class === 'count-status'), false)
  native.setSchematic('drawing-secondary', undefined)
  await nextTick()
  assert.match(inspector.text(), /Document drawing-secondary/)
  assert.doesNotMatch(inspector.text(), /drawing-main/)
})

test('changing the committed native revision fences delayed Inspector validation feedback', async context => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const native = useNativeWorkbench(), owner = Symbol()
  const next = { ...nativeTarget, documentRevision: 'd'.repeat(64) }
  const requested = deferred<AbortSignal>(), response = deferred<Response>()
  const graphs: unknown[] = []
  mockBrowserFetch(context, async (url, options) => {
    const path = String(url), body = JSON.parse(String(options?.body))
    if (path === 'http://127.0.0.1:18173/project') {
      const target = body.document_revision === nativeTarget.documentRevision ? nativeTarget : next
      return Response.json({ graph: JSON.stringify(projection(target)) })
    }
    assert.equal(path, '/api/v3/circuits/validate')
    graphs.push(body)
    if (graphs.length === 1) {
      requested.resolve(options!.signal!)
      return response.promise
    }
    return Response.json({ valid: true, code: 'VALID', message: 'New projection validated' })
  })
  native.selectReferenceSource(owner, nativeTarget)
  const inspector = mountSfc(await loadSfc('components/editor/InspectorWindow.vue'), pinia)
  context.after(() => inspector.app.unmount())
  const validate = () => {
    const button = inspector.all().find(node => node.tag === 'button' && node.text.trim() === 'Validate native projection')
    assert.ok(button)
    return (button.props.onClick as () => Promise<void>)()
  }
  const pending = validate()
  const signal = await requested.promise
  native.selectReferenceSource(owner, next)
  await nextTick()
  const aborted = signal.aborted
  response.resolve(Response.json({ valid: true, code: 'VALID', message: 'Old projection validated' }))
  await pending
  await nextTick()
  assert.equal(aborted, true)
  assert.doesNotMatch(inspector.text(), /The committed native projection is valid|Request cancelled/)
  await validate()
  await nextTick()
  assert.match(inspector.text(), /The committed native projection is valid/)
  assert.deepEqual(graphs, [projection(), projection(next)])
})

test('native assembly selection feeds placement actions and survives switching wire tools', async context => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  // The placement selector remains available when the browser cannot create a WebGL renderer.
  Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() })
  const pinia = createPinia()
  setActivePinia(pinia)
  const workspace = useWorkspaceStore()
  const design: NativeAssembly = { kind: 'assembly', placements: [
    { id: 'instance-a', name: 'Timer', position: [1, 2, 3], movable: true,
      local_pose: { translation_mm: [1, 2, 3], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] } },
    { id: 'instance-b', name: 'Gate', position: [4, 5, 6], movable: true,
      local_pose: { translation_mm: [4, 5, 6], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] } },
  ] }
  const commands: DesignEdit[] = []
  const listeners = new WeakMap<HostNode, () => void>()
  const view = mountSfc(await loadSfc('components/workbench/execution/NativeAssemblyEditor.vue'), pinia, {
    design, disabled: false, schematics: [], wiringSchematic: 'drawing',
    onEdit: (edit: DesignEdit) => commands.push(edit),
  }, node => {
    Object.assign(node, { addEventListener(type: string, listener: () => void) {
      if (type === 'change') listeners.set(node, listener)
    } })
  })
  context.after(() => {
    view.app.unmount()
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const select = view.find('select', 'aria-label', 'Assembly placement')
  const choose = async (value: string) => {
    Object.assign(select, { options: [{ value, selected: true }] })
    listeners.get(select)!()
    dispatch(select, 'onChange', value)
    await nextTick()
  }
  const wirePanel = () => view.find('section', 'aria-label', 'Jumper wire options')
  await choose('instance-a')
  assert.match(view.text(), /Position \(mm\) 1, 2, 3/)
  assert.equal(wirePanel(), undefined)
  workspace.setTool('wire')
  await nextTick()
  assert.ok(wirePanel())
  assert.match(view.text(), /Select a board contact or port/)
  assert.match(view.text(), /Position \(mm\) 1, 2, 3/)
  workspace.setTool('select')
  await nextTick()
  assert.equal(wirePanel(), undefined)
  assert.match(view.text(), /Position \(mm\) 1, 2, 3/)

  await choose('instance-b')
  assert.match(view.text(), /Position \(mm\) 4, 5, 6/)
  const translate = view.all().find(node => node.tag === 'button' && node.text === '+X')!
  dispatch(translate, 'onClick')
  assert.deepEqual(commands, [{ kind: 'move_instance', instance: 'instance-b', delta_mm: [1, 0, 0] }])
  assert.deepEqual(design.placements[1].position, [4, 5, 6])
})

test('the jumper options keep their contextual layout beside the native assembly controls', async () => {
  const [css, wire] = await Promise.all([
    readFile('src/style.css', 'utf8'),
    readFile('src/components/workbench/wires/WireOptions.vue', 'utf8'),
  ])
  assert.match(css, /\.contextual-panel/)
  assert.ok(css.includes('top: calc(var(--drawer-top) + 20px)'))
  assert.ok(css.includes('right: 20px'))
  assert.ok(css.includes('width: min(300px, calc(100% - var(--drawer-left) - 40px))'))
  assert.match(wire, /class="wire-options contextual-panel/)
})

test('contextual panel bounds leave the native assembly gizmo anchored to its placement', () => {
  const manager = createSceneManager({
    renderer: { setSize() {}, render() {}, dispose() {} }, requestFrame: () => 1, cancelFrame() {},
  })
  try {
    manager.resize(1000, 700)
    manager.showAssemblyPlacements([{ id: 'native-clock', position: [0, 0, 0], type: 'CLOCK' }], ['native-clock'])
    manager.setAssemblyGizmo('native-clock')
    const origin = manager.gizmoOrigin()!.clone()
    const p = manager.project(manager.gizmoHandlePosition('xz')!)
    const grip = manager.gizmoHandlePosition('rotate-y')!.clone()
    manager.setGizmoObstacles([{ left: p.x - 65, top: p.y - 60, right: p.x + 65, bottom: p.y + 60 }])
    const shifted = manager.project(manager.gizmoHandlePosition('xz')!)
    assert.ok(Math.hypot(shifted.x - p.x, shifted.y - p.y) < 0.001)
    assert.ok(manager.gizmoHandlePosition('rotate-y')!.distanceTo(grip) < 0.001)
    assert.ok(manager.gizmoOrigin()!.distanceTo(origin) < 0.001)
    assert.ok(origin.distanceTo(new Vector3(0, 0, 0)) < 0.001)
  } finally {
    manager.dispose()
  }
})
