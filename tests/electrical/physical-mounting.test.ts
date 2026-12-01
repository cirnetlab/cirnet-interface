import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ComponentPose } from '../../src/types/circuit'
import type { NativeAssembly, NativeBoardChoice } from '../../src/components/workbench/execution/nativeDesign'
import { solveMounting } from '../../src/electrical/mounting/mounting'
import { moduleLocalToWorld, moduleWorldPose } from '../../src/electrical/mounting/modulePose'
import { nativeRigidMount, nativeRigidPlacementGeometry } from '../../src/electrical/mounting/nativeAssemblyGeometry'
import { getPartForType, historicalPartCatalog, physicalDescriptorForPart, MM_TO_WORLD } from '../../src/data/partCatalog'
import { getBreadboardContact, getBreadboardTopology } from '../../src/electrical/connectivity/BreadboardTopology'
import parity from '@cirnet/contracts/fixtures/physical-mounting-parity.json' with { type: 'json' }
import { createSceneManager } from '../../src/three/scene/SceneManager'
import { endpointLeadPosition } from '../../src/wires/routing/wireRouting'
import { defaultWireVisual } from '../../src/wires/presentation/wireVisual'

type Placement = NativeAssembly['placements'][number]
const board = (): ComponentPose => ({ id: 'BB', type: 'BREADBOARD', position: { x: 3, y: .2, z: -2 }, rotation: 37 })
const nativeId = (contact: string) => contact.replaceAll('_', '_u').replaceAll(':', '_c')
const catalog = getBreadboardTopology('BREADBOARD')!
const contacts = Object.fromEntries(catalog.contacts.map(row => [nativeId(row.contactId), row.contactId]))
const definition: NativeBoardChoice = {
  library: 'parts', board: catalog.id, revision: 'r1', contacts: Object.keys(contacts), catalog_contacts: contacts,
}
const nativeBoard: Placement = {
  id: 'BB', name: 'Breadboard', position: [20, 10, -30], movable: true,
  board: { id: catalog.id, revision: 'r1', library: 'parts' },
  local_pose: { translation_mm: [20, 10, -30], rotation_xyzw: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 1, 1] },
  transform: [0, 0, 1, 0, 1, 0, -1, 0, 0],
}

function mounted() {
  const support = board(), target = moduleLocalToWorld({ x: -.52, y: .309, z: 0 }, support)
  const solution = solveMounting('SN74HC08N', target, 37, [support])!
  assert.equal(solution.valid, true, solution.reason)
  const part = { id: 'U', type: 'SN74HC08N', mount: solution.mount }
  return { support, part, scene: [support, part] }
}

test('DIP14 rigid footprint fits all holes across the gap on a translated rotated board', () => {
  const { support, part, scene } = mounted()
  const world = moduleWorldPose(part, scene)
  const pins = getPartForType(part.type)!.package.pins
  assert.equal(part.mount.contacts.length, 14)
  for (const pin of pins) {
    const contact = getBreadboardContact(support.type, part.mount.contacts.find(binding => binding.pinId === pin.id)!.contactId)!
    const actual = moduleLocalToWorld({ x: pin.positionMm.x * MM_TO_WORLD, y: 0, z: pin.positionMm.z * MM_TO_WORLD }, world)
    const expected = moduleLocalToWorld({ x: contact.localPosition[0], y: contact.localPosition[1], z: contact.localPosition[2] }, support)
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z) < 1e-8)
  }
  assert.ok(part.mount.contacts.some(binding => binding.contactId.startsWith('terminal:E:')))
  assert.ok(part.mount.contacts.some(binding => binding.contactId.startsWith('terminal:F:')))
  assert.equal(solveMounting(part.type, world.position as { x: number; y: number; z: number }, 127, [support])!.valid, false)
})

