import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getPartForType, historicalPartCatalog, MM_TO_WORLD, physicalDescriptorForPart, type PinnedPartDescriptor } from '../../src/data/partCatalog'
import { solveMounting } from '../../src/electrical/mounting/mounting'
import { bodiesOverlap, moduleBodyEnvelope, moduleLeadsHitBody, moduleLeadsIntersect, moduleRigidLeadSegments, solveFlexibleMount } from '../../src/electrical/mounting/flexibleGeometry'
import { fixedPackageLeadPath, packageFeedthroughPoints, rigidPackageLeadSegments, rigidPackageLeadStations } from '../../src/electrical/mounting/rigidPackageLeads'
import type { ComponentPose } from '../../src/types/circuit'
import rigidParity from '@cirnet/contracts/fixtures/rigid-leads-parity.json' with { type: 'json' }

type SegmentFixture = { start: number[]; end: number[]; radiusMm: number }
const parity = rigidParity as unknown as {
  geometry: { type: string; descriptor: PinnedPartDescriptor; pins: { pinId: string; stations: { position: number[]; tangent: number[]; widthMm: number; thicknessMm: number }[]; segments: SegmentFixture[] }[] }[]
  fixedGeometry: { type: string; descriptor: PinnedPartDescriptor; pins: { pinId: string; pointsMm: number[][]; samplesMm: number[][]; lengthMm: number; bendRadiiMm: number[]; sampleErrorMm: number; segments: SegmentFixture[] }[] }[]
  cases: { id: string; valid: boolean; graph: { modules: ComponentPose[] } }[]
}

const board: ComponentPose = { id: 'BB', type: 'BREADBOARD', position: { x: 0, y: 0, z: 0 } }
function mounted(type: string): ComponentPose {
  const candidate = solveMounting(type, { x: 0, y: 0, z: 0 }, 0, [board], 'RIGID')
  assert.ok(candidate?.valid, candidate?.reason)
  return { id: 'RIGID', type, mount: candidate.mount }
}
function bodyOf(component: ComponentPose, scene: ComponentPose[]) {
  const body = moduleBodyEnvelope(component, scene)
  assert.ok(body, component.id)
  return body
}

test('physical validation rejects the reproduced free resistor body intersecting a shaped DIP shoulder', () => {
  const dip = mounted('SN74HC08N'), resistor: ComponentPose = { id: 'R', type: 'GENERIC_RESISTOR', physicalDescriptor: physicalDescriptorForPart(getPartForType('GENERIC_RESISTOR')!), position: { x: -.39, y: .3490748031496063, z: .2200787401574803 } }
  const scene = [board, dip, resistor], resistorBody = bodyOf(resistor, scene)
  assert.equal(bodiesOverlap(bodyOf(dip, scene), resistorBody), false)
  assert.equal(moduleLeadsHitBody(dip, scene, resistorBody), true)
  const historical = historicalPartCatalog.filter(part => part.editorType === dip.type).sort((a, b) => a.revision - b.revision)[0]!
  const old = solveMounting(dip.type, { x: 0, y: 0, z: 0 }, 0, [board], 'RIGID', physicalDescriptorForPart(historical))!
  assert.equal(old.valid, true, old.reason)
  const unshaped = { ...dip, mount: old.mount }
  assert.equal(moduleLeadsHitBody(unshaped, [board, unshaped, resistor], resistorBody), false,
    'unshaped historical rigid packages retain their accepted geometry rules')
})

test('flexible placement considers the actual rigid DIP shoulder as a body obstacle', () => {
  const baseline = solveFlexibleMount('GENERIC_RESISTOR', board.id, 'terminal:C:10', 'terminal:C:13', [board])
  assert.ok(baseline.valid, baseline.reason)
  const center = baseline.geometry!.position, dip: ComponentPose = {
    id: 'DIP', type: 'SN74HC08N', physicalDescriptor: physicalDescriptorForPart(getPartForType('SN74HC08N')!),
    position: { x: center.x + .39, y: center.y - .1219645669291339, z: center.z - .2200787401574803 },
  }
  const obstructed = solveFlexibleMount('GENERIC_RESISTOR', board.id, 'terminal:C:10', 'terminal:C:13', [board, dip])
  assert.equal(obstructed.valid, false, 'the body may clear the DIP body while intersecting its stamped metal')
  assert.match(obstructed.reason, /lead|intersect|overlap/i)
})

