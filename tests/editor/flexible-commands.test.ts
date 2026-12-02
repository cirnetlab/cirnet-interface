import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addPoint, isFlexibleMount, pointDistance, resolveFlexibleGeometry, solveFlexibleMount, subtractPoint,
} from '../../src/electrical/mounting/flexibleGeometry'
import { getBreadboardContact, getBreadboardTopology } from '../../src/electrical/connectivity/BreadboardTopology'
import { moduleLocalToWorld, worldToModuleLocal } from '../../src/electrical/mounting/modulePose'
import { solveMounting } from '../../src/electrical/mounting/mounting'
import { reframeFlexibleMount } from '../../src/electrical/mounting/reframeFlexibleMount'
import { planNativeMountedContacts } from '../../src/electrical/mounting/nativeAssemblyGeometry'
import { getPartForModule, MM_TO_WORLD } from '../../src/data/partCatalog'
import type { NativeAssembly, NativeBoardChoice } from '../../src/components/workbench/execution/nativeDesign'
import type { ComponentPose, Point3 } from '../../src/types/circuit'
import legacyOverride from '@cirnet/contracts/fixtures/component-mechanics-legacy.json' with { type: 'json' }

const board: ComponentPose = { id: 'BB', type: 'BREADBOARD', position: { x: 0, y: 0, z: 0 } }
const contact = (column: number) => `terminal:A:${column}`
const pinMap = (mount: NonNullable<ComponentPose['mount']>) => mount.contacts.map(pin => [pin.pinId, pin.contactId])

function mounted(type: string, support = board) {
  const fitted = solveFlexibleMount(type, support.id, contact(10), contact(14), [support])
  assert.ok(fitted.valid && fitted.mount && fitted.geometry, fitted.reason)
  return { id: 'R', type, mount: fitted.mount }
}

test('two exact anchors produce a detached solver candidate with a single board-local pose', () => {
  const scene = [board], snapshot = structuredClone(scene)
  const candidate = solveFlexibleMount('RESISTOR_AXIAL', board.id, contact(10), contact(14), scene)
  assert.ok(candidate.valid && candidate.mount && candidate.geometry, candidate.reason)
  assert.deepEqual(pinMap(candidate.mount), [['A', contact(10)], ['B', contact(14)]])
  assert.equal(candidate.mount.boardId, board.id)
  assert.equal(candidate.mount.version, 2)
  assert.deepEqual(scene, snapshot)
})

test('automatic reanchor preserves the fixed contact, resolves new routes and rejects unknown or duplicate holes', () => {
  const component = mounted('GENERIC_RESISTOR'), scene = [board, component], snapshot = structuredClone(scene)
  const intent = { activeId: component.id, descriptor: component.mount }
  const reanchored = solveFlexibleMount(component.type, board.id, contact(10), contact(15), scene, intent)
  assert.ok(reanchored.valid && reanchored.mount && reanchored.geometry, reanchored.reason)
  assert.deepEqual(reanchored.mount.contacts[0], component.mount.contacts[0])
  assert.equal(reanchored.mount.contacts[1].contactId, contact(15))
  assert.notDeepEqual(reanchored.mount.leads, component.mount.leads)
  for (const [second, reason] of [[contact(10), /distinct/], [contact(99), /existing/]] as const) {
    const invalid = solveFlexibleMount(component.type, board.id, contact(10), second, scene, intent)
    assert.equal(invalid.mount, null)
    assert.match(invalid.reason, reason)
  }
  const invalidPin = structuredClone(reanchored.mount)
  invalidPin.contacts[1].pinId = 'K'
  assert.throws(() => resolveFlexibleGeometry({ ...component, mount: invalidPin }, getPartForModule(component)!, board), /stable pin/)
  assert.deepEqual(scene, snapshot)
})

