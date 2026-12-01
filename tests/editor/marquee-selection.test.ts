import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import { dispatch, loadSfc, mountSfc } from '../helpers/vueSfc'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import type { AssemblyEndpoint, AssemblyPlacementView } from '../../src/three/scene/AssemblyScene'
import { defaultWireVisual } from '../../src/wires/presentation/wireVisual'

function nativeScene(thickness?: number) {
  const manager = createSceneManager({
    renderer: { setSize() {}, render() {}, dispose() {} },
    requestFrame: () => 1,
    cancelFrame() {},
  })
  const placements: AssemblyPlacementView[] = [
    { id: 'A', type: 'CLOCK', position: [-40, 0, 0] },
    { id: 'B', type: 'LED', position: [40, 0, 0] },
  ]
  const wire = { source: 'A.OUT', destination: 'B.IN' }
  const endpoints = new Map<string, AssemblyEndpoint>([
    [wire.source, { kind: 'port', instance: 'A', port: 'OUT' }],
    [wire.destination, { kind: 'port', instance: 'B', port: 'IN' }],
  ])
  const connections = [{ ...wire, metadata: { wireVisual: { ...defaultWireVisual(), thickness } } }]
  manager.resize(1000, 700)
  manager.showAssemblyPlacements(placements, [])
  manager.syncAssemblyWires(endpoints, connections)
  manager.setGhost('CLOCK', { x: 0, y: 0, z: -2 })
  return { manager, placements, connections, wire }
}

test('one-pixel marquee selects the visible edge of a thick native wire at 200 percent', () => {
  const { manager, placements, connections, wire } = nativeScene(.2)
  try {
    manager.setZoom(200)
    const bytes = JSON.stringify({ placements, connections })
    const geometry = (manager.wires.children[0] as Mesh).geometry
    const distance = (segment: { start: { x: number; y: number; z: number }; end: { x: number; y: number; z: number } }) =>
      new Vector3(segment.start.x, segment.start.y, segment.start.z).distanceTo(new Vector3(segment.end.x, segment.end.y, segment.end.z))
    const segment = manager.wireRoute(wire)!.segments.filter(item => item.editable).sort((a, b) => distance(b) - distance(a))[0]
    const center = manager.project(new Vector3(segment.start.x, segment.start.y, segment.start.z)
      .lerp(new Vector3(segment.end.x, segment.end.y, segment.end.z), .5))
    const y = center.y + 8
    assert.equal(manager.pick(center.x, y)?.kind, 'wire')
    const result = manager.selectAssemblyInRect({ left: center.x - .5, right: center.x + .5, top: y - .5, bottom: y + .5 })
    assert.deepEqual(result.wires, [wire])
    assert.equal(JSON.stringify({ placements, connections }), bytes)
    assert.equal((manager.wires.children[0] as Mesh).geometry, geometry)
    assert.equal(result.moduleIds.includes('PLACE'), false)
  } finally { manager.dispose() }
})

test('marquee uses projected visible triangles instead of a rotated model bounding rectangle', async () => {
  const helper = await import('../../src/three/selection/ProjectedSelection')
  const camera = new PerspectiveCamera(45, 1, .1, 100); camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld()
  const root = new Group(), mesh = new Mesh(new BoxGeometry(4, .3, .3), new MeshBasicMaterial())
  root.add(mesh); root.rotation.z = Math.PI / 4; root.updateMatrixWorld(true)
  const rect = (left: number, top: number, right = left + 4, bottom = top + 4) => ({ left, top, right, bottom })
  assert.equal(helper.projectedObjectIntersectsRect(root, camera, 800, 800, rect(395, 395, 405, 405)), true)
  assert.equal(helper.projectedObjectIntersectsRect(root, camera, 800, 800, rect(500, 500)), false, 'empty corner of projected AABB is not component geometry')
  mesh.visible = false
  assert.equal(helper.projectedObjectIntersectsRect(root, camera, 800, 800, rect(395, 395, 405, 405)), false)
  mesh.geometry.dispose(); (mesh.material as MeshBasicMaterial).dispose()
})

