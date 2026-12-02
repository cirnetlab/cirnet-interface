import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { MM_TO_WORLD } from '../../src/data/partCatalog'
import { breadboardBodiesOverlap, isMechanicalBreadboardDock, snapBreadboardPosition } from '../../src/geometry/breadboard/breadboardDocking'
import type { NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import { nativePlacement, wireHarness } from '../helpers/wireHarness'

const pos = { x: 0, y: 0, z: 0 }
const board = nativePlacement('BB', 'BREADBOARD_630', pos)

test('zoom area holds camera and native edits until the owning pointer releases', async () => {
  for (const tool of ['move', 'rotate', 'wire'] as const) {
    const h = await wireHarness({ tool, design: { kind: 'assembly', placements: [board] } })
    try {
      const camera = h.manager.camera.position.clone()
      h.workspace.toggleZoomArea(); await h.sync()
      h.down(h.pointer(500, 350)); h.move(h.pointer(750, 525)); await h.sync()
      const rect = h.view.find('div', 'class', 'area-rectangle')
      assert.ok(rect)
      assert.deepEqual(rect.props.style, { left: '500px', top: '350px', width: '250px', height: '175px' })
      assert.ok(h.manager.camera.position.equals(camera))
      h.up(h.pointer(750, 525, { pointerId: 2 }))
      assert.equal(h.captured.size, 1)
      h.up(h.pointer(750, 525)); await h.sync()
      assert.equal(h.captured.size, 0)
      assert.equal(h.workspace.zoomAreaActive, false)
      assert.equal(h.workspace.tool, tool)
      assert.equal(h.edits.length, 0)
      assert.ok(h.manager.camera.position.distanceTo(camera) > 1)
    } finally { h.dispose() }
  }
})

test('an accidental tiny area drag can be retried and Escape and right click cancel active regions', async () => {
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board] } })
  try {
    const camera = h.manager.camera.position.clone()
    h.workspace.toggleZoomArea(); await h.sync()
    h.down(h.pointer(200, 100)); h.up(h.pointer(201, 101)); await h.sync()
    h.dispatch('onLostpointercapture', h.pointer(201, 101))
    assert.equal(h.workspace.zoomAreaActive, true)
    let prevented = false
    h.key('Tab', { preventDefault() { prevented = true } })
    assert.equal(prevented, false)
    for (const cancel of [() => h.key('Escape'), () => h.dispatch('onContextmenu', h.pointer(200, 100, { button: 2 }))]) {
      if (!h.workspace.zoomAreaActive) h.workspace.toggleZoomArea()
      await h.sync()
      h.down(h.pointer(200, 100)); h.move(h.pointer(600, 400))
      cancel(); await h.sync()
      assert.equal(h.workspace.zoomAreaActive, false)
      assert.equal(h.captured.size, 0)
      h.up(h.pointer(600, 400)); await h.sync()
      assert.ok(h.manager.camera.position.equals(camera))
      assert.equal(h.edits.length, 0)
    }
  } finally { h.dispose() }
})

test('Move previews canvas geometry, ignores foreign pointers, and commits horizontal translation on release', async () => {
  const first = nativePlacement('BB', 'BREADBOARD_630', { x: 0.13, y: 0.25, z: 0.19 })
  const design = { kind: 'assembly' as const, placements: [first] }
  const h = await wireHarness({ tool: 'move', design })
  try {
    h.workspace.snap = false
    const from = h.eventAt({ x: .13, y: .25, z: .19 })
    const to = h.eventAt({ x: 1.13, y: .25, z: .69 })
    const foreign = h.pointer(to.clientX, to.clientY, { pointerId: 2 })
    h.down(from); h.move(foreign); h.up(foreign)
    assert.equal(h.captured.size, 1)
    h.move(to)
    let preview: import('three').Object3D | undefined
    h.manager.scene.traverse(node => { if (node.userData.assemblyId === first.id) preview = node })
    assert.ok(preview)
    assert.ok(preview.getWorldPosition(new Vector3()).distanceTo(new Vector3(1.13, .25, .69)) < 1e-5)
    assert.equal(h.design.value, design)
    assert.equal(h.edits.length, 0)
    h.up(to); await h.sync()
    assert.equal(h.captured.size, 0)
    assert.equal(h.edits.length, 1)
    const [edit] = h.edits
    if (edit.kind !== 'move_instance') assert.fail('expected one native translation')
    assert.equal(edit.instance, first.id)
    assert.ok(new Vector3(...edit.delta_mm).multiplyScalar(MM_TO_WORLD).distanceTo(new Vector3(1, 0, .5)) < 1e-5)
  } finally { h.dispose() }
})

test('drag cancellation and a click below threshold do not snap or commit an assembly placement', async () => {
  const first = nativePlacement('BB', 'BREADBOARD_630', { x: .13, y: .25, z: .19 })
  const h = await wireHarness({ tool: 'move', design: { kind: 'assembly', placements: [first] } })
  try {
    const from = h.eventAt({ x: .13, y: .25, z: .19 })
    h.down(from); h.up(h.pointer(from.clientX + 2, from.clientY + 1))
    assert.equal(h.edits.length, 0)
    const to = h.eventAt({ x: 1.13, y: .25, z: .69 })
    h.down(from); h.move(to)
    h.workspace.setTool('select'); await h.sync()
    assert.equal(h.captured.size, 0)
    h.up(to); await h.sync()
    assert.equal(h.edits.length, 0)
    assert.deepEqual(h.design.value.placements[0].position, first.position)
  } finally { h.dispose() }
})

