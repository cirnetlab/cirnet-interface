import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeJumper, nativePlacement, wireHarness } from '../helpers/wireHarness'

const board = nativePlacement('BB', 'BREADBOARD_630')
const resistor = nativePlacement('R', 'GENERIC_RESISTOR', { x: 2, y: 0.18, z: 2 })
const jumper = nativeJumper('J', 'BB', 'terminal:A:12', 'terminal:A:36')
const design = { kind: 'assembly' as const, placements: [board, resistor], jumpers: [jumper] }

test('marquee selects only committed placement and wire geometry without changing native view or state', async () => {
  const h = await wireHarness({ tool: 'select', design })
  try {
    h.manager.setGhost('GENERIC_RESISTOR', { x: 0, y: 0, z: -2 })
    const camera = h.manager.camera.position.clone(), zoom = h.workspace.zoom
    h.workspace.toggleMarquee(); await h.sync()
    const start = h.pointer(0, 0, { pointerId: 12 }), end = h.pointer(1000, 700, { pointerId: 12 })
    h.down(start)
    assert.equal(h.captured.has(12), true)
    h.move(end); await h.sync()
    assert.deepEqual(h.view.find('div', 'class', 'area-rectangle').props.style,
      { left: '0px', top: '0px', width: '1000px', height: '700px' })
    h.up(end); await h.sync()
    assert.equal(h.captured.has(12), false)
    assert.equal(h.view.find('div', 'class', 'area-rectangle'), undefined)
    assert.equal(h.workspace.marqueeActive, false)
    assert.equal(h.design.value, design)
    assert.equal(h.edits.length, 0)
    assert.ok(h.manager.camera.position.equals(camera))
    assert.equal(h.workspace.zoom, zoom)
    assert.ok(h.manager.scene.getObjectByName('wire-tools')?.children.some(child => child.name.startsWith('wire-multi-outline:')))
    h.key('Delete')
    assert.deepEqual(h.edits, [{ kind: 'remove_assembly_selection', instances: ['BB', 'R'], jumpers: ['J'] }])
  } finally { h.dispose() }
})

test('Escape, capture loss, tool changes and right-click cancel the marquee without native edits', async () => {
  const h = await wireHarness({ tool: 'select', design })
  try {
    const start = h.pointer(20, 20, { pointerId: 5 }), end = h.pointer(500, 500, { pointerId: 5 })
    const begin = async () => {
      h.workspace.toggleMarquee(); await h.sync()
      h.down(start); h.move(end); await h.sync()
      assert.ok(h.view.find('div', 'class', 'area-rectangle'))
      assert.equal(h.captured.has(5), true)
    }
    for (const cancel of [() => h.key('Escape'), () => h.dispatch('onLostpointercapture', end),
      () => h.workspace.setTool('move'), () => {
        const right = h.pointer(200, 200, { pointerId: 8, button: 2 })
        h.down(right); h.dispatch('onContextmenu', right)
      }]) {
      await begin()
      cancel(); await h.sync()
      assert.equal(h.workspace.marqueeActive, false)
      assert.equal(h.view.find('div', 'class', 'area-rectangle'), undefined)
      assert.equal(h.view.find('div', 'aria-label', 'Selection actions'), undefined)
      assert.equal(h.captured.has(5), false)
      h.up(end)
      assert.equal(h.design.value, design)
      assert.equal(h.edits.length, 0)
    }
  } finally { h.dispose() }
})
