import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeJumperRoute, readNativeJumperRoute } from '../../src/components/workbench/execution/nativeJumperRoutes'
import { defaultWireVisual, readWireVisual, validateWireVisual } from '../../src/wires/presentation/wireVisual'
import type { WireVisual } from '../../src/types/circuit'

const visual: WireVisual = { ...defaultWireVisual(), color: '#d8493f', routeMode: 'ORTHOGONAL', layer: 2,
  frameModuleId: 'board', controlPoints: [
    { space: 'module', moduleId: 'board', position: { x: 1, y: .36, z: 2 } },
    { space: 'world', position: { x: 5, y: .36, z: 6 } },
  ] }

test('native jumper route round-trips color, priority, dimensions and world and board-relative bends', () => {
  const route = nativeJumperRoute(visual)
  assert.equal(route.mode, 'orthogonal')
  assert.deepEqual(route.color_rgb, [216, 73, 63])
  assert.equal(route.points[0].frame, 'board')
  assert.equal(route.points[1].frame, undefined)
  assert.deepEqual(readNativeJumperRoute(JSON.parse(JSON.stringify(route))), visual)
  assert.deepEqual(readNativeJumperRoute({}), { ...defaultWireVisual(), layer: undefined, frameModuleId: undefined })
})

test('route serialization normalizes duplicate anchors while preserving their owners and order', () => {
  const [first, second] = visual.controlPoints
  const route = nativeJumperRoute({ ...visual, controlPoints: [first, first, second, first] })
  assert.deepEqual(readNativeJumperRoute(route).controlPoints, [first, second, first])
  assert.throws(() => nativeJumperRoute({ ...visual, controlPoints: [
    { space: 'world', position: { x: Infinity, y: 0, z: 0 } },
  ] }), /finite/)
})

test('visual validation rejects invalid appearance and missing anchor owners; future versions render safely', () => {
  const board = [{ id: 'board', type: 'BREADBOARD' }]
  assert.doesNotThrow(() => validateWireVisual(visual, board))
  for (const patch of [{ color: 'oops' }, { thickness: 0 }, { thickness: Infinity }, { routeMode: 'CURVE' },
    { controlPoints: [{ space: 'module', moduleId: 'MISSING', position: { x: 0, y: 0, z: 0 } }] }]) {
    assert.throws(() => validateWireVisual({ ...visual, ...patch }, board))
  }
  const wire = { source: 'A.OUT', destination: 'B.IN', metadata: { custom: 123, wireVisual: { version: 9, future: ['keep', 'all'] } } }
  const before = structuredClone(wire)
  assert.equal(readWireVisual(wire).routeMode, 'AUTO')
  assert.deepEqual(wire, before)
})
