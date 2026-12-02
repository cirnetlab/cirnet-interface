import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { dispatch, loadSfc } from '../helpers/vueSfc'
import { flushProjectView, mountProjectView } from '../application/nativeRecoveryFixtures'
import { mockBrowserFetch, nativeTarget } from '../application/nativeProjectFixtures'
import type { NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'

test('native graphical edit history submits exact bytes against the current committed revision', async context => {
  Object.defineProperties(globalThis, {
    Document: { configurable: true, value: class Document {} },
    ShadowRoot: { configurable: true, value: class ShadowRoot {} },
  })
  context.after(() => {
    Reflect.deleteProperty(globalThis, 'Document')
    Reflect.deleteProperty(globalThis, 'ShadowRoot')
  })
  const identity = { library: 'parts', component: 'logic', revision: 'r1', variant: 'base' }
  const before: NativeSchematic = {
    kind: 'schematic', sheets: [{ id: 'main', name: 'Main' }],
    symbols: [{ ...identity, instance: 'U', placement: 'unit', reference: 'U1', sheet: 'main', position: ['3', '4'] }],
    points: [{ id: 'P', sheet: 'main', position: ['3', '4'] }, { id: 'Q', sheet: 'main', position: ['8', '4'] }],
    wires: [{ id: 'W', sheet: 'main', start: 'P', end: 'Q', bends: [] }],
    memory_slots: [{ instance: 'M', slot: 'program', editable: true, bytes: [2, 254] }],
  }
  const after = structuredClone(before)
  after.symbols[0].position = after.points[0].position = ['1003', '4']
  const bytes = (design: NativeSchematic) => JSON.stringify({ design, extensions: { values: ['x', 3] } })
  let design = before, step = 0, rejectNext = false
  const basis = () => ({ manifest_revision: (step + 1).toString().repeat(64),
    document_revision: (step + 5).toString().repeat(64),
    resource_revisions: { schematic: (step + 5).toString().repeat(64), parts: 'a'.repeat(64) } })
  const project = () => ({ project_id: 'native', name: 'Native', manifest_revision: basis().manifest_revision,
    documents: [{ id: 'schematic', kind: 'schematic', title: 'Schematic', links: [] }] })
  const document = () => ({ ...basis(), design, contents: bytes(design) })
  const writes: string[] = []
  mockBrowserFetch(context, async (_url, options) => {
    const request = JSON.parse(String(options?.body))
    if (request.action === 'open') return Response.json(project())
    if (request.action === 'read') return Response.json(document())
    if (request.action === 'edit_design') {
      assert.deepEqual(request, { action: 'edit_design', id: 'schematic', basis: basis(),
        edit: { kind: 'move_symbol', instance: 'U', placement: 'unit', delta_nm: [1000, 0] } })
      if (rejectNext) return Response.json({ code: 'CONFLICT', message: 'Stale revision.' }, { status: 409 })
      writes.push(request.action); design = after; step++
      return Response.json({ project: project(), document: document() })
    }
    if (request.action === 'save') {
      const target = design === before ? after : before
      assert.deepEqual(request, { action: 'save', id: 'schematic', ...basis(), contents: bytes(target) })
      writes.push(request.action); design = target; step++
      return Response.json(project())
    }
    assert.fail('Unexpected native helper operation ' + request.action)
  })
  const view = mountProjectView(await loadSfc('components/workbench/execution/NativeProjectPanel.vue'),
    createPinia(), { locked: false })
  const click = async (label: string) => {
    dispatch(view.button(label)!, 'onClick')
    await flushProjectView()
  }
  const contents = () => Reflect.get(view.all().find(node => node.tag === 'textarea' && node.props.rows === '7')!, 'value')
  try {
    view.input(view.find('input', 'type', 'password'), nativeTarget.token)
    await click('Open native project')
    dispatch(view.find('select', 'aria-label', 'Native document'), 'onChange', 'schematic')
    await flushProjectView()
    dispatch(view.find('button', 'aria-label', 'U1 (unit)'), 'onClick')
    await flushProjectView()
    assert.equal(contents(), bytes(before))
    rejectNext = true
    await click('Move right')
    assert.equal(contents(), bytes(before))
    assert.equal(view.button('Undo native edit')?.props.disabled, true)
    rejectNext = false
    await click('Move right')
    assert.equal(contents(), bytes(after))
    assert.equal(view.button('Undo native edit')?.props.disabled, false)
    await click('Undo native edit')
    assert.equal(contents(), bytes(before))
    assert.equal(view.button('Undo native edit')?.props.disabled, true)
    await click('Redo native edit')
    assert.equal(contents(), bytes(after))
    assert.equal(view.button('Redo native edit')?.props.disabled, true)
    assert.deepEqual(writes, ['edit_design', 'save', 'save'])
  } finally { view.app.unmount() }
})
