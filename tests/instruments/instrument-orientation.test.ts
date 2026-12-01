import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Sprite, Vector3, type Object3D } from 'three'
import { placementInitialRotation } from '../../src/geometry/placement/placementRotation'
import { MM_TO_WORLD } from '../../src/data/partCatalog'
import { buildComponent, disposeObject } from '../../src/three/ComponentModel'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import type { AssemblyPlacementView } from '../../src/three/scene/AssemblyScene'

function nativePlacement(id: string, type: string, position: [number, number, number], degrees: number): AssemblyPlacementView {
  const matrix = new Matrix4().makeRotationY(degrees * Math.PI / 180).elements
  return { id, type, position: position.map(axis => axis / MM_TO_WORLD) as [number, number, number],
    transform: [matrix[0], matrix[4], matrix[8], matrix[1], matrix[5], matrix[9], matrix[2], matrix[6], matrix[10]] }
}

for (const type of ['OSCILLOSCOPE', 'GENERATOR']) {
  test(`${type} starts Y-up with its panel facing world +Z for every camera heading`, () => {
    for (const heading of [0, 45, 90, 180, 270, 315]) {
      const model = buildComponent({ id: 'I', type, rotation: placementInitialRotation(type, () => heading) })
      try {
        assert.ok(new Vector3(0, 1, 0).transformDirection(model.matrixWorld).distanceTo(new Vector3(0, 1, 0)) < 1e-8)
        const screen = model.getObjectByName('screen')!
        const front = new Vector3(0, 0, 1).transformDirection(screen.matrixWorld)
        assert.ok(Math.abs(front.x) < 1e-8 && front.z > 0.98, `heading ${heading} must not turn the front away from +Z`)
        assert.ok(front.y > 0.13, 'the front retains its intentional upward chassis pitch')
        model.traverse(node => assert.equal(node instanceof Sprite, false, `${node.name} uses model geometry rather than a billboard`))
      } finally { disposeObject(model) }
    }
  })

  test(`${type} keeps manual world yaw and translation when the native read view is restored`, () => {
    const native = nativePlacement('I', type, [4, .5, -3], 90)
    const reopened = JSON.parse(JSON.stringify(native)) as AssemblyPlacementView
    const manager = createSceneManager({ renderer: { setSize() {}, render() {}, dispose() {} },
      requestFrame: () => 1, cancelFrame() {} })
    try {
      manager.showAssemblyPlacements([reopened], [])
      const model = manager.scene.getObjectByName('native-assembly')!.children[0]!
      assert.deepEqual(model.getWorldPosition(new Vector3()).toArray(), [4, .5, -3])
      model.updateWorldMatrix(true, true)
      const front = new Vector3(0, 0, 1).transformDirection(model.getObjectByName('screen')!.matrixWorld)
      assert.ok(front.x > 0.98 && Math.abs(front.z) < 1e-8, 'saved yaw rotates the front toward world +X')
    } finally { manager.dispose() }
  })
}

test('Orbit, Pan, Zoom, ViewCube and Reset preserve placed instrument geometry and native transforms', () => {
  let frameId = 0
  const frames = new Map<number, FrameRequestCallback>()
  const manager = createSceneManager({
    renderer: { setSize() {}, render() {}, dispose() {} },
    requestFrame(callback) { frames.set(++frameId, callback); return frameId },
    cancelFrame(id) { frames.delete(id) },
  })
  const placements = [
    nativePlacement('SCOPE', 'OSCILLOSCOPE', [-4, 0, 2], 90),
    nativePlacement('FG', 'GENERATOR', [4, .25, -2], 225),
  ]
  const flush = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0)) }
  try {
    manager.resize(1000, 700); manager.showAssemblyPlacements(placements, []); flush()
    const serialized = JSON.stringify(placements)
    const snapshots = new Map<Object3D, number[]>()
    const assembly = manager.scene.getObjectByName('native-assembly')!
    assembly.traverse(node => snapshots.set(node, node.matrixWorld.toArray()))
    const actions = [
      () => manager.orbit(73, 16),
      () => manager.pan(2, -3),
      () => manager.setZoom(175),
      () => manager.setViewOrientation('BACK', false),
      () => manager.setViewOrientation('TOP', false),
      () => manager.resetView(),
    ]
    for (const action of actions) {
      const previousCamera = manager.camera.matrixWorld.clone()
      action(); flush()
      assert.equal(manager.camera.matrixWorld.equals(previousCamera), false, 'navigation changes the camera')
      assert.equal(JSON.stringify(placements), serialized, 'navigation preserves native placement transforms')
      for (const [node, matrix] of snapshots) assert.deepEqual(node.matrixWorld.toArray(), matrix, `${node.name} retains its world transform`)
    }
  } finally { manager.dispose() }
})
