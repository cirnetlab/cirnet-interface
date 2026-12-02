import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { normalizeComponentProperties } from '../../src/data/componentProperties'
import { getPartForType } from '../../src/data/partCatalog'
import { validateProperties } from '../../src/data/editorCatalog'
import { ribbonGroups } from '../../src/data/ribbon'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import type { DesignEdit, NativeComponentVariant, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import { mountProjectView } from '../application/nativeRecoveryFixtures'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'

test('generic enum/color design values are validated without coercing or removing unknown metadata', () => {
  const valid = { color: '#42b567', forwardVoltageVolts: 2.1, maxCurrentAmps: .015, custom: { note: 'keep' } }
  assert.deepEqual(normalizeComponentProperties('GENERIC_LED', valid), valid)
  for (const patch of [{ color: 'green' }, { color: '#ffffff\n' }, { maxCurrentAmps: 0 }, { forwardVoltageVolts: Infinity }, { maxCurrentAmps: '20 mA' }]) {
    assert.throws(() => normalizeComponentProperties('GENERIC_LED', { ...valid, ...patch }))
  }
  for (const [type, properties] of [['GENERIC_BUZZER', { buzzerType: 'ACTIVE' }], ['GENERIC_BJT', { transistorType: 'PNP' }]] as const) {
    assert.doesNotThrow(() => validateProperties(type, properties))
    assert.throws(() => validateProperties(type, { ...properties, [type === 'GENERIC_BJT' ? 'transistorType' : 'buzzerType']: 'unsupported' }))
  }
  assert.throws(() => normalizeComponentProperties('GENERIC_CAPACITOR', { capacitorType: 'ELECTROLYTIC' }))
  assert.deepEqual(normalizeComponentProperties('LED_LTL307EE', { color: 'legacy arbitrary metadata' }), { color: 'legacy arbitrary metadata' })
  assert.deepEqual(normalizeComponentProperties('GENERIC_IMPORTED_CUSTOM', { color: 'opaque custom field' }), { color: 'opaque custom field' })
})

test('normal palette exposes independent ceramic and electrolytic capacitors while keeping logic search entries', () => {
  assert.deepEqual(ribbonGroups.find(group => group.id === 'passive')!.items.map(item => [item.type, item.name]), [['GENERIC_RESISTOR', 'Resistor'], ['GENERIC_CAPACITOR', 'Ceramic Capacitor'], ['GENERIC_CAPACITOR_ELECTROLYTIC', 'Electrolytic Capacitor']])
  assert.deepEqual(ribbonGroups.find(group => group.id === 'active')!.items.map(item => item.name), ['Transistor', 'Diode', 'Zener Diode'])
  assert.deepEqual(ribbonGroups.find(group => group.id === 'output')!.items.map(item => item.name), ['LED', 'Buzzer'])
  assert.ok(ribbonGroups.find(group => group.id === 'logic')!.items.some(item => item.type === 'SN74HC08N'))
})

test('capacitor value updates preserve the armed family, placement epoch and selected anchor', () => {
  setActivePinia(createPinia())
  const workspace = useWorkspaceStore()
  workspace.armPlacement('GENERIC_CAPACITOR')
  const epoch = workspace.placementEpoch
  workspace.pendingPort = 'board.a1'
  workspace.updatePlacementProperties({ capacitanceFarads: 47e-6 })
  assert.equal(workspace.placementEpoch, epoch)
  assert.equal(workspace.placementType, 'GENERIC_CAPACITOR')
  assert.equal(workspace.pendingPort, 'board.a1')
  assert.equal(workspace.selectedModuleId, null)
  const before = JSON.stringify(workspace.placementProperties)
  assert.throws(() => workspace.updatePlacementProperties({ capacitanceFarads: '' }))
  assert.equal(JSON.stringify(workspace.placementProperties), before)
  assert.throws(() => workspace.updatePlacementProperties({ capacitorType: 'ELECTROLYTIC' }, 'GENERIC_CAPACITOR_ELECTROLYTIC'), /Passive/)
  assert.equal(JSON.stringify(workspace.placementProperties), before)
  assert.throws(() => workspace.updatePlacementProperties({ color: '#ffffff' }, 'GENERIC_LED'), 'unrelated design changes require a new Add session')
  assert.equal(workspace.placementType, 'GENERIC_CAPACITOR')
  workspace.armPlacement('GENERIC_LED'); assert.equal(workspace.placementEpoch, epoch + 1)
})

test('untouched long-precision resistor Update preserves the exact SI number', async () => {
  const pinia = createPinia(); setActivePinia(pinia)
  const value = 12345.678901234567
  let patch: Record<string, unknown> | undefined
  const view = mountSfc(await loadSfc('components/editor/ComponentPropertiesForm.vue'), pinia, {
    module: { id: 'R', type: 'RESISTOR_AXIAL', properties: { resistanceOhms: value, powerWatts: .25, tolerancePercent: 1 } },
    descriptor: getPartForType('RESISTOR_AXIAL'), onUpdate: (next: Record<string, unknown>) => { patch = next },
  })
  try {
    dispatch(view.find('button', 'aria-label', 'Update component properties'), 'onClick')
    assert.equal(patch?.resistanceOhms, value)
  } finally { view.app.unmount() }
})

test('native catalog requests select distinct ceramic and electrolytic variants and place only on confirmation', async () => {
  const design: NativeSchematic = { kind: 'schematic', sheets: [{ id: 'main', name: 'Main' }], symbols: [], points: [], wires: [] }
  const variants: NativeComponentVariant[] = ['GENERIC_CAPACITOR', 'GENERIC_CAPACITOR_ELECTROLYTIC'].map(type => ({
    library: 'parts', component: type, revision: 'r2', variant: 'compact', catalog_type: type,
    name: type, library_name: 'Parts', inputs: [], controls: [],
  }))
  const component = await loadSfc('components/workbench/execution/NativeSchematicEditor.vue')
  for (const selected of variants) {
    const edits: DesignEdit[] = []
    const view = mountProjectView(component, createPinia(), {
      design, variants, disabled: false, requestedPart: { type: selected.catalog_type },
      onEdit: (edit: DesignEdit) => edits.push(edit),
    })
    try {
      await nextTick()
      const place = view.button('Place on sheet')
      assert.equal(place?.props.disabled, false)
      assert.deepEqual(edits.slice(), [])
      dispatch(place!, 'onClick')
      const [edit] = edits
      assert.equal(edits.length, 1)
      assert.equal(edit.kind, 'place_component')
      if (edit.kind === 'place_component') {
        assert.equal(edit.placement.component, selected.component)
        assert.equal(edit.placement.revision, 'r2')
        assert.equal(edit.placement.variant, 'compact')
        assert.equal(edit.placement.sheet, 'main')
        assert.equal(edit.placement.reference, 'U1')
      }
      assert.deepEqual(design.symbols, [])
    } finally { view.app.unmount() }
  }
})