test('historical manual routing renders as authored and explicit rebuild computes fresh V2 routing without mutating it', () => {
  const scene = structuredClone(legacyOverride.modules) as ComponentPose[]
  const [support, original] = scene, old = original.mount
  assert.ok(isFlexibleMount(old))
  const snapshot = structuredClone(scene)
  const stored = resolveFlexibleGeometry(original, getPartForModule(original)!, support)
  assert.equal(old.version, 1)
  assert.equal(stored.position.y, .7)
  assert.equal(old.bodyPose.rotation.z, 90)
  const rebuilt = solveFlexibleMount(original.type, support.id, old.contacts[0].contactId, old.contacts[1].contactId, scene, { activeId: original.id })
  assert.ok(rebuilt.valid && rebuilt.mount && rebuilt.geometry, rebuilt.reason)
  assert.equal(rebuilt.mount.version, 2)
  assert.deepEqual(rebuilt.mount.contacts, old.contacts)
  assert.notDeepEqual(rebuilt.mount.leads, old.leads)
  for (const module of [original, { ...original, mount: rebuilt.mount }]) {
    const invalid = structuredClone(module)
    assert.ok(isFlexibleMount(invalid.mount))
    invalid.mount.bodyPose.position.y = 99
    assert.throws(() => resolveFlexibleGeometry(invalid, getPartForModule(invalid)!, support), /bounds|clearance/)
  }
  assert.deepEqual(scene, snapshot)
})

test('reframing on a rotated board translates every control with the body and keeps exact pin-to-hole mapping', () => {
  const support = { ...board, position: { x: 3, y: .4, z: -2 }, rotation: 37 }
  const component = mounted('RESISTOR_AXIAL', support), original = structuredClone(component)
  const pitch = getBreadboardTopology(support.type)!.pitch
  const translate = (world: Point3) => addPoint(world, moduleLocalToWorld({ x: 2 * pitch, y: 0, z: 0 }, { rotation: support.rotation }))
  const contacts = component.mount.contacts.map((binding, index) => ({ ...binding, contactId: contact([12, 16][index]) }))
  const next = reframeFlexibleMount(component.mount, support, support, translate, 0, contacts)
  const expected = (point: Point3) => ({ ...point, x: point.x + 2 * pitch })
  assert.deepEqual(pinMap(next), [['A', contact(12)], ['B', contact(16)]])
  assert.ok(pointDistance(next.bodyPose.position, expected(component.mount.bodyPose.position)) < 1e-10)
  assert.ok(pointDistance(next.bodyPose.rotation, component.mount.bodyPose.rotation) < 1e-10)
  next.leads.forEach((lead, i) => lead.controlPoints.forEach((point, j) =>
    assert.ok(pointDistance(point, expected(component.mount.leads[i].controlPoints[j])) < 1e-10)))
  assert.doesNotThrow(() => resolveFlexibleGeometry({ ...component, mount: next }, getPartForModule(component)!, support))
  assert.deepEqual(component, original)
})

test('a half-turn swaps exact contact holes by terminal and preserves shape in the rotated board frame', () => {
  const support = { ...board, position: { x: 3, y: .4, z: -2 }, rotation: 37 }
  const component = mounted('RESISTOR_AXIAL', support), old = component.mount
  const [a, b] = old.contacts.map(binding => getBreadboardContact(support.type, binding.contactId)!.localPosition)
  const center = { x: (a[0] + b[0]) / 2, y: a[1], z: (a[2] + b[2]) / 2 }
  const pivot = moduleLocalToWorld(center, support)
  const rotate = (point: Point3) => {
    const offset = subtractPoint(point, pivot)
    return addPoint(pivot, { x: -offset.x, y: offset.y, z: -offset.z })
  }
  const contacts = old.contacts.map((binding, index) => ({ ...binding, contactId: old.contacts[1 - index].contactId }))
  const rotated = reframeFlexibleMount(old, support, support, rotate, 180, contacts)
  assert.deepEqual(pinMap(rotated), [['A', contact(14)], ['B', contact(10)]])
  assert.deepEqual(rotated.bodyPose.rotation, { ...old.bodyPose.rotation, y: (old.bodyPose.rotation.y + 180) % 360 })
  const expected = (point: Point3) => worldToModuleLocal(rotate(moduleLocalToWorld(point, support)), support)
  assert.ok(pointDistance(rotated.bodyPose.position, expected(old.bodyPose.position)) < 1e-10)
  rotated.leads.forEach((lead, i) => lead.controlPoints.forEach((point, j) =>
    assert.ok(pointDistance(point, expected(old.leads[i].controlPoints[j])) < 1e-10)))
  assert.doesNotThrow(() => resolveFlexibleGeometry({ ...component, mount: rotated }, getPartForModule(component)!, support))
})