test('the native rigid solver uses the exact DIP terminal order and rejects an invalid orientation or anchor', () => {
  const physical = getPartForType('SN74HC08N')!
  const fitted = nativeRigidMount(physical, nativeBoard, definition, 'terminal_cF_c25', 0)
  const reversed = nativeRigidMount(physical, nativeBoard, definition, 'terminal_cE_c31', 2)
  const pins = physical.package.pins.map(pin => pin.id)
  assert.deepEqual(fitted.contacts.map(binding => binding.terminal), pins)
  assert.deepEqual(reversed.contacts.map(binding => binding.terminal), pins)
  assert.equal(fitted.contacts.length, 14)
  assert.equal(new Set(fitted.contacts.map(binding => binding.contact)).size, 14)
  const forward = fitted.contacts.map(binding => binding.contact)
  // A physical half turn exchanges the paired rows, maintaining clockwise pin order.
  assert.deepEqual(reversed.contacts.map(binding => binding.contact), [...forward.slice(7), ...forward.slice(0, 7)])
  assert.throws(() => nativeRigidMount(physical, nativeBoard, definition, 'terminal_cF_c25', 1), /bridge the center gap/)
  assert.throws(() => nativeRigidMount(physical, nativeBoard, definition, 'terminal_cA_c25', 0), /bridge the center gap/)
  assert.throws(() => nativeRigidMount(physical, nativeBoard, definition, 'missing', 0), /supported rigid footprint/)
})

test('native placement geometry rejects a missing board or missing terminal in a mounted part', () => {
  const part = getPartForType('SN74HC08N')!
  const placement: Placement = {
    id: 'U', name: 'DIP14', position: [0, 0, 0], movable: false,
    local_pose: { translation_mm: [0, 0, 0], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] },
    mount: { board: nativeBoard.id, mode: 'rigid', contacts: [] },
  }
  assert.throws(() => nativeRigidPlacementGeometry(part, placement), /exact mounting board/)
  assert.throws(() => nativeRigidPlacementGeometry(part, placement, nativeBoard), /terminal has no exact board contact/)
})

test('a stale rigid package revision cannot silently snap using another footprint', () => {
  const { support, part } = mounted()
  const world = moduleWorldPose(part, [support, part])
  const pose = world.position as { x: number; y: number; z: number }
  assert.equal(solveMounting(part.type, pose, 37, [support], part.id, { ...part.mount, packageRevision: 99 }), null)
})

test('a mounting strip electrically groups its free hole with the mounted terminal but not the opposite strip', () => {
  const { support, part } = mounted()
  const selected = part.mount.contacts.find(binding => binding.pinId === '1')!
  const opposite = part.mount.contacts.find(binding => binding.pinId === '14')!
  const contacted = getBreadboardContact(support.type, selected.contactId)!
  const [, row, column] = selected.contactId.split(':')
  const free = getBreadboardContact(support.type, `terminal:${row === 'F' ? 'J' : 'A'}:${column}`)!
  assert.notEqual(contacted.contactId, free.contactId)
  assert.equal(contacted.nodeId, free.nodeId)
  assert.notEqual(contacted.nodeId, getBreadboardContact(support.type, opposite.contactId)!.nodeId)
})

test('shared mounting fixture pins retain their exact contact nodes across direct and same-strip jumper endpoints', () => {
  const input = parity.graph.modules as ComponentPose[]
  const chip = input.find(component => component.id === 'U')!, support = input.find(component => component.id === 'BB')!
  for (const binding of chip.mount!.contacts) {
    const group = parity.expectedGroups.find(endpoints => endpoints.includes(`U.${binding.pinId}`))!
    assert.ok(group.includes(`BB.contact:${binding.contactId}`))
    const node = getBreadboardContact(support.type, binding.contactId)!.nodeId
    for (const endpoint of group.filter(value => value.startsWith('BB.contact:'))) {
      assert.equal(getBreadboardContact(support.type, endpoint.slice('BB.contact:'.length))!.nodeId, node)
    }
  }
})

test('mounted pin jumpers inherit their board support and rise above the deck', () => {
  const { support, scene } = mounted()
  const manager = createSceneManager({ renderer: { setSize() {}, render() {}, dispose() {} }, requestFrame: () => 1, cancelFrame() {} })
  try {
    manager.syncScene(scene, [{ source: 'U.1', destination: 'U.14' }])
    const endpoint = manager.wireContext.endpoint('U.1')!
    assert.equal(endpoint.contactModuleId, 'BB')
    const lead = endpointLeadPosition(endpoint, defaultWireVisual(), manager.wireContext)
    assert.ok(lead.y > support.position!.y! + .33)
  } finally { manager.dispose() }
})

