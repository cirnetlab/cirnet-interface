import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, Vector3 } from 'three'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'
import { readNativeJumperRoute } from '../../src/components/workbench/execution/nativeJumperRoutes'
import { defaultWireVisual } from '../../src/wires/presentation/wireVisual'
import type { Point3, WireVisual } from '../../src/types/circuit'
import type { SolvedWireRoute } from '../../src/wires/routing/wireRouting'
import { assertHealthyWireGeometry } from '../helpers/wireGeometryAssertions'

const board = nativePlacement('board', 'BREADBOARD')
const contact = (id: string) => nativeContact(board.id, id)
const initial = { ...defaultWireVisual(), routeMode: 'FREE' as const, height: .04, thickness: .052 }
const anchor = (x: number, y: number, z: number) =>
  ({ space: 'module' as const, moduleId: board.id, position: { x, y, z } })
const midpoint = ({ start, end }: { start: Point3; end: Point3 }) =>
  ({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2 })
const span = (route: SolvedWireRoute, filter: (segment: SolvedWireRoute['segments'][number]) => boolean) =>
  (route.renderSegments ?? route.segments).filter(filter)
    .sort((a, b) => Math.hypot(b.end.x - b.start.x, b.end.z - b.start.z) - Math.hypot(a.end.x - a.start.x, a.end.z - a.start.z))[0]!
type Harness = Awaited<ReturnType<typeof wireHarness>>

const design = (jumpers: NonNullable<Harness['design']['value']['jumpers']> = []) =>
  ({ kind: 'assembly' as const, placements: [board], jumpers })
const currentVisual = (h: Harness, index = 0) => readNativeJumperRoute(h.design.value.jumpers![index]!)
const electrical = (h: Harness) => h.design.value.jumpers?.map(({ start, end }) => ({ start, end }))
const preview = (h: Harness) => h.manager.scene.getObjectByName('wire-drawing-preview') as Mesh | undefined

async function selectWire(h: Harness, wire: ReturnType<typeof renderedWire>) {
  h.down(h.wireEvent(wire))
  await h.sync()
}

test('exact socket clicks and repeated right corners emit one native jumper only on the destination click', async () => {
  const h = await wireHarness({ design: design() })
  try {
    const first = contact('terminal:A:01'), last = contact('terminal:J:08')
    h.down(h.endpointEvent(first))
    for (const [index, z] of [-.845, 0, .845].entries()) {
      const event = h.eventAt({ x: -3.25, y: .36, z }, { button: 2, altKey: true })
      h.move(event)
      h.down(event)
      let prevented = false
      h.dispatch('onContextmenu', { ...event, preventDefault() { prevented = true } })
      assert.equal(prevented, true)
      assert.equal(h.wireRequests.length, 0, 'the browser context event must not commit')
      h.flush()
      assert.equal(preview(h)?.userData.route.handles.length, index + 1)
    }
    h.down(h.eventAt({ x: -2, y: .36, z: 0 }))
    h.key('Backspace')
    h.move(h.endpointEvent(last))
    h.flush()
    assert.equal(preview(h)?.userData.route.handles.length, 2, 'an empty left click adds no bend and Backspace removes one')
    assert.deepEqual(h.design.value.jumpers, [])
    h.down(h.endpointEvent(last))
    await h.sync()
    const request = h.wireRequests[0]!
    assert.equal(h.wireRequests.length, 1)
    assert.deepEqual([request.start, request.end], [first, last])
    assert.equal(request.route?.points.length, 2)
    assert.equal(h.design.value.jumpers?.length, 1)
    assert.equal(preview(h), undefined)
    h.down(h.endpointEvent(first))
    h.key('Escape')
    await h.sync()
    assert.equal(h.wireRequests.length, 1)
    assert.match(h.view.text(), /Select a board contact or port/)
  } finally { h.dispose() }
})

