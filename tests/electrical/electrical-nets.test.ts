import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatEndpoint, parseEndpoint, resolveEndpoint } from '../../src/electrical/connectivity/endpoints'
import type { ComponentPose } from '../../src/types/circuit'

const board: ComponentPose = { id: 'BB', type: 'BREADBOARD' }
const second: ComponentPose = { ...board, id: 'BB2', position: { x: 3, y: .2, z: -2 }, rotation: 37 }
const hole = (id: string, board = 'BB') => `${board}.contact:${id}`

test('the board catalog groups strip and rail holes independently of position and board identity', () => {
  const scene = [board, second]
  const endpoint = (id: string, instance?: string) => {
    const resolved = resolveEndpoint(scene, hole(id, instance))
    assert.ok(resolved)
    assert.equal(resolved.direction, null)
    assert.equal(resolved.width, 1)
    return resolved.nodeKey
  }
  assert.equal(endpoint('terminal:A:01'), endpoint('terminal:E:01'))
  assert.equal(endpoint('terminal:F:02'), endpoint('terminal:J:02'))
  assert.notEqual(endpoint('terminal:E:01'), endpoint('terminal:F:02'))
  assert.equal(endpoint('rail:top-positive:01'), endpoint('rail:top-positive:50'))
  assert.notEqual(endpoint('rail:top-positive:01'), endpoint('rail:top-negative:01'))
  assert.notEqual(endpoint('terminal:A:01'), endpoint('terminal:A:01', second.id))
  assert.equal(
    resolveEndpoint([{ ...second, position: { x: -20, y: 10, z: 40 }, rotation: 270 }, board], hole('terminal:A:01', second.id))!.nodeKey,
    endpoint('terminal:E:01', second.id),
  )
})

test('endpoint picking resolves only existing holes or ports and retains scalar and bus widths', () => {
  const scene = [board, { id: 'S', type: 'DIGITAL_SWITCH' }, { id: 'L', type: 'LED' }, { id: 'M', type: 'MEMORY' }]
  for (const endpoint of [hole('terminal:A:01'), 'S.OUT', 'L.IN', 'M.DATA_OUT']) {
    const parsed = parseEndpoint(endpoint)
    assert.ok(parsed)
    assert.equal(formatEndpoint(parsed), endpoint)
    assert.equal(resolveEndpoint(scene, endpoint)?.serialized, endpoint)
  }
  assert.equal(resolveEndpoint(scene, 'S.OUT')?.direction, 'output')
  assert.equal(resolveEndpoint(scene, 'L.IN')?.direction, 'input')
  assert.equal(resolveEndpoint(scene, 'M.DATA_OUT')?.width, 8)
  assert.equal(resolveEndpoint(scene, hole('terminal:A:64')), null)
  assert.equal(resolveEndpoint(scene, 'BB.OUT'), null)
  assert.equal(parseEndpoint('BB.bad.extra'), null)
  assert.equal(parseEndpoint('BB.contact:'), null)
})

// Execution bonding and unsupported bindings are covered by Hardware's
// canonical_rigid_mount_uses_exact_board_contacts_and_package_terminals and
// canonical_runtime_rejects_graphs_without_supported_bindings.
test.todo('Native connection authoring rejects a second driver through direct or same-strip contacts before saving')
test.todo('Native connection authoring rejects an eight-bit port wired to one board contact before saving')
test.todo('Native logical authoring preserves single-input ownership when two passive terminals target the same input')
