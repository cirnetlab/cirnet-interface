import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Mesh, Vector3 } from 'three'
import { buildComponent, disposeObject } from '../../src/three/ComponentModel'
import { getDefinition } from '../../src/data/editorCatalog'
import { getPartForType, MM_TO_WORLD } from '../../src/data/partCatalog'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import type { AssemblyPlacementView } from '../../src/three/scene/AssemblyScene'
import { defaultWireVisual } from '../../src/wires/presentation/wireVisual'
import { supplyControlValue } from '../../src/three/instruments/PowerSupplyModel'
import type { NativeAssembly, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import { nativeContact, nativePlacement, wireHarness } from '../helpers/wireHarness'

test('DC source dispatch restores the detailed Structure assembly without changing its electrical identity', () => {
  const module = { id: 'PS', type: 'DC_SUPPLY', properties: { voltage: 5, power_on: true } }
  const before = JSON.stringify(module), model = buildComponent(module)
  try {
    for (const name of ['supply-enclosure', 'supply-display', 'supply-knob-0', 'supply-knob-1', 'power-switch', 'supply-brand-icon']) assert.ok(model.getObjectByName(name), name)
    assert.equal(model.userData.type, 'DC_SUPPLY')
    assert.deepEqual(getDefinition('DC_SUPPLY')!.ports.map(port => port.id), ['PLUS', 'MINUS'])
    assert.deepEqual(getPartForType('DC_SUPPLY')!.package.pins.map(pin => [pin.id, pin.positionMm]), [
      ['PLUS', { x: -10, y: 20, z: 25 }], ['MINUS', { x: 10, y: 20, z: 25 }],
    ])
    assert.equal(JSON.stringify(module), before)
    const screen = model.getObjectByName('supply-display')!
    assert.deepEqual(screen.userData.settings, [true, 5, null], 'only the canonical voltage is a setpoint; current/power are unavailable')
    assert.notEqual(model.getObjectByName('supply-knob-1')!.userData.kind, 'control', 'an electrical source has no invented current-limit control')
  } finally { disposeObject(model) }
})

function view(id: string, position: [number, number, number], degrees = 0): AssemblyPlacementView {
  const matrix = new Matrix4().makeRotationY(degrees * Math.PI / 180).elements
  return { id, type: 'DC_SUPPLY', position: position.map(axis => axis / MM_TO_WORLD) as [number, number, number],
    transform: [matrix[0], matrix[4], matrix[8], matrix[1], matrix[5], matrix[9], matrix[2], matrix[6], matrix[10]] }
}
function scene() {
  const manager = createSceneManager({ renderer: { setSize() {}, render() {}, dispose() {} },
    requestFrame: () => 1, cancelFrame() {} })
  manager.resize(1100, 700)
  return manager
}

test('DC source binding post openings and picking share the detailed supply anchors after native rotation', () => {
  const manager = scene(), id = 'PS'
  const placement = view(id, [2, .3, -1], 35), original = JSON.stringify(placement)
  try {
    manager.showAssemblyPlacements([placement], [])
    const model = manager.scene.getObjectByName('native-assembly')!.children[0]!
    for (const [pin, x] of [['PLUS', -.048], ['MINUS', .744]] as const) {
      const anchor = new Vector3(x, .392, 1.867)
      const native = { kind: 'port' as const, instance: id, port: pin }
      const key = JSON.stringify(native)
      manager.registerAssemblyEndpoint(key, native)
      const endpoint = manager.endpointPosition(key)!
      assert.ok(endpoint.distanceTo(model.localToWorld(anchor.clone())) < 1e-10)
      const opening = model.getObjectByName(`supply-socket-opening-${pin}`)
      assert.ok(opening, `visible ${pin} binding post opening`)
      assert.ok(opening.getWorldPosition(new Vector3()).distanceTo(endpoint) < 1e-10)
      // The top camera is above the posts: a perspective ray through the solid
      // case from its rear must stay occluded, just like the original instrument.
      for (const view of [new Vector3(0, 12, 2), new Vector3(0, .8, 8), new Vector3(5, 7, 9)]) {
        manager.camera.position.copy(model.localToWorld(view.clone()))
        manager.camera.lookAt(model.localToWorld(new Vector3(0, .6, 0))); manager.camera.updateMatrixWorld()
        const p = manager.project(endpoint)
        assert.deepEqual(manager.pickAssemblyEndpoint(p.x, p.y), native, `visible post is reachable from ${view.toArray()}`)
      }
    }
    assert.equal(JSON.stringify(placement), original)
  } finally { manager.dispose() }
})

test('DC display reads canonical voltage before its old control alias and preserves legacy visual-only supply values', () => {
  assert.equal(supplyControlValue({ voltage: 3.3, voltage_v: 9 }, 'voltage_v', 'DC_SUPPLY'), 3.3)
  assert.equal(supplyControlValue({ voltage_v: 9 }, 'voltage_v', 'DC_SUPPLY'), 9)
  assert.equal(supplyControlValue({ voltage: NaN, voltage_v: 9 }, 'voltage_v', 'DC_SUPPLY'), 0)
  assert.equal(supplyControlValue({ voltage: 3.3, voltage_v: 9 }, 'voltage_v', 'POWER_SUPPLY'), 9)
})

test('DC voltage preview and saved native setpoints reuse the panel and keep the linked wire', () => {
  const manager = scene(), id = 'PS'
  const supply = { ...view(id, [0, 0, 0]), properties: { voltage: 5, current_limit_a: 0, power_on: true } }
  const board = { id: 'power', type: 'BREADBOARD_100', position: [-6 / MM_TO_WORLD, 0, 0] as const }
  try {
    manager.showAssemblyPlacements([supply, board], [])
    const root = manager.scene.getObjectByName('native-assembly')!
    const model = root.children[0]!, screen = model.getObjectByName('supply-display')!
    const wire = { source: 'plus', destination: 'rail', metadata: { wireVisual: defaultWireVisual() } }
    manager.syncAssemblyWires(new Map([
      ['plus', { kind: 'port', instance: id, port: 'PLUS' }],
      ['rail', { kind: 'contact', instance: board.id, contact: 'rail:positive:01' }],
    ]), [wire])
    manager.camera.position.copy(model.localToWorld(new Vector3(0, 1.5, 9)))
    manager.camera.lookAt(model.localToWorld(new Vector3(0, 1.5, 0))); manager.camera.updateMatrixWorld()
    const knob = model.getObjectByName('supply-knob-0')!
    const p = manager.project(knob.getWorldPosition(new Vector3()).add(new Vector3(0, 0, .11)))
    assert.deepEqual(manager.pickAssemblySupplyControl(p.x, p.y), { id, control: 'voltage_v' })
    manager.previewAssemblySupplyControl(id, 'voltage_v', 6)
    assert.deepEqual(screen.userData.settings, [true, 6, null])
    assert.equal(supply.properties.voltage, 5)
    manager.showAssemblyPlacements([supply, board], [])
    assert.deepEqual(screen.userData.settings, [true, 5, null])
    manager.showAssemblyPlacements([{ ...supply, properties: { ...supply.properties, voltage: 6 } }, board], [])
    assert.equal(root.children[0], model)
    assert.deepEqual(screen.userData.settings, [true, 6, null])
    assert.ok(manager.wires.children.some(object => object instanceof Mesh))
  } finally { manager.dispose() }
})

test('3D supply knob cancellation restores its display and release requests one native setpoint', async () => {
  const instance = 'supply', schematicInstance = 'PS1'
  const supply = { ...nativePlacement(instance, 'CIRNET-DC-SUPPLY'), schematic_instance: schematicInstance }
  const board = nativePlacement('BB', 'BREADBOARD_100', { x: -6, y: 0, z: 0 })
  const design: NativeAssembly = { kind: 'assembly', placements: [supply, board],
    physical_links: [{ id: 'plus-wire', start: { kind: 'port', instance, port: 'PLUS' },
      end: nativeContact(board.id, 'rail:positive:01') }] }
  const drawing: NativeSchematic = { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [],
    instances: [{ id: schematicInstance, reference: 'PS1', library: 'cirnet-standard', component: 'CIRNET-DC-SUPPLY',
      revision: 'r1', variant: 'standard', parameters: [] }] }
  const original = structuredClone(design)
  const h = await wireHarness({ design, drawing, tool: 'select' })
  try {
    const root = h.manager.scene.getObjectByName('native-assembly')!
    const model = root.children.find(child => child.userData.assemblyId === instance)!
    const knob = model.getObjectByName('supply-knob-0')!
    const display = model.getObjectByName('supply-display')!
    h.manager.camera.position.copy(model.localToWorld(new Vector3(0, 1.5, 9)))
    h.manager.camera.lookAt(model.localToWorld(new Vector3(0, 1.5, 0)))
    h.manager.camera.updateMatrixWorld()
    const start = h.manager.project(knob.localToWorld(new Vector3(0, 0, .11)))
    assert.deepEqual(h.manager.pickAssemblySupplyControl(start.x, start.y), { id: instance, control: 'voltage_v' })
    const press = () => h.pointer(start.x, start.y, { type: 'pointerdown' })
    const move = () => h.pointer(start.x + 20, start.y, { type: 'pointermove' })
    h.down(press()); h.move(move())
    assert.deepEqual(display.userData.settings, [true, 6, null])
    assert.deepEqual(h.schematicEdits, [])
    h.up(h.pointer(start.x + 20, start.y, { type: 'pointercancel' }))
    assert.deepEqual(display.userData.settings, [true, 5, null])
    assert.deepEqual(h.schematicEdits, [])
    h.down(press()); h.move(move())
    h.up(h.pointer(start.x + 20, start.y, { type: 'pointerup' }))
    assert.deepEqual(h.schematicEdits, [{ kind: 'set_component_parameter', instance: schematicInstance,
      parameter: 'voltage', unit: 'volt', value: '6' }])
    assert.deepEqual(h.design.value, original)
    assert.deepEqual(h.edits, [])
  } finally { h.dispose() }
})