test('logical ports connect to exact board contacts as native physical links', async () => {
  const source = nativePlacement('switch', 'DIGITAL_SWITCH', { x: -6, y: 0, z: 0 })
  const h = await wireHarness({ design: { ...design(), placements: [board, source] } })
  try {
    const port = { kind: 'port' as const, instance: source.id, port: 'OUT' }
    const hole = contact('terminal:A:01')
    const camera = h.manager.camera.position.clone()
    h.down(h.endpointEvent(port))
    h.down(h.endpointEvent(hole))
    await h.sync()
    assert.deepEqual(h.wireRequests, [{ schematic: 'schematic', start: port, end: hole, route: undefined, replace: undefined }])
    assert.deepEqual(h.design.value.physical_links, [{ id: 'request-1', start: port, end: hole }])
    assert.ok(h.manager.camera.position.equals(camera))
  } finally { h.dispose() }
})

test('draft copper is visible on start and its free tip follows provisional corners', async () => {
  const h = await wireHarness({ design: design() })
  try {
    h.down(h.endpointEvent(contact('terminal:A:01')))
    h.flush()
    assert.ok(preview(h)?.getObjectByName('wire-conductor-free'))
    for (const point of [{ x: -3.25, y: .36, z: -.845 }, { x: -3, y: .36, z: 0 }]) {
      const event = h.eventAt(point, { button: 2, altKey: true })
      h.move(event)
      h.down(event)
      h.flush()
      const mesh = preview(h)!
      const tip = mesh.getObjectByName('wire-conductor-free')!.userData.terminals[1].tip
      const end = mesh.userData.route.points.at(-1)
      assert.ok(new Vector3(tip.x, tip.y, tip.z).distanceTo(new Vector3(end.x, end.y, end.z)) < 1e-8)
      assertHealthyWireGeometry(mesh.geometry)
    }
  } finally { h.dispose() }
})

test('same snapped corner toggles after movement and obstructed surfaces retain the last valid drawing', async () => {
  const obstacle = nativePlacement('supply', 'POWER_SUPPLY', { x: 4, y: 0, z: 0 })
  const h = await wireHarness({ design: { ...design(), placements: [board, obstacle] } })
  try {
    h.manager.setZoom(250)
    h.down(h.endpointEvent(contact('terminal:A:01')))
    const event = h.eventAt({ x: -3.25, y: .37, z: -.845 }, { button: 2 })
    h.down(event)
    h.flush()
    assert.equal(preview(h)?.userData.route.handles.length, 1)
    h.move(h.pointer(event.clientX + 5, event.clientY))
    h.down(h.pointer(event.clientX + 1, event.clientY, { button: 2 }))
    h.flush()
    assert.equal(preview(h)?.userData.route.handles.length, 0)
    h.manager.setZoom(100)
    h.move(h.eventAt({ x: -3, y: .37, z: 0 }, { altKey: true }))
    h.flush()
    const mesh = preview(h)!
    const geometry = mesh.geometry
    h.move(h.eventAt({ x: 4, y: 2.8, z: 0 }))
    h.flush()
    assert.equal(mesh.visible, true)
    assert.equal(mesh.geometry, geometry, 'an obstructed point cannot replace the last valid route')
  } finally { h.dispose() }
})

test('outside-board bends use the world grid and remain in place when the board moves', async () => {
  const h = await wireHarness({ design: design() })
  try {
    h.down(h.endpointEvent(contact('terminal:A:01')))
    h.down(h.eventAt({ x: 6, y: .37, z: 3 }, { button: 2 }))
    h.down(h.endpointEvent(contact('terminal:J:08')))
    await h.sync()
    const point = currentVisual(h).controlPoints[0]
    assert.equal(point.space, 'world')
    assert.ok(Math.abs(point.position.x - 5.98) < .065)
    assert.ok(Math.abs(point.position.z - 2.99) < .065)
    assert.ok(Math.abs(point.position.x / .065 - Math.round(point.position.x / .065)) < 1e-8)
    assert.ok(Math.abs(point.position.z / .065 - Math.round(point.position.z / .065)) < 1e-8)
    const wire = renderedWire(h.design.value.jumpers![0])
    h.design.value = { ...h.design.value, placements: [nativePlacement(board.id, 'BREADBOARD', { x: 1, y: .2, z: 2 }, 37)] }
    await h.sync()
    assert.deepEqual(currentVisual(h).controlPoints[0], point)
    const handle = h.manager.wireRoute(wire)!.handles[0]
    assert.ok(Math.hypot(handle.position.x - point.position.x, handle.position.y - point.position.y,
      handle.position.z - point.position.z) < 1e-8)
  } finally { h.dispose() }
})

