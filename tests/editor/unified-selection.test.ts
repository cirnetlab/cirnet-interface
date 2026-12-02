import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'

const board = nativePlacement('board', 'BREADBOARD_630')
const scope = nativePlacement('scope', 'OSCILLOSCOPE', { x: 0, y: 0, z: -4 })
const second = nativePlacement('other', 'BREADBOARD_630', { x: 10, y: 0, z: 0 })
const jumper = nativeJumper('wire', 'board', 'terminal:A:01', 'terminal:J:08')

test('Ctrl and Meta toggle mixed native placement and wire selection without emitting a document edit', async () => {
  const a = nativePlacement('A', 'CLOCK', { x: -2, y: 0, z: -6 })
  const b = nativePlacement('B', 'LED', { x: 2, y: 0, z: -6 })
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board, a, b], jumpers: [jumper] } })
  try {
    const before = JSON.stringify(h.design.value)
    const outlined = (id: string) => h.manager.scene.getObjectByName('native-assembly')!.children
      .find(model => model.userData.assemblyId === id)?.children.some(child => child.userData.isOutline)
    const wireSelected = () => h.manager.scene.getObjectByName('wire-tools')?.children.some(
      child => child.name.startsWith('wire-multi-outline:') && child.visible,
    )
    const click = async (event: PointerEvent) => { h.down(event); h.up(event); await h.sync() }
    const point = (id: string, modifier: Partial<PointerEvent> = {}) => {
      const model = h.manager.scene.getObjectByName('native-assembly')!.children.find(part => part.userData.assemblyId === id)!
      return h.eventAt(model.getWorldPosition(new Vector3()), modifier)
    }
    await click(point('A'))
    await click(point('B', { ctrlKey: true }))
    assert.equal(outlined('A'), true)
    assert.equal(outlined('B'), true)
    await click(h.wireEvent(renderedWire(jumper), { ctrlKey: true }))
    assert.equal(wireSelected(), true)
    await click(point('A', { metaKey: true }))
    assert.equal(outlined('A'), false)
    assert.equal(outlined('B'), true)
    assert.equal(wireSelected(), true)
    await click(h.wireEvent(renderedWire(jumper), { metaKey: true }))
    assert.equal(wireSelected(), false)
    await click(h.pointer(10, 10))
    assert.equal(outlined('B'), false)
    assert.equal(JSON.stringify(h.design.value), before)
    assert.deepEqual(h.edits, [])
  } finally { h.dispose() }
})

test('native marquee distinguishes a wire inside the rectangle from a partially enclosed board', async () => {
  const h = await wireHarness({ design: { kind: 'assembly', placements: [board, scope], jumpers: [jumper] } })
  try {
    const before = JSON.stringify(h.design.value)
    const a = h.endpointEvent(nativeContact('board', 'terminal:A:01'))
    const b = h.endpointEvent(nativeContact('board', 'terminal:J:08'))
    const partial = h.manager.selectAssemblyInRect({
      left: Math.min(a.clientX, b.clientX) - 10, right: Math.max(a.clientX, b.clientX) + 10,
      top: Math.min(a.clientY, b.clientY) - 10, bottom: Math.max(a.clientY, b.clientY) + 10,
    })
    assert.deepEqual(partial.wires, [renderedWire(jumper)])
    assert.deepEqual(partial.moduleIds, [])
    const full = h.manager.selectAssemblyInRect({ left: 0, top: 0, right: 1000, bottom: 700 })
    assert.deepEqual(full.moduleIds, ['board', 'scope'])
    assert.deepEqual(full.wires, [renderedWire(jumper)])
    assert.equal(JSON.stringify(h.design.value), before)
    assert.deepEqual(h.edits, [])
  } finally { h.dispose() }
})

test('native marquee selects only the fully enclosed board', async () => {
  const h = await wireHarness({ design: { kind: 'assembly', placements: [board, second] } })
  try {
    const root = h.manager.scene.getObjectByName('native-assembly')!
    const first = root.children.find(model => model.userData.assemblyId === 'board')!
    const points = (first.userData.selectionProfile as [number, number][]).map(([x, z]) =>
      h.manager.project(first.localToWorld(new Vector3(x, 0, z))))
    const result = h.manager.selectAssemblyInRect({
      left: Math.min(...points.map(p => p.x)) - 10, right: Math.max(...points.map(p => p.x)) + 10,
      top: Math.min(...points.map(p => p.y)) - 10, bottom: Math.max(...points.map(p => p.y)) + 10,
    })
    assert.deepEqual(result.moduleIds, ['board'])
  } finally { h.dispose() }
})