test('a board transform moves the mounted footprint without changing the exact pin bonds', () => {
  const { support, part, scene } = mounted()
  const before = moduleWorldPose(part, scene), bonds = structuredClone(part.mount.contacts)
  const moved = { ...support, position: { x: 5, y: .2, z: -1 } }
  const after = moduleWorldPose(part, [moved, part])
  assert.ok(Math.abs(after.position!.x! - before.position!.x! - 2) < 1e-9)
  assert.ok(Math.abs(after.position!.z! - before.position!.z! - 1) < 1e-9)
  const turned = moduleWorldPose(part, [{ ...moved, rotation: 90 }, part])
  assert.equal(turned.rotation, 90)
  assert.deepEqual(part.mount.contacts, bonds)
  assert.equal(Object.hasOwn(part, 'position'), false)
})

test.todo('Browser verification of release_mount preserves the part world pose, removes bonded contacts, and restores both through Undo/Redo')
test.todo('Browser verification of off-board drag commits a single detach and a rejected rigid rotation leaves the prior revision untouched')

test('occupancy belongs to each hole while separate holes on one strip remain available', () => {
  const support: ComponentPose = { id: 'BB', type: 'BREADBOARD' }, scene = [support]
  for (const [id, z] of [['R1', -.715], ['R2', -.195]] as const) {
    const candidate = solveMounting('RESISTOR_AXIAL', { x: 0, y: .309, z }, 0, scene, id)!
    assert.equal(candidate.valid, true, candidate.reason)
    scene.push({ id, type: 'RESISTOR_AXIAL', mount: candidate.mount })
  }
  const [first, second] = scene.slice(1).map(component => component.mount!.contacts.map(binding => getBreadboardContact(support.type, binding.contactId)!))
  assert.notEqual(first[0].contactId, second[0].contactId)
  assert.equal(first[0].nodeId, second[0].nodeId)
  assert.notEqual(first[0].nodeId, first[1].nodeId)
})

test('half-turn mounting around the zero coordinate does not shift a legal footprint', () => {
  const support: ComponentPose = { id: 'BB', type: 'BREADBOARD' }
  const result = solveMounting('SN74HC08N', { x: 0, y: .309, z: 0 }, 180, [support])!
  assert.equal(result.valid, true, result.reason)
  assert.ok(Math.abs(result.position.x) < 1e-8, `unexpected footprint shift ${result.position.x}`)
  assert.ok(Math.abs(result.position.z) < 1e-8)
})

test('moving and yawing a pinned revision one generic rigid part preserves its package and contact spacing', () => {
  const support: ComponentPose = { id: 'BB', type: 'BREADBOARD' }, type = 'GENERIC_RESISTOR'
  const historical = historicalPartCatalog.filter(part => part.editorType === type).sort((a, b) => a.revision - b.revision)[0]!
  const initial = solveMounting(type, { x: -1.3, y: .309, z: -.715 }, 0, [support], 'R', physicalDescriptorForPart(historical))!
  assert.equal(initial.valid, true, initial.reason)
  const scene = [support, { id: 'R', type, mount: initial.mount }]
  const target = { ...initial.position, x: initial.position.x + .26 }
  const originalMount = structuredClone(initial.mount)
  for (const yaw of [0, 180]) {
    const result = solveMounting(type, target, yaw, scene, 'R')!
    assert.equal(result.valid, true, result.reason)
    for (const key of ['partId', 'partRevision', 'packageId', 'packageRevision'] as const) {
      assert.equal(result.mount[key], initial.mount[key])
    }
    const points = result.mount.contacts.map(binding => getBreadboardContact(support.type, binding.contactId)!.localPosition)
    assert.ok(Math.abs(Math.hypot(...points[0]!.map((value, index) => value - points[1]![index]!)) / MM_TO_WORLD - 10.16) < 1e-8)
    assert.equal(getPartForType(type, result.mount)!.package.bodyMm.x, 6.5)
  }
  assert.deepEqual(initial.mount, originalMount)
})
