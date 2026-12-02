import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getBreadboardTopology } from '../../src/electrical/connectivity/BreadboardTopology'
import { addPoint, isFlexibleMount, pointDistance, resolveFlexibleGeometry, solveFlexibleMount } from '../../src/electrical/mounting/flexibleGeometry'
import { reframeFlexibleMount } from '../../src/electrical/mounting/reframeFlexibleMount'
import { getPartForType } from '../../src/data/partCatalog'

test('moving a flexible component one grid step keeps the exact pin order, body lift and routed shape', () => {
  const board = { id: 'BB', type: 'BREADBOARD' }
  const part = getPartForType('GENERIC_RESISTOR')!
  const result = solveFlexibleMount(part.editorType, board.id, 'terminal:A:10', 'terminal:A:14', [board])
  assert.ok(result.valid && result.mount && isFlexibleMount(result.mount), result.reason)
  const before = structuredClone(result.mount)
  const pitch = getBreadboardTopology(board.type)!.pitch
  const delta = { x: pitch, y: 0, z: 0 }
  const contacts = before.contacts.map((binding, index) => ({ ...binding, contactId: 'terminal:A:' + [11, 15][index] }))
  const moved = reframeFlexibleMount(result.mount, board, board, point => addPoint(point, delta), 0, contacts)
  assert.deepEqual(moved.contacts, contacts)
  assert.equal(moved.bodyPose.position.y, before.bodyPose.position.y)
  assert.equal(moved.kind, 'breadboard-flexible')
  assert.ok(pointDistance(moved.bodyPose.position, addPoint(before.bodyPose.position, delta)) < 1e-10)
  moved.leads.forEach((lead, index) => lead.controlPoints.forEach((point, control) =>
    assert.ok(pointDistance(point, addPoint(before.leads[index].controlPoints[control], delta)) < 1e-10)))
  assert.doesNotThrow(() => resolveFlexibleGeometry({ id: 'R', type: part.editorType, mount: moved }, part, board))
  assert.deepEqual(result.mount, before)
})
