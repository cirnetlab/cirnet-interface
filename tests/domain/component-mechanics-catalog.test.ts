import { test } from 'node:test'
import assert from 'node:assert/strict'
import historicalFixture from '@cirnet/contracts/fixtures/component-mechanics-legacy.json' with { type: 'json' }
import { componentDesignTransition, getPartDefinition, getPartForModule, getPartForType, MM_TO_WORLD, physicalDescriptorForPart } from '../../src/data/partCatalog'
import { buildComponent, buildComponentVisual, disposeObject } from '../../src/three/ComponentModel'
import { packagePinAnchor } from '../../src/three/package/PackageModel'
import type { ComponentPose } from '../../src/types/circuit'

test('historical free generic packages retain their body dimensions and pin spacing', () => {
  for (const [type, body, span] of [['GENERIC_RESISTOR', [6.5, 2.5, 2.5], 10.16], ['GENERIC_CAPACITOR_ELECTROLYTIC', [10, 12.5, 10], 5.08]] as const) {
    const component = { id: 'M', type, position: { x: 2, y: 0, z: 3 }, properties: { opaque: { keep: true } } }
    const snapshot = structuredClone(component)
    const model = buildComponent(component)
    try {
      assert.deepEqual(model.userData.size, body.map(mm => mm * MM_TO_WORLD))
      const pins = type === 'GENERIC_RESISTOR' ? ['A', 'B'] : ['PLUS', 'MINUS']
      assert.ok(Math.abs(packagePinAnchor(type, pins[0]!, component)!.distanceTo(packagePinAnchor(type, pins[1]!, component)!) / MM_TO_WORLD - span) < 1e-8)
      assert.deepEqual(component, snapshot)
    } finally { disposeObject(model) }
  }
})

test('the current generic resistor selection renders the exact compact native catalog package', () => {
  const part = getPartForType('GENERIC_RESISTOR')!
  assert.deepEqual(physicalDescriptorForPart(part), { version: 1, partId: 'GENERIC-RESISTOR-AXIAL', partRevision: 7, packageId: 'GENERIC-AXIAL-R49-762-BBI3', packageRevision: 2 })
  assert.equal(getPartDefinition(part.id, 7), part)
  const model = buildComponentVisual({ id: 'R', type: part.editorType }, part)
  try { assert.deepEqual(model.userData.size, [4.9, 1.75, 1.75].map(mm => mm * MM_TO_WORLD)) }
  finally { disposeObject(model) }
})

test('the electrolytic capacitor catalog selection has its own package and polarized terminals', () => {
  const part = getPartForType('GENERIC_CAPACITOR_ELECTROLYTIC')!
  assert.deepEqual(physicalDescriptorForPart(part), { version: 1, partId: 'GENERIC-CAPACITOR-ELECTROLYTIC', partRevision: 4, packageId: 'GENERIC-RADIAL-D63-H11-254-BBI3', packageRevision: 3 })
  assert.deepEqual(part.package.pins.map(pin => pin.id), ['PLUS', 'MINUS'])
  assert.throws(() => componentDesignTransition('GENERIC_CAPACITOR', { capacitorType: 'ELECTROLYTIC' }), /choose the capacitor family/i)
})

test.todo('Native capacitor design replacement pins the target package, remaps A/B to PLUS/MINUS, and round-trips atomically')

test('historical manual flexible pose and controls render with their pinned body dimensions', () => {
  const components = structuredClone(historicalFixture.modules) as ComponentPose[]
  const snapshot = structuredClone(components)
  const component = components[1]!, part = getPartForModule(component)!
  assert.equal(part.revision, 1)
  assert.equal(part.package.bodyMm.x, 6.5)
  const model = buildComponent(component, components)
  try {
    assert.equal(model.userData.definitionId, part.id)
    assert.deepEqual(model.userData.size, [6.5, 2.5, 2.5].map(mm => mm * MM_TO_WORLD))
    assert.equal(model.getObjectByName('flexible-rigid-body')!.scale.lengthSq(), 3)
    assert.deepEqual(components, snapshot)
  } finally { disposeObject(model) }
})