test('wire mode reaches occupied and adjacent sockets despite the rendered segment at their edge', async () => {
  const jumper = nativeJumper('existing', board.id, 'terminal:A:01', 'terminal:J:08', initial)
  const h = await wireHarness({ design: design([jumper]), tool: 'select' })
  try {
    await selectWire(h, renderedWire(jumper))
    h.workspace.setTool('wire')
    await h.sync()
    for (const name of ['terminal:A:01', 'terminal:A:02']) {
      h.down(h.endpointEvent(contact(name)))
      await h.sync()
      assert.match(h.view.text(), /Select the other endpoint/)
      assert.equal(h.captured.size, 0)
      h.key('Escape')
    }
    assert.equal(h.wireRequests.length, 0)
    assert.equal(h.edits.length, 0)
  } finally { h.dispose() }
})

test('bend tools, route mode, cancellation and a returning drag emit only their intended native edits', async () => {
  const jumper = nativeJumper('wire', board.id, 'terminal:A:01', 'terminal:J:08', { ...initial,
    controlPoints: [anchor(-3.51, .5, -.845), anchor(-3.51, .5, .845)] })
  const h = await wireHarness({ design: design([jumper]), tool: 'select' })
  try {
    const wire = renderedWire(jumper), endpoints = electrical(h)
    h.manager.setZoom(250)
    await selectWire(h, wire)
    const editable = () => h.manager.wireRoute(wire)!
    const center = h.eventAt(midpoint(span(editable(), segment => segment.beforeUserIndex === 0 && segment.afterUserIndex === 1)))
    h.dispatch('onDblclick', center)
    await h.sync()
    assert.equal(currentVisual(h).controlPoints.length, 3)
    h.down(h.eventAt(editable().handles[1].position))
    h.up(h.eventAt(editable().handles[1].position))
    h.key('Delete')
    await h.sync()
    assert.equal(currentVisual(h).controlPoints.length, 2)
    h.click('Purple wire')
    await h.sync()
    h.click('Orthogonal 90° route mode')
    await h.sync()
    assert.equal(currentVisual(h).color, '#8656a8')
    assert.equal(currentVisual(h).routeMode, 'ORTHOGONAL')
    assert.deepEqual(electrical(h), endpoints)
    assert.equal(h.edits.length, 4)
    const before = h.design.value
    const handle = editable().handles[0].position
    const start = h.eventAt(handle, { altKey: true })
    const end = h.eventAt({ ...handle, x: handle.x + .26 }, { altKey: true })
    for (const result of ['Escape', 'replacement', 'return'] as const) {
      h.down(h.eventAt(handle))
      assert.equal(h.captured.size, 1)
      h.move(end)
      h.up({ ...end, pointerId: 2 })
      assert.equal(h.captured.size, 1)
      if (result === 'Escape') h.key('Escape')
      if (result === 'replacement') {
        h.design.value = { ...before }
        await h.sync()
        h.up(end)
      }
      if (result === 'return') h.up(start)
      await h.sync()
      assert.deepEqual(h.design.value, before)
      assert.equal(h.captured.size, 0)
      assert.equal(h.edits.length, 4)
    }
  } finally { h.dispose() }
})

