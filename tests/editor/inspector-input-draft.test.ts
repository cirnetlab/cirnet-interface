import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { nextTick, reactive } from 'vue'
import type { DesignEdit, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'

test('native property input keeps pending text through an unrelated render and resets on a different selection', async () => {
  const identity = { library: 'parts', component: 'resistor', revision: 'r1', variant: 'axial' }
  const design = reactive<NativeSchematic>({
    kind: 'schematic', sheets: [{ id: 'main', name: 'Main' }], points: [], wires: [],
    symbols: ['R1', 'R2'].map((reference, index) => ({
      ...identity, instance: reference, placement: 'unit', reference, sheet: 'main', position: [String(index * 10), '0'],
    })),
    instances: ['R1', 'R2'].map((reference, index) => ({
      ...identity, id: reference, reference,
      parameters: [{ id: 'resistance', unit: 'ohm', value: index ? '1000' : '330' }],
    })),
  })
  const edits: DesignEdit[] = []
  const view = mountSfc(await loadSfc('components/workbench/execution/NativeSchematicEditor.vue'), createPinia(), {
    design, variants: [], disabled: false, onEdit: (edit: DesignEdit) => edits.push(edit),
  })
  const select = async (reference: string) => {
    dispatch(view.find('button', 'aria-label', reference + ' (unit)'), 'onClick')
    await nextTick()
    return view.find('input', 'inputmode', 'decimal')
  }
  try {
    const first = await select('R1')
    assert.equal(first.props.value, '330')
    let validity = '', reports = 0
    const target = { value: '470.5', setCustomValidity(message: string) { validity = message }, reportValidity() { reports++ } }
    const onInput = first.props.onInput as (event: { target: typeof target }) => void
    const onChange = first.props.onChange as (event: { target: typeof target }) => void
    onInput({ target })
    design.annotations = [{ id: 'note', text: 'Unrelated annotation', position: ['5', '5'], sheet: 'main' }]
    await nextTick()
    assert.equal(view.find('input', 'inputmode', 'decimal'), first)
    assert.equal(first.props.value, '470.5')
    assert.deepEqual(edits, [])
    assert.equal(design.instances?.[0].parameters[0].value, '330')
    target.value = ''; onChange({ target })
    assert.match(validity, /finite decimal/)
    assert.equal(reports, 1)
    assert.deepEqual(edits, [])
    target.value = '470.5'; onInput({ target }); onChange({ target })
    assert.deepEqual(edits, [{ kind: 'set_component_parameter', instance: 'R1', parameter: 'resistance', unit: 'ohm', value: '470.5' }])
    target.value = '999'; onInput({ target })
    assert.equal((await select('R2')).props.value, '1000')
    assert.equal((await select('R1')).props.value, '330')
  } finally { view.app.unmount() }
})