test('projected geometry crosses a rectangle with outside vertices and excludes geometry behind the camera', async () => {
  const helper = await import('../../src/three/selection/ProjectedSelection')
  const camera = new PerspectiveCamera(45, 1, .1, 100); camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld()
  const rect = { left: 395, top: 395, right: 405, bottom: 405 }
  const mesh = new Mesh(new BoxGeometry(4, .1, .1), new MeshBasicMaterial())
  try {
    assert.equal(helper.projectedObjectIntersectsRect(mesh, camera, 800, 800, rect), true)
    mesh.position.y = 1
    assert.equal(helper.projectedObjectIntersectsRect(mesh, camera, 800, 800, rect), false)
    mesh.position.set(0, 0, 11)
    assert.equal(helper.projectedObjectIntersectsRect(mesh, camera, 800, 800, rect), false)
  } finally { mesh.geometry.dispose(); (mesh.material as MeshBasicMaterial).dispose() }
})

test('assembly marquee highlights committed models and wires with their original resources', () => {
  const { manager, placements, connections, wire } = nativeScene()
  try {
    const root = manager.scene.getObjectByName('native-assembly')!
    const bytes = JSON.stringify({ placements, connections })
    const models = [...root.children]
    const geometry = (manager.wires.children[0] as Mesh).geometry
    const result = manager.selectAssemblyInRect({ left: 0, top: 0, right: 1000, bottom: 700 })
    assert.deepEqual(result.moduleIds, ['A', 'B'])
    assert.deepEqual(result.wires, [wire])
    manager.showAssemblyPlacements(placements, result.moduleIds)
    manager.highlightAssemblyWires(undefined, result.wires)
    assert.ok(models.every(model => model.children.some(child => child.userData.isOutline)))
    assert.ok(manager.scene.getObjectByName('wire-tools')?.children.some(
      child => child.name.startsWith('wire-multi-outline:') && child.visible,
    ))
    assert.equal(JSON.stringify({ placements, connections }), bytes)
    assert.deepEqual(root.children, models)
    assert.equal((manager.wires.children[0] as Mesh).geometry, geometry)
    manager.showAssemblyPlacements(placements, ['A'])
    assert.equal(models[1].children.some(child => child.userData.isOutline), false)
  } finally { manager.dispose() }
})

test('marquee selection preserves zoom and reconciles single-selection state', () => {
  setActivePinia(createPinia())
  const workspace = useWorkspaceStore()
  const zoom = workspace.zoom
  const toggle = Reflect.get(workspace, 'toggleMarquee') as () => void
  const select = Reflect.get(workspace, 'setMarqueeSelection') as (value: { moduleIds: string[]; wires: { source: string; destination: string }[] }) => void
  assert.equal(typeof toggle, 'function', 'marquee mode must be independently activatable')
  toggle(); select({ moduleIds: ['A', 'B', 'A'], wires: [{ source: 'A.OUT', destination: 'B.IN' }] })
  assert.deepEqual(Reflect.get(workspace, 'selectedModuleIds'), ['A', 'B'])
  assert.equal(workspace.selectedModuleId, null); assert.equal(workspace.selectedWire, null)
  select({ moduleIds: ['A'], wires: [] }); assert.equal(workspace.selectedModuleId, 'A')
  workspace.cancelMarquee(); assert.deepEqual(workspace.selectedModuleIds, ['A']); assert.equal(workspace.selectedModuleId, 'A')
  select({ moduleIds: [], wires: [{ source: 'A.OUT', destination: 'B.IN' }] }); assert.deepEqual(workspace.selectedWire, { source: 'A.OUT', destination: 'B.IN' })
  workspace.selectModule('B'); assert.equal(Reflect.get(workspace, 'marqueeActive'), false); assert.deepEqual(Reflect.get(workspace, 'selectedModuleIds'), [])
  toggle(); select({ moduleIds: ['A', 'B'], wires: [] }); workspace.setTool('wire')
  assert.equal(Reflect.get(workspace, 'marqueeActive'), false); assert.deepEqual(Reflect.get(workspace, 'selectedModuleIds'), [])
  assert.equal(workspace.zoom, zoom)
})