test('physical validation rejects rectangular TO-92 tail overlaps while their molded bodies stay separate', () => {
  const first = mounted('GENERIC_BJT'); assert.equal(first.mount?.kind, 'breadboard')
  if (first.mount?.kind !== 'breadboard') throw Error('Expected a rigid canonical mount.')
  const second: ComponentPose = {
    id: 'OTHER', type: 'GENERIC_BJT', physicalDescriptor: physicalDescriptorForPart(getPartForType('GENERIC_BJT')!),
    position: { x: first.mount.pose.position.x + 4.8 * MM_TO_WORLD, y: first.mount.pose.position.y, z: first.mount.pose.position.z },
  }
  const scene = [board, first, second]
  assert.equal(bodiesOverlap(bodyOf(first, scene), bodyOf(second, scene)), false)
  assert.equal(moduleLeadsIntersect(first, second, scene), true)
})

test('direct feedthrough builders reject nonfinite coordinates, normals, embed and malformed lead sections', () => {
  const cases = [
    (part: ReturnType<typeof getPartForType>) => { part!.package.shape!.leadExits[0]!.positionMm.x = NaN },
    (part: ReturnType<typeof getPartForType>) => { part!.package.shape!.leadExits[0]!.normal.x = NaN },
    (part: ReturnType<typeof getPartForType>) => { part!.package.shape!.embeddedDepthMm = Infinity },
    (part: ReturnType<typeof getPartForType>) => { part!.package.shape!.leadSection.widthMm = 0 },
    (part: ReturnType<typeof getPartForType>) => { part!.package.shape!.leadSection.thicknessMm = NaN },
    (part: ReturnType<typeof getPartForType>) => { part!.package.shape!.leadSection.shoulderWidthMm = -1 },
    (part: ReturnType<typeof getPartForType>) => { part!.package.bodyMm.y = Infinity },
    (part: ReturnType<typeof getPartForType>) => { part!.package.standoffMm = NaN },
  ]
  for (const mutate of cases) {
    const part = structuredClone(getPartForType('SN74HC08N')!); mutate(part)
    assert.throws(() => packageFeedthroughPoints(part, part.package.pins[0]!.id), /finite|positive|invalid/i)
  }
  const part = structuredClone(getPartForType('GENERIC_BJT')!); part.package.pins[0]!.positionMm.x = NaN
  assert.throws(() => rigidPackageLeadStations(part, part.package.pins[0]!), /finite|invalid/i)
})

test('new free fixed round and square package leads are obstacles outside their distinct bodies', () => {
  const free = (id: string, type: string, x: number): ComponentPose => ({ id, type, physicalDescriptor: physicalDescriptorForPart(getPartForType(type)!), position: { x: x * MM_TO_WORLD, y: 0, z: 0 } })
  const led = free('LED', 'GENERIC_LED', 0), resistor = free('R', 'GENERIC_RESISTOR', 5.08)
  assert.equal(moduleLeadsIntersect(led, resistor, [led, resistor]), true)
  for (const [first, second] of [
    [free('R1', 'GENERIC_RESISTOR', 0), free('R2', 'GENERIC_RESISTOR', 7.62)],
    [led, free('R', 'GENERIC_RESISTOR', 5.5)],
  ]) {
    const scene = [first, second]
    assert.equal(bodiesOverlap(bodyOf(first, scene), bodyOf(second, scene)), false, `${first.id}/${second.id}`)
    assert.equal(moduleLeadsIntersect(first, second, scene), true, `${first.id}/${second.id}`)
  }
})

