import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, Vector3 } from 'three'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'
import { createWireLayer } from '../../src/three/wires/WireLayer'
import { defaultWireVisual } from '../../src/wires/presentation/wireVisual'
import type { ComponentPose, WireVisual } from '../../src/types/circuit'
import { wireCopyAtContact } from '../../src/wires/editing/wireClipboard'
import { readNativeJumperRoute } from '../../src/components/workbench/execution/nativeJumperRoutes'

test('Duplicate previews a rotated board contact, rejects invalid or occupied locations, then commits one request per valid click', async () => {
  const board = nativePlacement('board', 'BREADBOARD_630', { x: 2, y: 0, z: 1 }, 90)
  const visual: WireVisual = { ...defaultWireVisual(), routeMode: 'FREE', thickness: .052, color: '#8656a8',
    controlPoints: [{ space: 'module', moduleId: board.id, position: { x: -3, y: .7, z: 0 } }] }
  const wire = nativeJumper('source', board.id, 'terminal:A:01', 'terminal:J:08', visual)
  const h = await wireHarness({ design: { kind: 'assembly', placements: [board], jumpers: [wire] }, tool: 'select' })
  try {
    const target = (id: string) => h.endpointEvent(nativeContact(board.id, id))
    h.dispatch('onContextmenu', h.wireEvent(renderedWire(wire)))
    await h.sync()
    assert.equal(h.view.find('button', 'data-action', 'paste').props.disabled, true)
    h.click('Duplicate selection')
    await h.sync()
    const before = h.design.value
    assert.match(h.view.text(), /Choose the start contact/)
    assert.equal(h.wireRequests.length, 0)
    const preview = () => h.manager.scene.getObjectByName('wire-duplicate-preview')
    const rotatedContact = target('terminal:A:05')
    h.move(rotatedContact)
    h.flush()
    assert.equal(preview()?.userData.valid, true)
    assert.equal(h.design.value, before)
    const invalid = h.pointer(10, 10)
    h.move(invalid)
    h.down(invalid)
    h.move(target('terminal:A:01'))
    h.down(target('terminal:A:01'))
    await h.sync()
    assert.match(h.view.text(), /already have a jumper/)
    assert.equal(h.design.value, before)
    assert.equal(h.wireRequests.length, 0)
    for (const [source, end] of [['terminal:A:05', 'terminal:J:12'], ['terminal:A:09', 'terminal:J:16']]) {
      h.move(target(source))
      h.flush()
      assert.equal(preview()?.userData.valid, true)
      h.down(target(source))
      await h.sync()
      const request = h.wireRequests.at(-1)!
      assert.deepEqual(request.start, nativeContact(board.id, source))
      assert.deepEqual(request.end, nativeContact(board.id, end))
      assert.equal(readNativeJumperRoute(request.route!).color, visual.color)
      assert.equal(readNativeJumperRoute(request.route!).controlPoints[0].position.y, .7)
      assert.match(h.view.text(), /Choose the start contact/)
    }
    assert.equal(h.wireRequests.length, 2)
    assert.equal(h.design.value.jumpers?.length, 3)
    h.key('Escape')
    await h.sync()
    assert.equal(preview(), undefined)
    h.dispatch('onContextmenu', h.wireEvent(renderedWire(wire)))
    await h.sync()
    assert.equal(h.view.find('button', 'data-action', 'paste').props.disabled, false)
  } finally { h.dispose() }
})

test('duplicate preview reuses its Mesh, never enters picking or committed records, and disposes on cancel', () => {
  const layer = createWireLayer(endpoint => endpoint === 'A.OUT' ? new Vector3(0, .4, 0) : new Vector3(2, .4, 1))
  try {
    const wire = { source: 'A.OUT', destination: 'B.IN' }, visual = defaultWireVisual()
    layer.previewDuplicate(wire, visual, true)
    const mesh = layer.tools.getObjectByName('wire-duplicate-preview') as Mesh
    assert.ok(mesh)
    assert.equal(mesh.userData.ignorePick, true)
    assert.equal(layer.group.children.length, 0)
    assert.equal(layer.route(wire), null)
    const material = mesh.material
    let disposed = 0
    mesh.geometry.addEventListener('dispose', () => disposed++)
    layer.previewDuplicate(wire, { ...visual, controlPoints: [{ space: 'world', position: { x: 1, y: .7, z: 0 } }] }, false)
    assert.equal(layer.tools.getObjectByName('wire-duplicate-preview'), mesh)
    assert.equal(mesh.material, material)
    assert.equal(disposed, 1)
    assert.equal(mesh.userData.valid, false)
    let lastDisposed = 0
    mesh.geometry.addEventListener('dispose', () => lastDisposed++)
    layer.clearDuplicate()
    assert.equal(layer.tools.getObjectByName('wire-duplicate-preview'), undefined)
    assert.equal(lastDisposed, 1)
  } finally { layer.dispose() }
})

test('copying onto a differently rotated board rebases contact identities, frame and user anchors without generated elbows', () => {
  const boards: ComponentPose[] = [
    { id: 'A', type: 'BREADBOARD_630', position: { x: 0, y: 0, z: 0 } },
    { id: 'B', type: 'BREADBOARD_630', position: { x: 10, y: .2, z: 2 }, rotation: 90 },
  ]
  const visual: WireVisual = { ...defaultWireVisual(), color: '#8656a8', thickness: .052, height: .07, routeMode: 'ORTHOGONAL', frameModuleId: 'A', controlPoints: [
    { space: 'module', moduleId: 'A', position: { x: -1, y: .6, z: .4 } },
    { space: 'world', position: { x: 0, y: .75, z: 0 } },
  ] }
  const before = structuredClone({ boards, visual })
  const copy = wireCopyAtContact(boards, { source: 'A.contact:terminal:A:01', destination: 'A.contact:terminal:J:08' }, visual, 'B.contact:terminal:A:04')
  assert.deepEqual(copy.wire, { source: 'B.contact:terminal:A:04', destination: 'B.contact:terminal:J:11' })
  assert.equal(copy.visual.frameModuleId, 'B')
  assert.equal(copy.visual.controlPoints.length, 2)
  const anchor = copy.visual.controlPoints[0]
  assert.ok(anchor.space === 'module' && anchor.moduleId === 'B')
  assert.ok(Math.abs(anchor.position.x + .61) < 1e-9)
  assert.ok(Math.abs(anchor.position.y - .6) < 1e-9)
  assert.ok(Math.abs(anchor.position.z - .4) < 1e-9)
  assert.equal(copy.visual.controlPoints[1].space, 'world')
  assert.ok(Math.abs(copy.visual.controlPoints[1].position.x - 10) < 1e-9)
  assert.ok(Math.abs(copy.visual.controlPoints[1].position.z - 1.61) < 1e-9)
  assert.equal(copy.visual.color, visual.color)
  assert.equal(copy.visual.height, visual.height)
  assert.equal(copy.visual.thickness, visual.thickness)
  assert.deepEqual({ boards, visual }, before)
  assert.throws(() => wireCopyAtContact(boards, copy.wire, visual, 'B.contact:terminal:A:63'), /destination contact/)
})
