import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import type { DesignEdit, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import { getPartForType, historicalPartCatalog, physicalDescriptorForPart } from '../../src/data/partCatalog'
import { createPackageThumbnailCache } from '../../src/three/PackageThumbnails'
import { dispatch, loadSfc, mountSfc } from '../helpers/vueSfc'

const leadSettings = { leadForm: 'offset-s', leadLengthMm: 2, bodyLiftMm: 3 }

test('production thumbnail requests retain the exact historical lead appearance and leave defaults intact', async () => {
  const type = 'RESISTOR_AXIAL'
  const part = historicalPartCatalog.filter(part => part.editorType === type).sort((a, b) => a.revision - b.revision)[0]!
  const properties = { resistanceOhms: 330, powerWatts: .25, tolerancePercent: 1, ...leadSettings, extension: { retain: true } }
  const snapshot = structuredClone(properties), defaults = structuredClone(getPartForType(type)!.editor.defaults)
  let appearance: Record<string, unknown> | undefined
  const cache = createPackageThumbnailCache({
    scheduleTask(callback) { queueMicrotask(callback); return () => {} },
    createRenderer: () => ({
      render(model) {
        appearance = JSON.parse(model.userData.signature)[1]
        return 'data:image/png;base64,preview'
      },
      dispose() {},
    }),
  })
  const lease = cache.acquire(type, properties, { module: { id: 'R', type, properties, physicalDescriptor: physicalDescriptorForPart(part) } })
  try {
    assert.equal(await lease.ready, 'data:image/png;base64,preview')
    assert.ok(appearance)
    for (const [key, value] of Object.entries(leadSettings)) assert.equal(appearance[key], value)
    assert.deepEqual(properties, snapshot)
    assert.deepEqual(getPartForType(type)!.editor.defaults, defaults)
  } finally { lease.release(); cache.dispose?.() }
})

test('the native schematic form emits one exact engineering-value edit and exposes no manual lead form', async () => {
  const identity = { library: 'parts', component: 'resistor', revision: 'r1', variant: 'axial' }
  const design: NativeSchematic = {
    kind: 'schematic', sheets: [{ id: 'main', name: 'Main' }], points: [], wires: [],
    symbols: [{ ...identity, instance: 'R', placement: 'unit', reference: 'R1', sheet: 'main', position: ['0', '0'] }],
    instances: [{ ...identity, id: 'R', reference: 'R1', parameters: [{ id: 'resistance', unit: 'ohm', value: '330' }] }],
  }
  const before = structuredClone(design), emitted: DesignEdit[] = []
  const view = mountSfc(await loadSfc('components/workbench/execution/NativeSchematicEditor.vue'), createPinia(),
    { design, variants: [], disabled: false, onEdit: (edit: DesignEdit) => emitted.push(edit) })
  try {
    await nextTick()
    dispatch(view.find('button', 'aria-label', 'R1 (unit)'), 'onClick')
    await nextTick()
    assert.match(view.text(), /Electrical properties for R1/)
    for (const label of ['Edit leads', 'Update lead shape', 'Extra lead length', 'Body lift', 'Lead form']) {
      assert.equal(view.all().some(node => node.props['aria-label'] === label || node.text === label), false)
    }
    const input = view.find('input', 'inputmode', 'decimal')
    let validity = '', reported = 0
    const target = { value: 'invalid', setCustomValidity(message: string) { validity = message }, reportValidity() { reported++ } }
    const change = input.props.onChange as (event: { target: typeof target }) => void
    change({ target })
    assert.match(validity, /finite decimal/)
    assert.equal(reported, 1)
    assert.deepEqual(emitted, [])
    target.value = '330'; change({ target })
    assert.deepEqual(emitted, [])
    target.value = '1.5e3'; change({ target })
    assert.deepEqual(emitted, [{ kind: 'set_component_parameter', instance: 'R', parameter: 'resistance', unit: 'ohm', value: '1.5e3' }])
    assert.deepEqual(design, before)
  } finally { view.app.unmount() }
})

test.todo('Add from a configured existing component creates a separate native draft using its electrical values while retaining the original revision')