test('Marquee Select sits between Zoom In and Fit and remains distinct from Zoom To Area', async () => {
  const pinia = createPinia(); setActivePinia(pinia)
  const workspace = useWorkspaceStore()
  const beforeDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => null } })
  const view = mountSfc(await loadSfc('components/workbench/execution/SimulationStatusBar.vue'), pinia, {
    viewport: { hasContent: true, focus() {}, fit() {}, zoomIn() {}, zoomOut() {} },
  })
  try {
    const labels = view.all().filter(node => node.tag === 'button').map(node => node.props['aria-label'])
    const index = labels.indexOf('Zoom In')
    assert.equal(labels[index + 1], 'Marquee Select'); assert.equal(labels[index + 2], 'Zoom To View Entire Circuit')
    const button = view.find('button', 'aria-label', 'Marquee Select')
    dispatch(button, 'onClick'); await nextTick()
    assert.equal(button.props['aria-pressed'], true); assert.equal(workspace.zoomAreaActive, false)
    dispatch(view.find('button', 'aria-label', 'Zoom To Area'), 'onClick'); await nextTick()
    assert.equal(workspace.zoomAreaActive, true); assert.equal(button.props['aria-pressed'], false)
  } finally { view.app.unmount(); if (beforeDocument) Object.defineProperty(globalThis, 'document', beforeDocument); else Reflect.deleteProperty(globalThis, 'document') }
})

test('projectedBreadboardEnclosedInRect checks containment of full 3D housing profile under camera and clipping', async () => {
  const { projectedBreadboardEnclosedInRect } = await import('../../src/three/selection/ProjectedSelection')
  const camera = new PerspectiveCamera(45, 1000 / 700, 0.1, 100)
  camera.position.set(0, 10, 0); camera.lookAt(0, 0, 0); camera.updateMatrixWorld()

  const boardGroup = new Group()
  // Outline representing a breadboard footprint in XZ [-2, 2] x [-1, 1]
  boardGroup.userData.selectionProfile = [
    [-2, -1], [2, -1], [2, 1], [-2, 1]
  ]
  boardGroup.userData.selectionHeight = 0.35
  boardGroup.position.set(0, 0, 0); boardGroup.updateMatrixWorld(true)

  // Full screen marquee encloses the whole breadboard
  assert.equal(projectedBreadboardEnclosedInRect(boardGroup, camera, 1000, 700, { left: 0, top: 0, right: 1000, bottom: 700 }), true)

  // Partial marquee covering only the center inner region fails containment
  assert.equal(projectedBreadboardEnclosedInRect(boardGroup, camera, 1000, 700, { left: 450, top: 300, right: 550, bottom: 400 }), false, 'inner partial rect must not contain full breadboard')

  // Marquee covering only left half fails containment
  assert.equal(projectedBreadboardEnclosedInRect(boardGroup, camera, 1000, 700, { left: 100, top: 100, right: 500, bottom: 600 }), false, 'partial rect missing right half must fail')

  // Breadboard behind the camera must not be selected
  boardGroup.position.set(0, 15, 0); boardGroup.updateMatrixWorld(true)
  assert.equal(projectedBreadboardEnclosedInRect(boardGroup, camera, 1000, 700, { left: 0, top: 0, right: 1000, bottom: 700 }), false, 'geometry behind camera is not contained')

  // Breadboard with oblique camera angle when fully enclosed
  boardGroup.position.set(0, 0, 0); boardGroup.updateMatrixWorld(true)
  camera.position.set(5, 8, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld()
  assert.equal(projectedBreadboardEnclosedInRect(boardGroup, camera, 1000, 700, { left: 0, top: 0, right: 1000, bottom: 700 }), true, 'oblique view fully enclosed')
  assert.equal(projectedBreadboardEnclosedInRect(boardGroup, camera, 1000, 700, { left: 400, top: 300, right: 500, bottom: 400 }), false, 'oblique view partial rect fails')
})

