import test from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, Vector3 } from 'three'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'
import { getPartForType, MM_TO_WORLD } from '../../src/data/partCatalog'
import { normalizeLabelProperties } from '../../src/data/labelProperties'
import type { NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'

test('native Label preview uses the exact elevated board plane and writes one board-local annotation', async () => {
  const board = nativePlacement('BB', 'BREADBOARD_630', { x: 0, y: .4, z: 0 }, 37)
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board] } })
  try {
    const event = h.eventAt({ x: 0, y: .73, z: 0 })
    h.requestedAssemblyPart.value = { type: 'LABEL' }
    await h.sync()
    h.move(event); await h.sync()
    assert.equal(h.edits.length, 0)
    h.down(event); await h.sync()
    assert.equal(h.edits.length, 1)
    const [edit] = h.edits
    assert.equal(edit.kind, 'place_board_annotation')
    if (edit.kind !== 'place_board_annotation') assert.fail('expected a native board annotation')
    assert.equal(edit.board, board.id)
    assert.equal(edit.properties.text, 'Hello')
    assert.ok(Math.abs(edit.translation_mm[1] - (.33 / MM_TO_WORLD + .15)) < 1e-8)
    assert.ok(Math.abs(edit.translation_mm[0]) < 1e-8)
    assert.ok(Math.abs(edit.translation_mm[2]) < 1e-8)
    h.requestedAssemblyPart.value = { type: 'LABEL' }
    await h.sync()
    h.move(event)
    h.key('Escape')
    h.down(event); h.up(event); await h.sync()
    assert.equal(h.edits.length, 1)
  } finally { h.dispose() }
})

test('Label body and gizmo moves preserve sheet elevation', async () => {
  const elevation = .33 + .15 * MM_TO_WORLD
  const label = { ...nativePlacement('note', 'LABEL', { x: 0, y: elevation, z: 0 }),
    annotation: normalizeLabelProperties({ text: 'Giữ độ cao' }) }
  const h = await wireHarness({ tool: 'move', design: { kind: 'assembly', placements: [label] } })
  try {
    h.workspace.snap = false
    const start = h.eventAt({ x: 0, y: elevation, z: 0 })
    const end = h.pointer(start.clientX + 25, start.clientY)
    h.down(start); h.move(end); h.up(end); await h.sync()
    assert.equal(h.edits[0]?.kind, 'move_instance')
    const handle = h.manager.project(h.manager.gizmoHandlePosition('x')!)
    const from = h.pointer(handle.x, handle.y), to = h.pointer(handle.x + 25, handle.y)
    h.down(from); h.move(to); h.up(to); await h.sync()
    assert.equal(h.edits.length, 2)
    for (const edit of h.edits) {
      if (edit.kind !== 'move_instance') assert.fail('expected a native note movement')
      assert.equal(edit.instance, label.id)
      assert.equal(edit.delta_mm[1], 0)
      assert.notEqual(edit.delta_mm[0], 0)
    }
  } finally { h.dispose() }
})

test('selection hits a visible Label before a route below while wire input still hits the exact contact', async () => {
  const board = nativePlacement('BB', 'BREADBOARD_630')
  const jumper = nativeJumper('J', 'BB', 'terminal:A:28', 'terminal:A:36')
  const wire = renderedWire(jumper)
  const label = { ...nativePlacement('note', 'LABEL', { x: 0, y: .6, z: -.6 }),
    annotation: normalizeLabelProperties({ text: 'Không chọn dây bên dưới', fontSizeMm: 6 }) }
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board, label], jumpers: [jumper] } })
  try {
    const a = h.manager.endpointPosition(wire.source)!, b = h.manager.endpointPosition(wire.destination)!
    const labelPoint = new Vector3((a.x + b.x) / 2, .6, a.z)
    h.design.value = { ...h.design.value, placements: [board,
      { ...label, position: labelPoint.clone().divideScalar(MM_TO_WORLD).toArray() }] }
    await h.sync()
    const point = h.eventAt(labelPoint)
    assert.equal(h.manager.pickAssemblyPlacement(point.clientX, point.clientY), label.id)
    h.down(point); h.up(point); await h.sync()
    assert.ok(h.view.find('section', 'aria-label', 'Label properties'))
    assert.equal(h.edits.length, 0)
    h.workspace.setTool('wire'); await h.sync()
    const endpoint = h.endpointEvent(nativeContact(board.id, 'terminal:A:28'))
    assert.deepEqual(h.manager.pickAssemblyEndpoint(endpoint.clientX, endpoint.clientY),
      { kind: 'contact', instance: board.id, contact: 'terminal:A:28' })
  } finally { h.dispose() }
})

async function contactFixture(type: string) {
  const part = getPartForType(type)!
  const placement = { ...nativePlacement('physical', type, { x: 0, y: .4, z: 0 }),
    component: { id: part.id, revision: 'r' + part.revision, library: 'cirnet-standard', variant: 'default' },
    schematic_instance: 'SW' }
  const drawing: NativeSchematic = { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [], instances: [
    { ...placement.component, component: part.id, id: 'SW', reference: 'SW', parameters: [] },
  ] }
  const h = await wireHarness({ tool: 'select', drawing, design: { kind: 'assembly', placements: [placement] } })
  const actuator = () => {
    const mesh = h.manager.scene.getObjectByName('package-switch-actuator') as Mesh
    assert.ok(mesh?.geometry)
    mesh.geometry.computeBoundingBox()
    return mesh.localToWorld(mesh.geometry.boundingBox!.getCenter(new Vector3()))
  }
  return { h, actuator }
}

test('native slide latch uses the visible actuator and commits to its linked schematic only on release', async () => {
  const { h, actuator } = await contactFixture('SLIDE_SWITCH_SS12D10')
  try {
    const point = h.eventAt(actuator())
    h.down(point)
    assert.equal(h.captured.size, 1)
    assert.equal(h.schematicEdits.length, 0)
    h.up(h.pointer(point.clientX, point.clientY, { pointerId: 2 }))
    assert.equal(h.schematicEdits.length, 0)
    h.up(point); await h.sync()
    assert.deepEqual(h.schematicEdits, [{ kind: 'set_initial_control', instance: 'SW', control: 'state', value: '1' }])
    assert.equal(h.edits.length, 0)
  } finally { h.dispose() }
})

test('native tactile capture renders pressed state and cancellation leaves the authored schematic intact', async () => {
  const { h, actuator } = await contactFixture('PUSH_BUTTON_B3F1000')
  try {
    const before = actuator().y
    const point = h.eventAt(actuator())
    h.down(point); await h.sync()
    assert.ok(actuator().y < before - .0001)
    assert.equal(h.captured.size, 1)
    h.dispatch('onPointercancel', point); await h.sync()
    assert.equal(h.captured.size, 0)
    assert.ok(Math.abs(actuator().y - before) < 1e-8)
    assert.equal(h.schematicEdits.length, 0)
    assert.equal(h.edits.length, 0)
  } finally { h.dispose() }
})
