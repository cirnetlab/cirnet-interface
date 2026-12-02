import test from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, MeshStandardMaterial, Vector3 } from 'three'
import { createSelectionPreview } from '../../src/three/selection/SelectionPreview'
import { buildSelectionGhostRoutes } from '../../src/three/selection/SelectionGhostRoutes'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'
import type { Point3 } from '../../src/types/circuit'

const near = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-6
const sourceOf = (mesh: Mesh) => (mesh.userData.route as { points: Point3[] }).points[0]

function ghostMeshes(parent: { traverse(callback: (object: unknown) => void): void }) {
  const meshes: Mesh[] = []
  parent.traverse(object => { if (object instanceof Mesh && object.name === 'wire-duplicate-preview') meshes.push(object) })
  return meshes
}

test('invalid mixed-group ghosts stay at the attempted contact and follow off-board pointer motion', async () => {
  const board = nativePlacement('BB', 'BREADBOARD_630')
  const resistor = nativePlacement('R', 'GENERIC_RESISTOR', { x: -2, y: 0.2, z: 2 })
  const route = nativeJumper('J', 'BB', 'terminal:A:01', 'terminal:J:08')
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board, resistor], jumpers: [route] } })
  try {
    const model = h.eventAt({ x: -2, y: 0.2, z: 2 })
    h.down(model); h.up(model); await h.sync()
    const { start, end } = h.manager.wireRoute(renderedWire(route))!.segments.find(value => value.start.x !== value.end.x)!
    const wire = h.eventAt(new Vector3(start.x + end.x, start.y + end.y, start.z + end.z).multiplyScalar(0.5), { ctrlKey: true })
    assert.equal(h.manager.pick(wire.clientX, wire.clientY)?.kind, 'wire')
    h.down(wire); h.up(wire); await h.sync()
    h.dispatch('onContextmenu', model); await h.sync()
    h.click('Duplicate selection'); await h.sync()
    const target = h.endpointEvent(nativeContact('BB', 'terminal:A:63'))
    h.move(target); await h.sync()
    const projection = h.manager.scene.getObjectByName('selection-duplicate-preview')!
    assert.equal(projection.userData.valid, false)
    const ghosts = ghostMeshes(projection)
    assert.equal(ghosts.length, 1)
    const position = h.manager.endpointPosition(renderedWire(nativeJumper('target', 'BB', 'terminal:A:63', 'terminal:B:62')).source)!
    assert.ok(near(sourceOf(ghosts[0]), position))
    assert.equal((ghosts[0].material as MeshStandardMaterial).color.getHexString(), 'f16365')
    const body = projection.children.find(child => child.userData.type === 'GENERIC_RESISTOR')!
    assert.ok(body)
    assert.ok(near(body.position, { x: -2 + 62 * .13, y: .2, z: 2 }))
    const offBoard = h.eventAt(new Vector3(5, position.y, -2))
    h.move(offBoard); await h.sync()
    assert.ok(near(sourceOf(ghostMeshes(projection)[0]), { x: 5, y: position.y, z: -2 }))
    h.down(offBoard)
    assert.equal(h.edits.length, 0)
    h.key('Escape'); await h.sync()
    assert.equal(projection.visible, false)
  } finally { h.dispose() }
})

test('captured multiwire geometry survives deleted originals and disposes its resources once', () => {
  const components = [{ id: 'BB', type: 'BREADBOARD_630' }]
  const wires = [
    { source: 'BB.contact:terminal:A:01', destination: 'BB.contact:terminal:J:08' },
    { source: 'BB.contact:terminal:B:02', destination: 'BB.contact:terminal:I:09' },
  ]
  const preview = createSelectionPreview()
  const show = (offset: number) => preview.show([], [], { moduleIds: [], wires }, false,
    buildSelectionGhostRoutes(components, wires, wires, point => ({ ...point, x: point.x + offset })))
  try {
    show(62 * .13)
    const ghosts = ghostMeshes(preview.root)
    assert.equal(ghosts.length, 2)
    assert.ok(Math.abs(sourceOf(ghosts[0]).x - 4.03) < 1e-7)
    assert.equal(preview.root.getObjectByName('committed-wires')!.children.length, 0)
    let oldGeometries = 0, geometries = 0, materials = 0
    ghosts[0].geometry.addEventListener('dispose', () => oldGeometries++)
    ;(ghosts[0].material as MeshStandardMaterial).addEventListener('dispose', () => materials++)
    show(61 * .13)
    assert.equal(oldGeometries, 1)
    assert.ok(ghosts[0].parent)
    ghosts[0].geometry.addEventListener('dispose', () => geometries++)
    preview.clear(); preview.clear()
    assert.equal(geometries, 1)
    assert.equal(materials, 1)
  } finally { preview.dispose() }
})
