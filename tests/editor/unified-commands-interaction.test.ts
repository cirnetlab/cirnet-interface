import test from 'node:test'
import assert from 'node:assert/strict'
import { wireHarness, nativeContact, nativeJumper, nativePlacement, renderedWire } from '../helpers/wireHarness'

const board = nativePlacement('BB', 'BREADBOARD_630')
const note = nativePlacement('R', 'GENERIC_RESISTOR', { x: -2, y: 0.2, z: 2 })
const route = nativeJumper('J', 'BB', 'terminal:A:12', 'terminal:A:30')
const design = { kind: 'assembly' as const, placements: [board, note], jumpers: [route] }

async function selectMixed(h: Awaited<ReturnType<typeof wireHarness>>) {
  const model = h.eventAt({ x: -2, y: 0.2, z: 2 })
  h.down(model); h.up(model); await h.sync()
  const wire = h.manager.wireRoute(renderedWire(route))
  assert.ok(wire)
  const segment = wire.segments.find(value => value.start.x !== value.end.x)!
  const point = h.eventAt({ x: (segment.start.x + segment.end.x) / 2,
    y: (segment.start.y + segment.end.y) / 2, z: (segment.start.z + segment.end.z) / 2 }, { ctrlKey: true })
  assert.equal(h.manager.pick(point.clientX, point.clientY)?.kind, 'wire')
  h.down(point); h.up(point); await h.sync()
  return { model, point }
}

test('mixed selection Delete emits one native transaction for both object kinds', async () => {
  const h = await wireHarness({ design, tool: 'select' })
  try {
    await selectMixed(h)
    assert.equal(h.edits.length, 0)
    h.key('Delete')
    assert.deepEqual(h.edits, [{ kind: 'remove_assembly_selection', instances: ['R'], jumpers: ['J'] }])
  } finally { h.dispose() }
})

test('a selected mixed group survives its context menu and pastes one native transaction per key', async () => {
  const h = await wireHarness({ design, tool: 'select' })
  try {
    const { model } = await selectMixed(h)
    h.dispatch('onContextmenu', model)
    await h.sync()
    assert.ok(h.view.find('div', 'aria-label', 'Selection actions'))
    h.key('c', { ctrlKey: true })
    h.key('v', { ctrlKey: true })
    await h.sync()
    h.key('v', { metaKey: true })
    assert.equal(h.edits.length, 2)
    for (const [index, edit] of h.edits.entries()) {
      assert.equal(edit.kind, 'copy_assembly_selection')
      if (edit.kind !== 'copy_assembly_selection') assert.fail('expected a native copy edit')
      assert.equal(edit.instances[0].source, 'R')
      assert.deepEqual(edit.links[0].link.start, nativeContact('BB', index ? 'terminal:A:14' : 'terminal:A:13'))
    }
  } finally { h.dispose() }
})

test('Escape cancels the duplicate preview and a later paste still applies the captured group', async () => {
  const h = await wireHarness({ design, tool: 'select' })
  try {
    const { model } = await selectMixed(h)
    h.dispatch('onContextmenu', model)
    await h.sync()
    h.click('Duplicate selection')
    await h.sync()
    const end = h.endpointEvent(nativeContact('BB', 'terminal:A:63'))
    h.move(end); h.down(end); await h.sync()
    assert.equal(h.edits.length, 0)
    h.key('Escape')
    h.key('v', { ctrlKey: true })
    assert.equal(h.edits.at(-1)?.kind, 'copy_assembly_selection')
  } finally { h.dispose() }
})
