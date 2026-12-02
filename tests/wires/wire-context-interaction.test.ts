import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'

async function setupWire() {
  const board = nativePlacement('board', 'BREADBOARD')
  const wire = nativeJumper('original', board.id, 'terminal:A:01', 'terminal:J:08', {
    version: 1, color: '#37aadd', routeMode: 'FREE', thickness: .04, height: .2,
    controlPoints: [{ space: 'world', position: { x: -3.6, y: .9, z: 0 } }],
  })
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [board], jumpers: [wire] } })
  return { h, board, wire, event: h.wireEvent(renderedWire(wire), { button: 2 }) }
}

test('a wire menu preserves the assembly until a command, and Escape restores canvas focus', async () => {
  const { h, wire, event } = await setupWire()
  try {
    const before = h.design.value, camera = h.manager.camera.position.clone()
    let focused = 0, consumed = false
    Object.assign(h.canvas, { focus() { focused++ } })
    event.stopImmediatePropagation = () => { consumed = true }
    h.down(event)
    await h.sync()
    assert.equal(h.view.find('div', 'role', 'menu'), undefined)
    assert.equal(consumed, false, 'the right press remains available for orbit')
    h.dispatch('onContextmenu', event)
    await h.sync()
    const menu = h.view.find('div', 'role', 'menu')
    assert.ok(menu)
    assert.equal(h.design.value, before)
    assert.equal(h.edits.length, 0)
    assert.ok(h.manager.camera.position.equals(camera))
    h.dispatch('onKeydown', { key: 'Escape' }, menu)
    await h.sync()
    assert.equal(h.view.find('div', 'role', 'menu'), undefined)
    assert.equal(focused, 1)
    h.dispatch('onContextmenu', event)
    await h.sync()
    h.click('Delete selection')
    await h.sync()
    assert.deepEqual(h.edits, [{ kind: 'remove_physical_link', link: wire.id }])
    assert.deepEqual(h.design.value.jumpers, [])
    assert.equal(h.view.find('div', 'role', 'menu'), undefined)
  } finally { h.dispose() }
})

test('right-click during drawing and zoom operates the active gesture without editing a committed jumper', async () => {
  const { h, board, event } = await setupWire()
  try {
    h.workspace.setTool('wire')
    await h.sync()
    h.down(h.endpointEvent(nativeContact(board.id, 'terminal:A:03')))
    h.down(event)
    h.dispatch('onContextmenu', event)
    await h.sync()
    assert.equal(h.view.find('div', 'role', 'menu'), undefined)
    assert.match(h.view.text(), /Select the other endpoint/)
    h.key('Escape')
    h.workspace.setTool('select')
    await h.sync()
    h.workspace.toggleZoomArea()
    h.down(event)
    await h.sync()
    assert.equal(h.workspace.zoomAreaActive, false)
    assert.equal(h.view.find('div', 'role', 'menu'), undefined)
    assert.equal(h.edits.length, 0)
    assert.equal(h.wireRequests.length, 0)
  } finally { h.dispose() }
})

test('copy preview takes priority over alternate gestures, and right cancel leaves Paste available', async () => {
  const { h, wire, board, event } = await setupWire()
  try {
    h.dispatch('onContextmenu', event)
    await h.sync()
    h.click('Duplicate selection')
    const target = h.endpointEvent(nativeContact(board.id, 'terminal:A:07'))
    h.move(target)
    h.dispatch('onDblclick', event)
    h.key('Delete')
    await h.sync()
    assert.equal(h.edits.length, 0)
    assert.equal(h.wireRequests.length, 0)
    assert.equal(h.design.value.jumpers?.length, 1)
    assert.match(h.view.text(), /Choose the start contact/)
    h.down(event)
    h.dispatch('onContextmenu', event)
    await h.sync()
    assert.equal(h.manager.scene.getObjectByName('wire-duplicate-preview'), undefined)
    assert.equal(h.view.find('div', 'role', 'menu'), undefined)
    h.dispatch('onContextmenu', event)
    await h.sync()
    h.click('Paste selection')
    h.down(target)
    await h.sync()
    assert.equal(h.wireRequests.length, 1)
    assert.equal(h.design.value.jumpers?.length, 2)
    assert.equal(h.design.value.jumpers?.[0].id, wire.id)
  } finally { h.dispose() }
})
