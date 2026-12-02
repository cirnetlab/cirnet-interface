import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { useUiStore } from '../../src/stores/workbench/ui'
import { ribbonGroups } from '../../src/data/ribbon'
import { componentCatalog, getDefinition } from '../../src/data/editorCatalog'
import { nextTick } from 'vue'
import type { NativeAssembly } from '../../src/components/workbench/execution/nativeDesign'
import { loadSfc, mountSfc } from '../helpers/vueSfc'

test('canonical editorCatalog and ribbon expose standardized display names', () => {
  const bb100Def = getDefinition('BREADBOARD_100')
  const supplyDef = getDefinition('POWER_SUPPLY')

  assert.ok(bb100Def, 'BREADBOARD_100 definition must exist')
  assert.equal(bb100Def.name, 'Power Breadboard')

  assert.ok(supplyDef, 'POWER_SUPPLY definition must exist')
  assert.equal(supplyDef.name, 'Power Supply')

  const structureGroup = ribbonGroups.find((g) => g.id === 'structure')
  assert.ok(structureGroup, 'Structure group must exist in ribbon')

  const ribbonBb100 = structureGroup.items.find((item) => item.type === 'BREADBOARD_100')
  assert.ok(ribbonBb100, 'BREADBOARD_100 must exist in Structure ribbon group')
  assert.equal(ribbonBb100.name, 'Power Breadboard')

  const ribbonSupply = structureGroup.items.find((item) => item.type === 'DC_SUPPLY')
  assert.ok(ribbonSupply, 'the Structure ribbon places an electrically usable isolated supply')
  assert.equal(ribbonSupply.name, 'Power Supply · isolated DC')

  // Verify legacy names are nowhere in the catalog or ribbon
  const allCatalogNames = componentCatalog.map((c) => c.name)
  const allRibbonNames = ribbonGroups.flatMap((g) => g.items.map((i) => i.name))
  for (const legacy of ['Solderless Breadboard', 'Power supply visual']) {
    assert.ok(!allCatalogNames.includes(legacy), `Catalog must not contain legacy name: ${legacy}`)
    assert.ok(!allRibbonNames.includes(legacy), `Ribbon must not contain legacy name: ${legacy}`)
  }
})

test('Structure picker renders Power Breadboard and Power Supply in ComponentRibbon', async () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const oldResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const oldRAF = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  const oldCAF = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame')

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null },
    },
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => setTimeout(cb, 0) as unknown as number,
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: (id: number) => clearTimeout(id),
  })

  try {
    const pinia = createPinia()
    setActivePinia(pinia)
    const ui = useUiStore()
    ui.activeRibbonGroup = 'structure'

    const ribbonComponent = await loadSfc('components/workbench/palette/ComponentRibbon.vue')
    const view = mountSfc(ribbonComponent, pinia)
    try {
      const renderedText = view.text()
      assert.ok(renderedText.includes('Power Breadboard'), 'Structure picker must display "Power Breadboard"')
      assert.ok(renderedText.includes('Power Supply'), 'Structure picker must display "Power Supply"')
      assert.ok(!renderedText.includes('Solderless Breadboard'), 'Structure picker must NOT display "Solderless Breadboard"')
      assert.ok(!renderedText.includes('Power supply visual'), 'Structure picker must NOT display "Power supply visual"')
    } finally {
      view.app.unmount()
    }
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window')
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document')
    if (oldResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', oldResizeObserver); else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    if (oldRAF) Object.defineProperty(globalThis, 'requestAnimationFrame', oldRAF); else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (oldCAF) Object.defineProperty(globalThis, 'cancelAnimationFrame', oldCAF); else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
  }
})

test('native assembly placement choices show the Power Breadboard and Power Supply names', async context => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() })
  context.after(() => {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const pinia = createPinia()
  const local_pose: NativeAssembly['placements'][number]['local_pose'] =
    { translation_mm: [0, 0, 0], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] }
  const design: NativeAssembly = { kind: 'assembly', placements: [
    { id: 'BB', name: getDefinition('BREADBOARD_100')!.name, position: [0, 0, 0],
      movable: true, local_pose: structuredClone(local_pose) },
    { id: 'PS', name: getDefinition('POWER_SUPPLY')!.name, position: [30, 0, 0],
      movable: true, local_pose: structuredClone(local_pose) },
  ] }
  const view = mountSfc(await loadSfc('components/workbench/execution/NativeAssemblyEditor.vue'), pinia,
    { design, disabled: false, schematics: [], wiringSchematic: '' })
  try {
    await nextTick()
    const select = view.find('select', 'aria-label', 'Assembly placement')
    assert.deepEqual(select.children.filter(node => node.tag === 'option').slice(1).map(node => [node.props.value, node.text]),
      [['BB', 'Power Breadboard (BB)'], ['PS', 'Power Supply (PS)']])
  } finally { view.app.unmount() }
})
