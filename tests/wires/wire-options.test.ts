import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'
import { nativeJumperRoute, readNativeJumperRoute } from '../../src/components/workbench/execution/nativeJumperRoutes'

test('jumper options render ten accessible colors, two route buttons, and five icon buttons', async () => {
  let color = '', mode = ''
  const view = mountSfc(
    await loadSfc('components/workbench/wires/WireOptions.vue'),
    createPinia(),
    {
      color: '#d8493f',
      routeMode: 'FREE',
      canAdd: true,
      canRemove: true,
      canStack: true,
      canLowerStack: true,
      canRaiseStack: true,
      onColor: (value: string) => { color = value },
      onMode: (value: string) => { mode = value },
    }
  )
  try {
    for (const name of ['Red', 'Blue', 'Green', 'Yellow', 'Orange', 'Purple', 'Black', 'Gray', 'White', 'Brown']) {
      assert.ok(view.find('button', 'aria-label', `${name} wire`), `Color ${name} must exist`)
    }
    const redButton = view.find('button', 'aria-label', 'Red wire')
    assert.equal(redButton.props['aria-pressed'], true)

    dispatch(view.find('button', 'aria-label', 'Purple wire'), 'onClick')
    assert.equal(color, '#8656a8')

    // Two route buttons: Manual and Orthogonal 90°
    const manualBtn = view.find('button', 'aria-label', 'Manual route mode')
    const orthoBtn = view.find('button', 'aria-label', 'Orthogonal 90° route mode')
    assert.ok(manualBtn, 'Manual button must exist')
    assert.ok(orthoBtn, 'Orthogonal button must exist')
    assert.equal(manualBtn.props['aria-pressed'], true)
    assert.equal(orthoBtn.props['aria-pressed'], false)

    dispatch(orthoBtn, 'onClick')
    assert.equal(mode, 'ORTHOGONAL')
    dispatch(manualBtn, 'onClick')
    assert.equal(mode, 'FREE')

    // Five action buttons
    const addBend = view.find('button', 'aria-label', 'Add bend to selected segment')
    const removeBend = view.find('button', 'aria-label', 'Remove selected bend')
    const downBtn = view.find('button', 'aria-label', 'Lower wire priority')
    const upBtn = view.find('button', 'aria-label', 'Raise wire priority')
    const topBtn = view.find('button', 'aria-label', 'Move wire above overlapping wires')

    assert.ok(addBend, 'Add bend button must exist')
    assert.ok(removeBend, 'Remove bend button must exist')
    assert.ok(downBtn, 'Down button must exist')
    assert.ok(upBtn, 'Up button must exist')
    assert.ok(topBtn, 'Top button must exist')

    assert.equal(addBend.props.title, 'Add bend')
    assert.equal(removeBend.props.title, 'Remove bend')
    assert.equal(downBtn.props.title, 'Down')
    assert.equal(upBtn.props.title, 'Up')
    assert.equal(topBtn.props.title, 'Top')

    assert.equal(addBend.props.disabled, false)
    assert.equal(removeBend.props.disabled, false)
    assert.equal(downBtn.props.disabled, false)
    assert.equal(upBtn.props.disabled, false)
    assert.equal(topBtn.props.disabled, false)

    assert.equal(view.all().filter(node => node.tag === 'canvas').length, 0)
  } finally {
    view.app.unmount()
  }
})

test('palette keyboard forwards Escape and draft bend deletion while preserving native input keys', async () => {
  const keys: string[] = []
  const view = mountSfc(
    await loadSfc('components/workbench/wires/WireOptions.vue'),
    createPinia(),
    { onRouteKey: (event: KeyboardEvent) => keys.push(event.key) }
  )
  try {
    const panel = view.find('section', 'aria-label', 'Jumper wire options')
    const press = (key: string, tagName: string) => (panel.props.onKeydown as (event: unknown) => void)({ key, target: { tagName }, stopPropagation() {} })
    press('Escape', 'BUTTON'); press('Backspace', 'BUTTON'); press('Delete', 'BUTTON')
    press('ArrowDown', 'SELECT'); press('Backspace', 'SELECT'); press('Backspace', 'INPUT'); press('Tab', 'BUTTON')
    assert.deepEqual(keys, ['Escape', 'Backspace', 'Delete'])
  } finally {
    view.app.unmount()
  }
})

