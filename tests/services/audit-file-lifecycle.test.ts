import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { createPinia } from 'pinia'
import { loadSfc, mountSfc } from '../helpers/vueSfc'
import { deferred } from '../helpers/capture'
import type { DesignEdit, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'

const hostClasses = ['Document', 'ShadowRoot'] as const
const hostDescriptors = hostClasses.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
before(() => hostClasses.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: class {} })))
after(() => hostClasses.forEach((name, index) => {
  const descriptor = hostDescriptors[index]
  if (descriptor) Object.defineProperty(globalThis, name, descriptor)
  else Reflect.deleteProperty(globalThis, name)
}))

async function editor(bytes: number[] | null = [34]) {
  const drawing = (data: number[] | null): NativeSchematic => ({
    kind: 'schematic', sheets: [], symbols: [], points: [], wires: [],
    memory_instances: [{ id: 'M1', reference: 'M1' }],
    memory_slots: data && [{ instance: 'M1', slot: 'memory', editable: true, bytes: data }],
  })
  const edits: DesignEdit[] = []
  const view = mountSfc(await loadSfc('components/workbench/execution/NativeMemoryEditor.vue'), createPinia(), {
    design: drawing(bytes), disabled: false, onEdit: (edit: DesignEdit) => edits.push(edit),
  }, node => Object.assign(node, { getRootNode: () => ({ activeElement: null }) }))
  const model = (tag: string, value: string) => {
    const field = view.all().find(node => node.tag === tag)
    assert.ok(field)
    ;(field.props['onUpdate:modelValue'] as (value: string) => void)(value)
  }
  model('select', 'M1')
  await nextTick()
  const load = () => {
    const read = deferred<string>()
    const input = { files: [{ size: 100, text: () => read.promise }], value: 'memory.json' }
    const node = view.find('input', 'type', 'file')
    const pending = (node.props.onChange as (event: unknown) => Promise<void>)({ target: input })
    assert.equal(input.value, '')
    return (byte: number) => {
      read.resolve(JSON.stringify({ version: '1.0', word_bits: 8, depth: 1, data: [byte] }))
      return pending
    }
  }
  const click = (label: string) => {
    const button = view.all().find(node => node.tag === 'button' && node.text.trim() === label)
    assert.ok(button)
    assert.equal(button.props.disabled, false)
    ;(button.props.onClick as () => void)()
  }
  return { view, edits, load, click, model }
}
const memoryEdit = (bytes: number[]) => [{ kind: 'set_memory_bytes', instance: 'M1', slot: 'memory', bytes }]

test('newer native memory image selection wins when earlier file reads finish last', async () => {
  const h = await editor()
  try {
    const older = h.load(), newer = h.load()
    await newer(2)
    await older(1)
    assert.deepEqual(h.edits, memoryEdit([2]))
  } finally { h.view.app.unmount() }
})

test('closing the native memory editor discards a pending image without emitting an edit', async () => {
  const h = await editor()
  const pending = h.load()
  h.view.app.unmount()
  await pending(7)
  assert.equal(h.edits.length, 0)
})

test('explicit native Apply supersedes a pending file even when the byte is unchanged', async () => {
  for (const value of [34, 55]) {
    const h = await editor()
    try {
      const pending = h.load()
      h.model('textarea', value.toString(16))
      await nextTick()
      h.click('Apply hex bytes')
      await pending(17)
      assert.deepEqual(h.edits, memoryEdit([value]))
    } finally { h.view.app.unmount() }
  }
})

test('native memory initialization supersedes a pending file in one edit', async () => {
  const h = await editor(null)
  try {
    const pending = h.load()
    h.click('Initialize 32 zero bytes')
    await pending(17)
    assert.deepEqual(h.edits, memoryEdit(Array(32).fill(0)))
  } finally { h.view.app.unmount() }
})

test('changing native slot selection invalidates the original read even after returning to the same slot', async () => {
  const h = await editor()
  try {
    const pending = h.load()
    h.model('select', '')
    h.model('select', 'M1')
    await nextTick()
    await pending(17)
    assert.equal(h.edits.length, 0)
  } finally { h.view.app.unmount() }
})
