import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeComponentProperties } from '../../src/data/componentProperties'
import { historicalPartCatalog, physicalDescriptorForPart } from '../../src/data/partCatalog'
import { solveMounting } from '../../src/electrical/mounting/mounting'
import { packagePinAnchor } from '../../src/three/package/PackageModel'

const board = { id: 'BB', type: 'BREADBOARD' }
const appearance = { leadForm: 'offset-s', leadLengthMm: 2, bodyLiftMm: 3 }

test('electrical property normalization retains formed lead appearance and every mounted pin position', () => {
  for (const [type, patch] of [
    ['RESISTOR_AXIAL', { resistanceOhms: 470 }],
    ['CAPACITOR_CERAMIC', { capacitanceFarads: 22e-9 }],
    ['CAPACITOR_ELECTROLYTIC', { capacitanceFarads: 22e-6 }],
  ] as const) {
    const historical = historicalPartCatalog.filter(part => part.editorType === type).sort((a, b) => a.revision - b.revision)[0]!
    const fitted = solveMounting(type, { x: 1, y: .309, z: .585 }, 0, [board], 'P', physicalDescriptorForPart(historical))
    assert.ok(fitted?.valid, fitted?.reason)
    const component = { id: 'P', type, mount: fitted.mount, properties: { ...appearance, extension: { keep: true } } }
    const before = structuredClone(component)
    const edited = { ...component, properties: normalizeComponentProperties(type, { ...component.properties, ...patch }) }
    assert.deepEqual(edited.properties, { ...before.properties, ...patch })
    assert.deepEqual(edited.mount, before.mount)
    assert.deepEqual(component, before)
    for (const pin of historical.package.pins) {
      const original = packagePinAnchor(type, pin.id, component, [board, component])
      const updated = packagePinAnchor(type, pin.id, edited, [board, edited])
      assert.ok(original && updated)
      assert.ok(original.distanceTo(updated) < 1e-12, `${type}/${pin.id}`)
    }
  }
})

test('component property normalization rejects invalid lead bounds and dependent form fields without mutation', () => {
  const properties = { resistanceOhms: 470, ...appearance }
  const before = structuredClone(properties)
  for (const patch of [{ bodyLiftMm: -1 }, { leadLengthMm: 5 }, { leadForm: 'random' }, { leadForm: 'straight', leadLengthMm: 1 }, { leadForm: 'straight' }]) {
    const invalid = { ...properties, ...patch }, snapshot = structuredClone(invalid)
    assert.throws(() => normalizeComponentProperties('RESISTOR_AXIAL', invalid))
    assert.deepEqual(invalid, snapshot)
    assert.deepEqual(properties, before)
  }
})

test.todo('Imported native lead appearance remains visible after an electrical property commit, Undo/Redo and reopen without changing the mount or its bonds')
