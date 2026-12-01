import assert from 'node:assert/strict'
import test from 'node:test'
import { getPartDefinition, MM_TO_WORLD, physicalDescriptorForPart } from '../../src/data/partCatalog'
import { getBreadboardTopology } from '../../src/electrical/connectivity/BreadboardTopology'
import { assertNativeClearance, nativeFlexiblePlacementGeometry, nativeRigidMount } from '../../src/electrical/mounting/nativeAssemblyGeometry'
import {
  bodiesOverlap, getMechanicalProfile, leadSegmentsIntersect, planFlexibleFootprint, resolveFlexibleFootprint,
} from '../../src/electrical/mounting/flexibleGeometry'
import type { NativeAssembly, NativeBoardChoice } from '../../src/components/workbench/execution/nativeDesign'

const type = 'BREADBOARD'
const catalog = getBreadboardTopology(type)!
const resistor = getPartDefinition('GENERIC-RESISTOR-AXIAL', 7)!
const mountingBoard: NativeAssembly['placements'][number] = {
  id: 'board', name: 'Breadboard', position: [30, 4, -27],
  board: { id: 'breadboard-830-v1', revision: 'r1', library: 'parts' },
  local_pose: { translation_mm: [30, 4, -27], rotation_xyzw: [0, 2 ** -.5, 0, 2 ** -.5], scale: [1, 1, 1] },
  transform: [0, 0, 1, 0, 1, 0, -1, 0, 0], movable: false,
}
const escapeContact = (id: string) => id.replaceAll('_', '_u').replaceAll(':', '_c')
const contactIds = Object.fromEntries(catalog.contacts.map(row => [escapeContact(row.contactId), row.contactId]))
const definition: NativeBoardChoice = {
  library: 'parts', board: 'breadboard-830-v1', revision: 'r1',
  contacts: Object.keys(contactIds), catalog_contacts: contactIds,
}

test('rigid native mounting checks all terminals and world geometry on a rotated board', () => {
  const native = nativeRigidMount(resistor, mountingBoard, definition, 'terminal_cA_c01', 0)
  assert.deepEqual(native.contacts.map(row => row.contact), ['terminal_cA_c01', 'terminal_cA_c04'])
  const socket = catalog.contacts.find(contact => contact.contactId === 'terminal:A:01')!.localPosition
  const tip = { x: 30 * MM_TO_WORLD + socket[2], y: (4 - 3) * MM_TO_WORLD + .330, z: -27 * MM_TO_WORLD - socket[0] }
  assert.ok(native.geometry.leads.some(({ end }) => Math.hypot(end.x - tip.x, end.y - tip.y, end.z - tip.z) < 1e-7))
})

test('native socket candidates reject another component body without sharing a contact', () => {
  const first = nativeRigidMount(resistor, mountingBoard, definition, 'terminal_cA_c01', 0)
  const overlapping = nativeRigidMount(resistor, mountingBoard, definition, 'terminal_cA_c02', 0)
  assert.equal(first.contacts.some(a => overlapping.contacts.some(b => a.contact === b.contact)), false)
  assert.throws(() => assertNativeClearance('R2', overlapping.geometry, [{ id: 'R1', geometry: first.geometry }]), /would intersect/)
  const clear = nativeRigidMount(resistor, mountingBoard, definition, 'terminal_cA_c08', 0)
  assert.doesNotThrow(() => assertNativeClearance('R2', clear.geometry, [{ id: 'R1', geometry: first.geometry }]))
  assert.doesNotThrow(() => assertNativeClearance('R1', first.geometry, [{ id: 'R1', geometry: first.geometry }]))
})

test('native flexible clearances detect collision between metallic leads with disjoint bodies', () => {
  const part = getPartDefinition('GENERIC-RESISTOR-AXIAL', 2)!
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))!
  const place = (start: string, end: string, extended = false) => {
    const fit = planFlexibleFootprint(part, profile, type, start, end)
    if (extended) {
      fit.position.y = .47041732283464566
      fit.leads[0].controlPoints = [
        { x: -2.927952755905512, y: fit.position.y, z: -.455 },
        { x: -2.927952755905512, y: .6, z: -.455 },
        { x: -2.927952755905512, y: .6, z: -.095 },
        { x: -2.86, y: .37, z: -.095 },
        { x: -2.86, y: .36, z: -.455 },
      ]
      fit.leads[1].controlPoints = [{ x: -2.34, y: fit.position.y, z: -.455 }]
    }
    const paths = resolveFlexibleFootprint(part, profile, type, fit.contacts, fit.leads, fit, true, fit.template)
    return nativeFlexiblePlacementGeometry(part, paths, mountingBoard)
  }
  const existing = place('terminal:C:10', 'terminal:C:14', true)
  const crossing = place('terminal:E:10', 'terminal:E:14')
  assert.equal(bodiesOverlap(existing.body, crossing.body), false)
  assert.equal(leadSegmentsIntersect(existing.leads, crossing.leads), true)
  assert.throws(() => assertNativeClearance('R2', crossing, [{ id: 'R1', geometry: existing }]), /would intersect/)
  const clear = place('terminal:E:20', 'terminal:E:24')
  assert.doesNotThrow(() => assertNativeClearance('R2', clear, [{ id: 'R1', geometry: existing }]))
})