test('Python and TypeScript share exact external molded stations, variable sections and conservative segment envelopes', () => {
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} differs from ${expected}`)
  for (const entry of parity.geometry) {
    const part = getPartForType(entry.type, entry.descriptor)!
    for (const fixture of entry.pins) {
      const lead = rigidPackageLeadStations(part, part.package.pins.find(pin => pin.id === fixture.pinId)!)
      assert.equal(lead.stations.length, fixture.stations.length)
      lead.stations.forEach((station, i) => {
        const expected = fixture.stations[i]!
        for (const [axis, j] of [['x', 0], ['y', 1], ['z', 2]] as const) {
          near(station.point[axis] / MM_TO_WORLD, expected.position[j]!)
          near(station.tangent[axis] / Math.hypot(station.tangent.x, station.tangent.y, station.tangent.z), expected.tangent[j]! / Math.hypot(...expected.tangent))
        }
        near(station.width / MM_TO_WORLD, expected.widthMm); near(lead.thickness / MM_TO_WORLD, expected.thicknessMm)
      })
    }
    const actual = rigidPackageLeadSegments(part), expected = entry.pins.flatMap(pin => pin.segments)
    assert.equal(actual.length, expected.length)
    actual.forEach((segment, i) => { for (const [axis, j] of [['x', 0], ['y', 1], ['z', 2]] as const) { near(segment.start[axis] / MM_TO_WORLD, expected[i]!.start[j]!); near(segment.end[axis] / MM_TO_WORLD, expected[i]!.end[j]!) } near(segment.radius / MM_TO_WORLD, expected[i]!.radiusMm) })
  }
})

test('all fixed two-pin families share Python line/arc samples, sampling error and real section radii', () => {
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} differs from ${expected}`)
  for (const entry of parity.fixedGeometry) {
    const part = getPartForType(entry.type, entry.descriptor)!
    for (const fixture of entry.pins) {
      const { path } = fixedPackageLeadPath(part, fixture.pinId)
      for (const [actual, expected] of [[path.points, fixture.pointsMm], [path.samples, fixture.samplesMm]] as const) {
        assert.equal(actual.length, expected.length)
        actual.forEach((point, i) => { for (const [axis, j] of [['x', 0], ['y', 1], ['z', 2]] as const) near(point[axis] / MM_TO_WORLD, expected[i]![j]!) })
      }
      near(path.length / MM_TO_WORLD, fixture.lengthMm); near(path.sampleError / MM_TO_WORLD, fixture.sampleErrorMm)
      assert.equal(path.bendRadii.length, fixture.bendRadiiMm.length); path.bendRadii.forEach((radius, i) => near(radius / MM_TO_WORLD, fixture.bendRadiiMm[i]!))
    }
    const actual = rigidPackageLeadSegments(part), expected = entry.pins.flatMap(pin => pin.segments)
    assert.equal(actual.length, expected.length)
    actual.forEach((segment, i) => { for (const [axis, j] of [['x', 0], ['y', 1], ['z', 2]] as const) { near(segment.start[axis] / MM_TO_WORLD, expected[i]!.start[j]!); near(segment.end[axis] / MM_TO_WORLD, expected[i]!.end[j]!) } near(segment.radius / MM_TO_WORLD, expected[i]!.radiusMm) })
  }
})

test('Python and TypeScript agree on shaped rigid body, mixed lead and legacy acceptance scenes', () => {
  for (const entry of parity.cases) {
    const scene = entry.graph.modules
    const parts = scene.filter(component => getPartForType(component.type, component.mount ?? component.physicalDescriptor))
    assert.ok(parts.length, entry.id)
    const [first, second] = parts
    if (!second) {
      assert.ok(first.mount, entry.id)
      assert.ok(moduleRigidLeadSegments(first, scene).length > 0, entry.id)
      assert.equal(entry.valid, true, entry.id)
      continue
    }
    const firstBody = bodyOf(first, scene), secondBody = bodyOf(second, scene)
    const intersects = bodiesOverlap(firstBody, secondBody) ||
      moduleLeadsHitBody(first, scene, secondBody) || moduleLeadsHitBody(second, scene, firstBody) ||
      moduleLeadsIntersect(first, second, scene)
    assert.equal(intersects, !entry.valid, entry.id)
  }
})