test('new wire options default to manual Free and explain each routing mode', async () => {
  const component = await loadSfc('components/workbench/wires/WireOptions.vue')
  const options = component as { props?: Record<string, unknown>; emits?: string[] }
  assert.equal(Object.hasOwn(options.props ?? {}, 'canCycleStack'), false)
  assert.equal((options.emits ?? []).includes('cycleStack'), false)
  const free = mountSfc(component, createPinia())
  try {
    const manualBtn = free.find('button', 'aria-label', 'Manual route mode')
    assert.equal(manualBtn.props['aria-pressed'], true)
    const orthoBtn = free.find('button', 'aria-label', 'Orthogonal 90° route mode')
    assert.equal(orthoBtn.props['aria-pressed'], false)
    assert.ok(free.text().includes('straight or diagonal'))
    assert.ok(free.text().includes('Parallel: lane order · Crossing: over/under'))
    assert.ok(free.text().includes('Drag a user bend or segment'))
  } finally {
    free.app.unmount()
  }
  for (const [mode, explanation] of [['ORTHOGONAL', 'X/Z runs'], ['AUTO', 'automatic right angles']] as const) {
    const view = mountSfc(component, createPinia(), { routeMode: mode })
    try {
      assert.ok(view.text().includes(explanation))
    } finally {
      view.app.unmount()
    }
  }
})

test('five icon buttons and layer controls reflect disabled states and priorities', async () => {
  const actions: string[] = []
  const component = await loadSfc('components/workbench/wires/WireOptions.vue')

  // When disabled/unselected
  const disabledView = mountSfc(component, createPinia(), {
    layer: 0,
    canAdd: false,
    canRemove: false,
    canStack: false,
    canLowerStack: false,
    canRaiseStack: false,
  })
  try {
    assert.equal(disabledView.find('button', 'aria-label', 'Add bend to selected segment').props.disabled, true)
    assert.equal(disabledView.find('button', 'aria-label', 'Remove selected bend').props.disabled, true)
    assert.equal(disabledView.find('button', 'aria-label', 'Lower wire priority').props.disabled, true)
    assert.equal(disabledView.find('button', 'aria-label', 'Raise wire priority').props.disabled, true)
    assert.equal(disabledView.find('button', 'aria-label', 'Move wire above overlapping wires').props.disabled, true)
    assert.ok(disabledView.text().includes('Priority 0'))
  } finally {
    disabledView.app.unmount()
  }

  // When selected and stacked
  const activeView = mountSfc(component, createPinia(), {
    layer: 3,
    canAdd: true,
    canRemove: true,
    canStack: true,
    canLowerStack: true,
    canRaiseStack: true,
    onAdd: () => actions.push('add'),
    onRemove: () => actions.push('remove'),
    onStack: (action: string) => actions.push(action),
  })
  try {
    assert.ok(activeView.text().includes('Priority 3'))
    dispatch(activeView.find('button', 'aria-label', 'Add bend to selected segment'), 'onClick')
    dispatch(activeView.find('button', 'aria-label', 'Remove selected bend'), 'onClick')
    dispatch(activeView.find('button', 'aria-label', 'Lower wire priority'), 'onClick')
    dispatch(activeView.find('button', 'aria-label', 'Raise wire priority'), 'onClick')
    dispatch(activeView.find('button', 'aria-label', 'Move wire above overlapping wires'), 'onClick')
    assert.equal(activeView.all().some(node => node.tag === 'button' && node.props['aria-label'] === 'Select next overlapping wire'), false)
    assert.equal(activeView.text().includes('Select next overlapping wire'), false)
    assert.deepEqual(actions, ['add', 'remove', 'down', 'up', 'top'])
  } finally {
    activeView.app.unmount()
  }
})

test('legacy equal-zero priorities can move down when creation ordering gives them an earlier neighbor', async () => {
  const view = mountSfc(await loadSfc('components/workbench/wires/WireOptions.vue'), createPinia(), { layer: 0, canStack: true, canLowerStack: true })
  try {
    assert.equal(view.find('button', 'aria-label', 'Lower wire priority').props.disabled, false)
  } finally {
    view.app.unmount()
  }
})

test('native wire modes preserve the other authored route fields across a saved edit', () => {
  const automatic = {
    mode: 'auto' as const, color_rgb: [216, 73, 63] as [number, number, number],
    points: [], diameter_mm: 1.5, layer: 0,
  }
  const manual = {
    mode: 'free' as const, color_rgb: [57, 126, 198] as [number, number, number],
    points: [{ position_mm: [0, 20, 0] as [number, number, number], frame: 'board' }],
    frame: 'board', height_mm: 10, layer: 1,
  }
  assert.equal(readNativeJumperRoute(automatic).routeMode, 'AUTO')
  const before = readNativeJumperRoute(manual)
  const update = nativeJumperRoute({ ...before, routeMode: 'ORTHOGONAL' })
  const reopened = readNativeJumperRoute(JSON.parse(JSON.stringify(update)))
  assert.deepEqual(reopened, { ...before, routeMode: 'ORTHOGONAL' })
  assert.equal(automatic.mode, 'auto')
  assert.equal(manual.mode, 'free')
})
