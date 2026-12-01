import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { defaultLabelProperties } from '../../src/data/labelProperties'
import { dispatch, loadSfc, mountSfc, type HostNode } from '../helpers/vueSfc'

// Invoke the compiled production v-model assignment at the minimal host boundary.
const enter = (node: HostNode, value: string | number) => {
  // A native text input updates the element value before Vue's v-model listener.
  Object.assign(node, { value })
  ;(node.props['onUpdate:modelValue'] as (value: string | number) => void)(value)
}
const escape = (node: HostNode) => (node.props.onKeydown as (event: unknown) => void)({ key: 'Escape', stopPropagation() {}, preventDefault() {} })

test('Escape in the armed Label input cancels placement without emitting an edit', async () => {
  const updates: Record<string, unknown>[] = []
  let cancellations = 0
  const view = mountSfc(await loadSfc('components/editor/LabelPropertiesForm.vue'), createPinia(), {
    placing: true,
    onUpdate: (patch: Record<string, unknown>) => updates.push(patch),
    onCancel: () => cancellations++,
  })
  const input = view.find('textarea', 'aria-label', 'Label text')
  Object.assign(input, { focus() {}, select() {} })
  try {
    await nextTick()
    enter(input, 'Discard this draft')
    escape(view.find('section', 'aria-label', 'Label properties'))
    assert.equal(cancellations, 1)
    assert.deepEqual(updates, [])
  } finally { view.app.unmount() }
})

test('Escape while editing a placed Label resets its draft without emitting cancellation or a property update', async () => {
  const emitted: Record<string, unknown>[] = [], cancellations: true[] = []
  const view = mountSfc(await loadSfc('components/editor/LabelPropertiesForm.vue'), createPinia(), {
    properties: { ...defaultLabelProperties, text: 'Saved note', boardId: 'B' },
    onUpdate: (patch: Record<string, unknown>) => emitted.push(patch), onCancel: () => cancellations.push(true),
  })
  try {
    enter(view.find('textarea', 'aria-label', 'Label text'), 'Uncommitted change')
    escape(view.find('section', 'aria-label', 'Label properties'))
    assert.equal(emitted.length, 0); assert.equal(cancellations.length, 0)
    dispatch(view.find('button', 'aria-label', 'Update Label'), 'onClick')
    assert.equal(emitted[0]!.text, 'Saved note', 'the next Update reads the reset draft')
  } finally { view.app.unmount() }
})

test('Label form updates Unicode multiline text and preserves custom formatting', async () => {
  const properties = { ...defaultLabelProperties, text: 'Old note', fontSizeMm: 4.5, textColor: '#123456', backgroundColor: '#fedcba' }
  const emitted: Record<string, unknown>[] = []
  const view = mountSfc(await loadSfc('components/editor/LabelPropertiesForm.vue'), createPinia(), {
    properties, contextKey: 'L', onUpdate: (patch: Record<string, unknown>) => emitted.push(patch),
  })
  try {
    const text = 'Điện trở < 1 kΩ\nNguồn 5 V\n😀 đèn xanh\nhttps://example.test/ chỉ là chữ'
    enter(view.find('textarea', 'aria-label', 'Label text'), text)
    await nextTick()
    dispatch(view.find('button', 'aria-label', 'Update Label'), 'onClick'); await nextTick()
    assert.deepEqual(emitted, [{ text, fontSizeMm: 4.5, textColor: '#123456', backgroundColor: '#fedcba' }])
  } finally { view.app.unmount() }
})

test('Label form enforces codepoint and line limits without emitting an invalid update', async () => {
  const emitted: Record<string, unknown>[] = []
  const view = mountSfc(await loadSfc('components/editor/LabelPropertiesForm.vue'), createPinia(), {
    properties: { ...defaultLabelProperties, boardId: 'B' }, onUpdate: (patch: Record<string, unknown>) => emitted.push(patch),
  })
  try {
    for (const text of ['😀'.repeat(257), '1\n2\n3\n4\n5']) {
      enter(view.find('textarea', 'aria-label', 'Label text'), text)
      dispatch(view.find('button', 'aria-label', 'Update Label'), 'onClick'); await nextTick()
      assert.equal(emitted.length, 0)
      assert.ok(view.find('p', 'role', 'alert'))
    }
    const text = '😀'.repeat(253) + '\n\n\n'
    enter(view.find('textarea', 'aria-label', 'Label text'), text)
    dispatch(view.find('button', 'aria-label', 'Update Label'), 'onClick'); await nextTick()
    assert.equal(emitted.length, 1); assert.equal(emitted[0]!.text, text)
    assert.equal(view.find('p', 'role', 'alert'), undefined)
    assert.equal('boardId' in emitted[0]!, false, 'an editable-fields patch cannot detach the existing association')
    assert.equal('version' in emitted[0]!, false); assert.equal('paddingMm' in emitted[0]!, false)
  } finally { view.app.unmount() }
})