test('Delete and Backspace remove a placement selected through the canvas', async () => {
  for (const key of ['Delete', 'Backspace']) {
    const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board] } })
    try {
      const point = h.eventAt(pos), camera = h.manager.camera.position.clone()
      h.down(point); h.up(point); await h.sync()
      assert.ok(h.manager.camera.position.equals(camera))
      assert.equal(h.edits.length, 0)
      h.key(key)
      assert.deepEqual(h.edits, [{ kind: 'remove_assembly_instance', instance: board.id }])
    } finally { h.dispose() }
  }
})

test('select drag pans over a model; a later click selects without moving the camera', async () => {
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board] } })
  try {
    const camera = h.manager.camera.position.clone()
    const point = h.eventAt(pos), dest = h.pointer(point.clientX + 45, point.clientY + 20)
    h.down(point); h.move(dest); h.up(dest); await h.sync()
    assert.ok(h.manager.camera.position.distanceTo(camera) > .1)
    assert.equal(h.manager.gizmoOrigin(), null)
    const before = h.manager.camera.position.clone(), centered = h.eventAt(pos)
    h.down(centered); h.up(centered); await h.sync()
    assert.ok(h.manager.camera.position.equals(before))
    assert.ok(h.manager.gizmoOrigin())
    assert.equal(h.edits.length, 0)
  } finally { h.dispose() }
})

test('supply voltage detents produce one native schematic edit and no assembly edit', async () => {
  const supply = { ...nativePlacement('DC', 'CIRNET-DC-SUPPLY'), schematic_instance: 'V1' }
  const drawing: NativeSchematic = { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [], instances: [{
    id: 'V1', reference: 'V1', library: 'cirnet-standard', component: 'CIRNET-DC-SUPPLY',
    revision: 'r1', variant: 'default', parameters: [{ id: 'voltage', value: '4.97', unit: 'volt' }],
  }] }
  const h = await wireHarness({ tool: 'select', drawing, design: { kind: 'assembly', placements: [supply] } })
  try {
    h.manager.camera.position.set(0, 1.4, 10)
    h.manager.camera.lookAt(0, 1.4, 0)
    for (const target of [3, 3.3, 5, 6, 9, 12, 15]) {
      const event = h.eventAt({ x: .804, y: 2.128, z: 1.85 })
      assert.equal(h.manager.pickAssemblySupplyControl(event.clientX, event.clientY)?.control, 'voltage_v')
      const pixels = Math.round((target - 4.97) / 0.05)
      const end = h.pointer(event.clientX, event.clientY - pixels)
      h.down(event); h.move(end); h.up(end)
      if (target === 5 && Math.abs(pixels) < 1) continue
      assert.deepEqual(h.schematicEdits.at(-1), {
        kind: 'set_component_parameter', instance: 'V1', parameter: 'voltage', unit: 'volt', value: String(target),
      })
    }
    assert.equal(h.schematicEdits.length, 7)
    assert.equal(h.edits.length, 0)
  } finally { h.dispose() }
})

test('breadboard docking respects adjacent connector geometry and separates a rotated housing', () => {
  const existing = { id: 'A', type: 'BREADBOARD_630', position: pos, rotation: 0 }
  for (const [target, type, expected] of [
    [{ x: .1, z: 2 }, 'BREADBOARD_630', [0, 0, 1.86]],
    [{ x: -.1, z: -1.7 }, 'BREADBOARD_630', [0, 0, -1.86]],
    [{ x: .2, z: 1.3 }, 'BREADBOARD_100', [0, 0, 1.19]],
    [{ x: 0, z: .4 }, 'BREADBOARD_630', [0, 0, 1.86]],
    [{ x: 8.8, z: .2 }, 'BREADBOARD_630', [9, 0, 0]],
  ] as const) {
    const candidate = snapBreadboardPosition(target, target, [existing], type, undefined, 0, 0)
    assert.deepEqual([candidate.x, candidate.y, candidate.z], expected)
    assert.equal(breadboardBodiesOverlap(existing, { id: 'B', type, position: candidate }), false)
  }
  const attempted = { x: 0, z: 2.2 }
  const candidate = snapBreadboardPosition(attempted, attempted, [existing], existing.type, undefined, 0, 30)
  assert.equal(breadboardBodiesOverlap(existing, { ...existing, id: 'B', rotation: 30, position: candidate }), false)
  assert.equal(isMechanicalBreadboardDock(existing, { ...existing, id: 'B', rotation: 30, position: candidate }), false)
})

test('armed bench models follow the cursor without writing and commit one world-space edit', async () => {
  for (const type of ['OSCILLOSCOPE', 'GENERATOR'] as const) {
    const h = await wireHarness({ tool: 'select', requestedAssemblyPart: { type } })
    try {
      const point = h.eventAt({ x: 1, y: 0, z: -2 })
      h.move(point); await h.sync()
      assert.equal(h.edits.length, 0)
      h.down(point); await h.sync()
      const edit = h.edits[0]
      if (edit?.kind !== 'place_bench_instrument') assert.fail('expected one native bench placement')
      assert.equal(h.edits.length, 1)
      assert.equal(edit.instrument, type)
      assert.ok(new Vector3(...edit.translation_mm).multiplyScalar(MM_TO_WORLD).distanceTo(new Vector3(1, 0, -2)) < 1e-5)
    } finally { h.dispose() }
  }
})