test('rigid-to-flexible conversion is mechanically valid at the same pin contacts', () => {
  const a = getBreadboardContact(board.type, contact(10))!, b = getBreadboardContact(board.type, contact(14))!
  const type = 'RESISTOR_AXIAL'
  const center = { x: (a.localPosition[0] + b.localPosition[0]) / 2, y: a.localPosition[1], z: a.localPosition[2] }
  const rigid = solveMounting(type, center, 0, [board], 'R')
  assert.ok(rigid?.valid, rigid?.reason)
  const component = { id: 'R', type, mount: rigid.mount }, scene = [board, component], snapshot = structuredClone(scene)
  const [first, second] = rigid.mount.contacts.map(pin => pin.contactId)
  const converted = solveFlexibleMount(type, board.id, first, second, scene, { activeId: component.id })
  assert.ok(converted.valid && converted.mount && converted.geometry, converted.reason)
  assert.equal(converted.mount.kind, 'breadboard-flexible')
  assert.deepEqual(converted.mount.contacts, rigid.mount.contacts)
  assert.deepEqual(scene, snapshot)
})

// e2e/lab/native-mount.spec.ts covers native rigid/flexible reanchor, collision failure and Undo/reopen.
// Native rebuild coverage includes sealed-rebuild.test.ts and e2e/workbench/flexible-placement.spec.ts.
test('native mounted transforms preserve terminal identities and reject off-grid movement', () => {
  const topology = getBreadboardTopology(board.type)!
  const definition: NativeBoardChoice = {
    library: 'standard', board: topology.id, revision: 'r1', contacts: topology.contacts.map(item => item.contactId),
    catalog_contacts: Object.fromEntries(topology.contacts.map(item => [item.contactId, item.contactId])),
  }
  const pitchMm = topology.pitch / MM_TO_WORLD
  const [left, right] = [10, 14].map(column => getBreadboardContact(board.type, contact(column))!.localPosition)
  const pose = {
    translation_mm: [(left[0] + right[0]) / (2 * MM_TO_WORLD), left[1] / MM_TO_WORLD, left[2] / MM_TO_WORLD] as [number, number, number],
    rotation_xyzw: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number],
  }
  const mount: NativeAssembly['placements'][number] = {
    id: 'R', name: 'R', position: pose.translation_mm, local_pose: pose, movable: false, releasable: true,
    mount: { board: 'BB', mode: 'flexible', contacts: [
      { terminal: 'A', contact: contact(10) }, { terminal: 'B', contact: contact(14) },
    ] },
  }
  const support: NativeAssembly['placements'][number] = {
    id: 'BB', name: 'Board', position: [0, 0, 0], movable: true, local_pose: { ...pose, translation_mm: [0, 0, 0] },
    transform: [0, 0, 1, 0, 1, 0, -1, 0, 0],
  }
  const snapshot = structuredClone(mount)
  const translated = planNativeMountedContacts(mount, support, definition, [0, 0, -2 * pitchMm], 0, false)
  assert.deepEqual(translated.contacts.map(pin => [pin.terminal, pin.contact]), [['A', contact(12)], ['B', contact(16)]])
  const turned = planNativeMountedContacts(mount, support, definition, [0, 0, 0], 180, false)
  assert.deepEqual(turned.contacts.map(pin => [pin.terminal, pin.contact]), [['A', contact(14)], ['B', contact(10)]])
  assert.throws(() => planNativeMountedContacts(mount, support, definition, [0, 0, -pitchMm / 2], 0, false), /exact board contacts/)
  assert.deepEqual(mount, snapshot)
})
// Capacitor replacement is covered by the native helper tests and e2e/workbench/flexible-placement.spec.ts.
