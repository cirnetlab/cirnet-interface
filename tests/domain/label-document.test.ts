import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import type { DesignEdit, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import { dispatch, loadSfc } from '../helpers/vueSfc'
import { mountProjectView } from '../application/nativeRecoveryFixtures'

test('sheet annotation authoring retains exact Unicode, stable identity and position in a single native edit', async context => {
  Object.defineProperties(globalThis, {
    Document: { configurable: true, value: class Document {} },
    ShadowRoot: { configurable: true, value: class ShadowRoot {} },
  })
  context.after(() => {
    Reflect.deleteProperty(globalThis, 'Document')
    Reflect.deleteProperty(globalThis, 'ShadowRoot')
  })
  const design: NativeSchematic = {
    kind: 'schematic', sheets: [{ id: 'main', name: 'Main' }], symbols: [], points: [], wires: [],
    annotations: [{ id: 'note', sheet: 'main', position: ['1000', '-2000'], text: 'Saved note' }],
  }
  const before = structuredClone(design), edits: DesignEdit[] = []
  const view = mountProjectView(await loadSfc('components/workbench/execution/NativeSchematicEditor.vue'), createPinia(), {
    design, variants: [], disabled: false, onEdit: (edit: DesignEdit) => edits.push(edit),
  })
  const input = view.all().find(node => node.tag === 'textarea')!
  Object.assign(input, { focus() {} })
  try {
    dispatch(view.find('text', 'class', 'native-annotation'), 'onClick')
    await nextTick()
    view.input(input, 'Điện áp < 5 V\nDòng điện ổn định')
    await nextTick()
    assert.deepEqual(edits, [])
    dispatch(view.button('Save annotation')!, 'onClick')
    assert.deepEqual(edits, [{ kind: 'set_annotation', id: 'note', sheet: 'main', position_nm: [1000, -2000],
      text: 'Điện áp < 5 V\nDòng điện ổn định' }])
    assert.deepEqual(design, before)
    dispatch(view.button('Delete annotation')!, 'onClick')
    assert.deepEqual(edits.at(-1), { kind: 'remove_annotation', id: 'note' })
  } finally { view.app.unmount() }
})