for (const routeMode of ['FREE', 'ORTHOGONAL'] as const) {
  test(`fifty ${routeMode} bend and segment gestures preserve native endpoints, anchors and healthy geometry`, async () => {
    const jumper = nativeJumper('wire', board.id, 'terminal:A:01', 'terminal:J:08', { ...initial, routeMode, layer: 2,
      controlPoints: [anchor(-3.25, .6, -.845), anchor(-2.99, .6, .845)] })
    const h = await wireHarness({ design: design([jumper]), tool: 'select' })
    try {
      const wire = renderedWire(jumper), endpoints = electrical(h)
      h.manager.setZoom(250)
      await selectWire(h, wire)
      for (let index = 0; index < 50; index++) {
        const route = h.manager.wireRoute(wire)!
        const position = index % 2 === 0 ? (route.renderHandles ?? route.handles)[0].position
          : midpoint(span(route, segment => segment.beforeUserIndex === 0 && segment.afterUserIndex === 1))
        const delta = index % 4 < 2 ? .13 : -.13
        const end = h.eventAt({ ...position, x: position.x + delta, z: position.z + delta }, { altKey: true })
        const before = h.design.value, commands = h.edits.length
        h.down(h.eventAt(position))
        assert.equal(h.captured.size, 1)
        for (let burst = 0; burst < 3; burst++) h.move(end)
        assert.equal(h.design.value, before)
        assert.equal(h.edits.length, commands)
        h.up(end)
        await h.sync()
        assert.equal(h.edits.length, commands + Number(h.design.value !== before))
        assert.equal(h.captured.size, 0)
        const saved = currentVisual(h)
        assert.equal(saved.controlPoints.length, 2)
        assert.ok(saved.controlPoints.every(point => Math.abs(point.position.y - .6) < 1e-8))
        assert.equal(saved.layer, 2)
        assert.deepEqual(electrical(h), endpoints)
        assertHealthyWireGeometry((h.manager.wires.children[0] as Mesh).geometry)
      }
      assert.ok(h.edits.length > 0)
      h.design.value = JSON.parse(JSON.stringify(h.design.value))
      await h.sync()
      assert.deepEqual(electrical(h), endpoints)
      assertHealthyWireGeometry((h.manager.wires.children[0] as Mesh).geometry)
    } finally { h.dispose() }
  })

  test(`fifty terminal-adjacent ${routeMode} segment gestures seed anchors only once`, async () => {
    const jumper = nativeJumper('wire', board.id, 'terminal:A:01', 'terminal:J:08', { ...initial, routeMode })
    const h = await wireHarness({ design: design([jumper]), tool: 'select' })
    try {
      const wire = renderedWire(jumper), endpoints = electrical(h)
      h.manager.setZoom(250)
      await selectWire(h, wire)
      for (let index = 0; index < 50; index++) {
        const route = h.manager.wireRoute(wire)!
        const center = midpoint(span(route, segment => segment.editable))
        const dx = (.13 + index * .003) * (routeMode === 'FREE' ? -1 : 1)
        const end = h.eventAt({ ...center, x: center.x + dx, z: center.z + .17 + index * .003 }, { altKey: true })
        const commands = h.edits.length
        h.down(h.eventAt(center))
        assert.equal(h.captured.size, 1)
        h.move(end)
        assert.equal(h.edits.length, commands)
        h.up(end)
        await h.sync()
        if (h.edits.length > commands) {
          assert.equal(h.edits.length, commands + 1)
          assert.equal(currentVisual(h).controlPoints.length, 2)
        }
        assert.deepEqual(electrical(h), endpoints)
        assertHealthyWireGeometry((h.manager.wires.children[0] as Mesh).geometry)
      }
      assert.ok(h.edits.length > 0)
      assert.equal(currentVisual(h).controlPoints.length, 2)
    } finally { h.dispose() }
  })
}

