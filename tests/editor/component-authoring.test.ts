import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { Mesh, MeshStandardMaterial } from 'three'
import { ribbonGroups } from '../../src/data/ribbon'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'
import { getPartForType } from '../../src/data/partCatalog'
import { nativePlacement, wireHarness } from '../helpers/wireHarness'
import type { NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'

test('native assembly paints authored resistor bands without rebuilding the package or unrelated instances', async () => {
  const type = 'GENERIC_RESISTOR', part = getPartForType(type)!
  const identity = { component: part.id, revision: 'r' + part.revision, library: 'cirnet-standard', variant: 'standard' }
  const resistor = { ...nativePlacement('R', type), physical: true, schematic_instance: 'R',
    component: { id: part.id, revision: identity.revision, library: identity.library, variant: identity.variant } }
  const other = { ...nativePlacement('OTHER', type, { x: 3, y: 0, z: 0 }), component: resistor.component }
  const drawing = (value: string): NativeSchematic => ({
    kind: 'schematic', sheets: [], symbols: [], points: [], wires: [],
    instances: [{ ...identity, id: 'R', reference: 'R1', parameters: [{ id: 'resistance', value, unit: 'ohm' }] }],
  })
  const harness = await wireHarness({ tool: 'select', drawing: drawing('330'),
    design: { kind: 'assembly', placements: [resistor, other] } })
  const root = harness.manager.scene.getObjectByName('native-assembly')!
  const model = (id: string) => root.children.find(child => child.userData.assemblyId === id)!
  try {
    const otherModel = model(other.id)
    const before = model(resistor.id), body = before.getObjectByName('package-body')
    assert.ok(body)
    for (const [value, expected] of [[1000, ['704725','1c1d20','1c1d20','704725','704725']],
      [4700, ['e9c83e','824986','1c1d20','704725','704725']]] as const) {
      harness.drawing.value = drawing(String(value))
      await harness.sync()
      const changed = model(resistor.id)
      assert.equal(changed, before)
      assert.equal(changed.getObjectByName('package-body'), body)
      const bands = changed.children.filter(child => child.userData.resistorBand)
      assert.deepEqual(bands.map(mesh => ((mesh as Mesh).material as MeshStandardMaterial).color.getHexString()), expected)
      assert.equal(model(other.id), otherModel)
    }
  } finally { harness.dispose() }
})

test('normal palette hides legacy-only groups while existing physical definitions retain identity', () => {
  for (const id of ['memory', 'logical-tools', 'embedded']) assert.equal(ribbonGroups.some(group => group.id === id), false, id)
  assert.ok(ribbonGroups.some(group => group.id === 'arithmetic'))
  assert.equal(getPartForType('LED_LTL307EE')?.simulation, undefined)
  assert.ok(getPartForType('LED_LTL307EE')?.package)
})

test('resistor form commits one complete update and does not interpret empty text as zero', async () => {
  const type = 'RESISTOR_AXIAL', properties = { resistanceOhms: 330, powerWatts: .25, tolerancePercent: 1 }
  const patches: Record<string, unknown>[] = []
  const view = mountSfc(await loadSfc('components/editor/ComponentPropertiesForm.vue'), createPinia(), {
    module: { id: 'R', type, properties }, descriptor: getPartForType(type),
    onUpdate: (patch: Record<string, unknown>) => patches.push(patch),
  })
  try {
    dispatch(view.find('input', 'aria-label', 'Resistance'), 'onInput', '1')
    dispatch(view.find('select', 'aria-label', 'Resistance unit'), 'onChange', 'kΩ')
    dispatch(view.find('input', 'aria-label', 'Power rating'), 'onInput', '.5')
    dispatch(view.find('button', 'aria-label', 'Update component properties'), 'onClick')
    await nextTick()
    assert.equal(patches.length, 1)
    assert.equal(patches[0].resistanceOhms, 1000)
    assert.equal(patches[0].powerWatts, .5)
    dispatch(view.find('input', 'aria-label', 'Resistance'), 'onInput', '')
    dispatch(view.find('button', 'aria-label', 'Update component properties'), 'onClick')
    await nextTick()
    assert.equal(patches.length, 1)
    assert.ok(view.all().some(node => node.props.role === 'alert'))
    assert.equal(properties.resistanceOhms, 330)
  } finally { view.app.unmount() }
})
