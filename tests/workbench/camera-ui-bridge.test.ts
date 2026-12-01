import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick, shallowRef } from 'vue'
import type { Plugin } from 'esbuild'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import { useUiStore } from '../../src/stores/workbench/ui'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import type { NativeAssembly } from '../../src/components/workbench/execution/nativeDesign'
import { dispatch, loadSfc, mountSfc } from '../helpers/vueSfc'

interface ViewportCommands { zoomIn(): void; zoomOut(): void; fit(): void; focus(): void }

test('native assembly camera reads measurements without replaying intents and applies each footer command once', async context => {
  const globals = ['window', 'document', '__nativeCameraTest'] as const
  const saved = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) })
  context.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  const pinia = createPinia()
  setActivePinia(pinia)
  const workspace = useWorkspaceStore()
  useUiStore().selectEditor('3d')
  const events: string[] = []
  type Snapshot = { zoom: number; minZoom: number; maxZoom: number }
  let readback: (snapshot: Snapshot) => void = () => assert.fail('Scene navigation callback was not installed')
  let measuredZoom = 100
  const report = (zoom: number) => { measuredZoom = zoom; readback({ zoom, minZoom: 50, maxZoom: 1000 }) }
  const controller = {
    setZoom(zoom: number) { events.push('zoom:' + zoom); report(zoom) },
    zoomPercent: () => measuredZoom,
    fitCircuit() { events.push('fit-pose'); report(100); return true },
    showAssemblyPlacements() {}, setAssemblyGizmo() {}, syncAssemblyWires() {}, highlightAssemblyWires() {},
    clearWireDrawing() {}, clearWireDuplicate() {}, setWireDrawingActive() {}, suspend() {}, resize() {},
    dispose() { events.push('dispose') },
  }
  Object.defineProperty(globalThis, '__nativeCameraTest', { configurable: true, value: {
    createSceneManager(options: { onNavigationChange: typeof readback }) {
      readback = options.onNavigationChange
      return controller
    },
  } })
  const plugin: Plugin = { name: 'native-camera-boundaries', setup(build) {
    build.onResolve({ filter: /^three$/ }, args => args.importer.endsWith('NativeAssemblyEditor.vue')
      ? { path: 'renderer', namespace: 'test-scene' } : undefined)
    build.onResolve({ filter: /\/three\/scene\/SceneManager$|\/workbench\/frameTasks$/ },
      args => ({ path: args.path, namespace: 'test-scene' }))
    build.onLoad({ filter: /.*/, namespace: 'test-scene' }, args => {
      if (args.path === 'renderer') return { resolveDir: process.cwd(), contents:
        'export { Euler, Matrix4, Quaternion, Vector3 } from "three"; export class WebGLRenderer {setPixelRatio(){}}' }
      if (args.path.endsWith('/SceneManager')) return { contents:
        'export const createSceneManager=globalThis.__nativeCameraTest.createSceneManager' }
      return { contents: 'export function observeElementSize(el,resize){resize(1000,600);resize(1100,600);return {disconnect(){}}}' }
    })
  } }
  const Assembly = await loadSfc('components/workbench/execution/NativeAssemblyEditor.vue', [plugin])
  const Footer = await loadSfc('components/workbench/execution/SimulationStatusBar.vue')
  const design = shallowRef<NativeAssembly>({ kind: 'assembly', placements: [] })
  const viewport = shallowRef<ViewportCommands>()
  const host = defineComponent({ setup() {
    return () => [
      h(Assembly, { design: design.value, disabled: false, schematics: [], wiringSchematic: '',
        ref: (value: unknown) => { viewport.value = value as ViewportCommands | undefined } }),
      h(Footer, { viewport: viewport.value && { ...viewport.value, hasContent: true } }),
    ]
  } })
  workspace.setZoom(400)
  const view = mountSfc(host, pinia)
  let mounted = true
  context.after(() => { if (mounted) view.app.unmount() })
  await nextTick()
  assert.deepEqual(events, ['fit-pose'], 'initial framing runs once without replaying a previous zoom intent')
  events.length = 0

  workspace.toggleZoomArea()
  for (let index = 0; index < 100; index++) report(220.125 - index * .5)
  await nextTick()
  assert.equal(workspace.zoom, 170.625)
  assert.equal(workspace.zoomAreaActive, true)
  assert.deepEqual(events, [])

  dispatch(view.find('button', 'aria-label', 'Zoom In'), 'onClick')
  await nextTick()
  assert.deepEqual(events, ['zoom:180.625'])
  assert.equal(workspace.zoom, 180.625)
  assert.equal(workspace.zoomAreaActive, false)

  dispatch(view.find('button', 'aria-label', 'Zoom Out'), 'onClick')
  dispatch(view.find('button', 'aria-label', 'Zoom To View Entire Circuit'), 'onClick')
  await nextTick()
  assert.deepEqual(events, ['zoom:180.625', 'zoom:170.625', 'fit-pose'])
  assert.equal(workspace.zoom, 100)
  design.value = { kind: 'assembly', placements: [] }
  await nextTick()
  assert.equal(events.length, 3, 'a new committed assembly does not replay the earlier camera action')
  view.app.unmount()
  mounted = false
  assert.equal(events.at(-1), 'dispose')
})

test('the disposed native scene ignores later navigation requests', () => {
  let measured = 0, disposed = 0
  const scene = createSceneManager({
    renderer: { setSize() {}, render() {}, dispose() { disposed++ } },
    onNavigationChange: () => measured++, requestFrame: () => 1, cancelFrame() {},
  })
  scene.resize(900, 480)
  scene.setZoom(200)
  assert.ok(measured > 0)
  const current = measured
  scene.dispose()
  scene.resize(1000, 600)
  scene.setZoom(250)
  scene.fitCircuit()
  assert.equal(measured, current)
  assert.equal(disposed, 1)
})