test('dragging and inserting in a displayed lane stores semantic anchors without its render offset', async () => {
  const visual: WireVisual = { ...initial, controlPoints: [anchor(-1, .6, 0), anchor(1, .6, 0)] }
  const jumpers = ['A', 'B'].map((row, layer) =>
    nativeJumper(row, board.id, `terminal:${row}:01`, `terminal:${row}:63`, { ...visual, layer }))
  const h = await wireHarness({ design: design(jumpers), tool: 'select' })
  try {
    const wire = renderedWire(jumpers[0]), endpoints = electrical(h)
    h.manager.setZoom(250)
    await selectWire(h, wire)
    for (let index = 0; index < 12; index++) {
      const before = currentVisual(h)
      const start = h.manager.wireRoute(wire)!.renderHandles![0].position
      const dx = index % 2 ? -.065 : .065
      const end = h.eventAt({ ...start, x: start.x + dx }, { altKey: true })
      h.down(h.eventAt(start))
      assert.equal(h.captured.size, 1)
      h.move(end)
      h.up(end)
      await h.sync()
      const after = currentVisual(h)
      assert.ok(Math.abs(after.controlPoints[0].position.x - before.controlPoints[0].position.x - dx) < 1e-8)
      assert.ok(Math.abs(after.controlPoints[0].position.z) < 1e-8)
      assert.equal(after.controlPoints.length, 2)
      assert.deepEqual(electrical(h), endpoints)
      assertHealthyWireGeometry((h.manager.wires.children[0] as Mesh).geometry)
    }
    const route = h.manager.wireRoute(wire)!
    const segment = span(route, item => item.beforeUserIndex === 0 && item.afterUserIndex === 1)
    h.dispatch('onDblclick', h.eventAt(midpoint(segment)))
    await h.sync()
    assert.equal(currentVisual(h).controlPoints.length, 3)
    assert.ok(Math.abs(currentVisual(h).controlPoints[1].position.z) < 1e-8)
    assert.equal(h.edits.length, 13)
  } finally { h.dispose() }
})

test('orthogonal crossings lift the later jumper locally and preserve connectivity through priority and bend edits', async () => {
  const h = await wireHarness({ design: design() })
  try {
    for (const [start, end] of [['terminal:C:01', 'terminal:C:12'], ['terminal:A:06', 'terminal:J:06']]) {
      h.down(h.endpointEvent(contact(start)))
      h.down(h.endpointEvent(contact(end)))
      await h.sync()
    }
    assert.equal(h.wireRequests.length, 2)
    const endpoints = electrical(h)
    assert.deepEqual(h.design.value.jumpers?.map(jumper => jumper.layer), [0, 1])
    const wires = h.design.value.jumpers!.map(renderedWire), first = h.manager.wireRoute(wires[0])!, second = h.manager.wireRoute(wires[1])!
    assert.equal(second.terminalLeads.source!.y, first.terminalLeads.source!.y)
    assert.ok(second.renderPoints!.some(point => point.y > .41))
    assert.ok(second.renderPoints!.some(point => point.y === second.terminalLeads.source!.y))
    h.workspace.setTool('select')
    h.manager.setZoom(250)
    await h.sync()
    await selectWire(h, wires[1])
    const high = second.renderPoints!.reduce((highest, value) => value.y > highest.y ? value : highest)
    h.dispatch('onDblclick', h.eventAt(high))
    await h.sync()
    assert.equal(currentVisual(h, 1).controlPoints.length, 1)
    assert.ok(Math.abs(currentVisual(h, 1).controlPoints[0].position.y - second.points[1].y) < 1e-8)
    await selectWire(h, wires[0])
    h.click('Move wire above overlapping wires')
    await h.sync()
    assert.deepEqual(h.edits.at(-1), { kind: 'reorder_jumpers', jumpers: ['request-2', 'request-1'] })
    assert.deepEqual(electrical(h), endpoints)
  } finally { h.dispose() }
})

test('reordering a jumper preserves the relative order of other jumpers in the connected crossing group', async () => {
  const jumpers = [
    nativeJumper('vertical', board.id, 'terminal:A:06', 'terminal:J:06', { ...initial, layer: 1 }),
    nativeJumper('lower', board.id, 'terminal:H:01', 'terminal:H:12', { ...initial, layer: 0 }),
    nativeJumper('selected', board.id, 'terminal:C:01', 'terminal:C:12', { ...initial, layer: 0 }),
  ]
  const h = await wireHarness({ design: design(jumpers), tool: 'select' })
  try {
    const endpoints = electrical(h)
    await selectWire(h, renderedWire(jumpers[2]))
    h.click('Raise wire priority')
    await h.sync()
    assert.deepEqual(h.edits, [{ kind: 'reorder_jumpers', jumpers: ['lower', 'vertical', 'selected'] }])
    assert.deepEqual(h.design.value.jumpers?.map(jumper => jumper.layer), [1, 0, 2])
    assert.deepEqual(electrical(h), endpoints)
  } finally { h.dispose() }
})
