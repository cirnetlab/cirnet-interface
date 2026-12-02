import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { nativePlacement, wireHarness } from '../helpers/wireHarness'
import { MM_TO_WORLD } from '../../src/data/partCatalog'

async function selectedGroup() {
  const a = nativePlacement('A', 'BREADBOARD_100', { x: -3, y: 0.2, z: 0 })
  const b = nativePlacement('B', 'BREADBOARD_100', { x: 3, y: 0.3, z: 0 })
  const h = await wireHarness({ tool: 'select', design: { kind: 'assembly', placements: [a, b] } })
  const first = h.eventAt({ x: -3, y: 0.2, z: 0 })
  const second = h.eventAt({ x: 3, y: 0.3, z: 0 }, { metaKey: true })
  assert.equal(h.manager.pickAssemblyPlacement(first.clientX, first.clientY), 'A')
  assert.equal(h.manager.pickAssemblyPlacement(second.clientX, second.clientY), 'B')
  h.down(first); h.up(first); await h.sync()
  h.down(second); h.up(second); await h.sync()
  return { h, first, second }
}

test('a context menu over an unselected model replaces the previous selection', async () => {
  const { h, first, second } = await selectedGroup()
  try {
    const center = h.eventAt(new Vector3(0, 0, 2))
    h.down(center); h.up(center); await h.sync()
    h.down(first); h.up(first); await h.sync()
    h.dispatch('onContextmenu', second); await h.sync()
    h.click('Delete selection')
    assert.deepEqual(h.edits, [{ kind: 'remove_assembly_instance', instance: 'B' }])
  } finally { h.dispose() }
})

test('selection Move previews the common world transform and commits a single native edit', async () => {
  const { h, first } = await selectedGroup()
  try {
    h.dispatch('onContextmenu', first); await h.sync()
    h.click('Move selection'); await h.sync()
    const destination = h.eventAt(new Vector3(-2, 0, 1))
    h.move(destination); await h.sync()
    const ghost = h.manager.scene.getObjectByName('selection-duplicate-preview')!
    assert.equal(ghost.visible, true)
    assert.equal(ghost.userData.valid, true)
    assert.equal(ghost.children.filter(child => child.userData.type === 'BREADBOARD_100').length, 2)
    assert.equal(h.edits.length, 0)
    h.down(destination); h.up(destination); await h.sync()
    const [edit] = h.edits
    assert.equal(h.edits.length, 1)
    assert.equal(edit.kind, 'move_instances')
    if (edit.kind !== 'move_instances') assert.fail('expected one free assembly group move')
    assert.deepEqual(edit.instances, ['A', 'B'])
    assert.ok(new Vector3(...edit.delta_mm).multiplyScalar(MM_TO_WORLD).distanceTo(new Vector3(1, 0, 1)) < 1e-5)
    assert.equal(ghost.visible, false)
  } finally { h.dispose() }
})

test('Escape and right-click cancel a group Move without writing or opening another menu', async () => {
  for (const key of ['Escape', 'right']) {
    const { h, first } = await selectedGroup()
    try {
      h.dispatch('onContextmenu', first); await h.sync()
      h.click('Move selection'); await h.sync()
      const target = h.eventAt(new Vector3(-2, 0, 1))
      h.move(target); await h.sync()
      const ghost = h.manager.scene.getObjectByName('selection-duplicate-preview')!
      assert.equal(ghost.visible, true)
      if (key === 'Escape') h.key(key)
      else {
        const right = h.pointer(target.clientX, target.clientY, { button: 2 })
        h.down(right); h.up(right); h.dispatch('onContextmenu', right)
      }
      await h.sync()
      assert.equal(ghost.visible, false)
      h.up(target)
      assert.equal(h.edits.length, 0)
      assert.equal(h.view.find('div', 'aria-label', 'Selection actions'), undefined)
    } finally { h.dispose() }
  }
})
