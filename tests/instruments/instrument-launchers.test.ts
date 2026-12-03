import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextTick, reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useUiStore } from '../../src/stores/workbench/ui'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import type { DesignEdit, NativeSchematic } from '../../src/components/workbench/execution/nativeDesign'
import {useStationStore} from '../../src/stores/lab/station'
import {stationFixture} from '../helpers/station'
import { useInstrumentStore } from '../../src/stores/lab/instrument'
import { windowDefinitions } from '../../src/types/windows'
import type { WorkspaceEditor } from '../../src/config/workbenchChrome'
import type { WorkbenchViewport } from '../../src/config/workbenchViewport'
import { GENERATOR_LAYOUT, GENERATOR_CH1, GENERATOR_CH2, GENERATOR_SYNC } from '../../src/three/instruments/FunctionGeneratorArtwork'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'

test('workspace toolbar keeps editing modes separate from the ordered instrument launchers', async () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const listeners = new Set<unknown>()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: () => ({ matches: false, addEventListener: (_: string, f: unknown) => listeners.add(f), removeEventListener: (_: string, f: unknown) => listeners.delete(f) }) } })
  const pinia = createPinia(), workspace = useWorkspaceStore(pinia), ui = useUiStore(pinia)
  const panel = reactive({
    visibleEditor: null as WorkspaceEditor | null,
    canShowAssembly: false,
    canShowSchematic: false,
    locked: false,
    editingDisabled: false,
    viewport: undefined as WorkbenchViewport | undefined,
  })
  const view = mountSfc(await loadSfc('components/workbench/chrome/ToolRail.vue'), pinia,
    { assemblyActive: false, assemblyAvailable: false })
  const toolbar = mountSfc(await loadSfc('components/workbench/chrome/WorkspaceViewBar.vue'), pinia, { nativePanel: panel })
  try {
    assert.ok(!view.find('button', 'aria-label', 'Delete'), 'Delete button must be absent from the sidebar')
    const labels = (surface: typeof view) => surface.all().filter(node => node.tag === 'button').map(node => node.props['aria-label'])
    const editingLabels = () => toolbar.all(toolbar.find('div', 'aria-label', 'Native editing tools'))
      .filter(node => node.tag === 'button').map(node => node.props['aria-label'])
    const tools = ['Select', 'Wire', 'Move', 'Rotate']
    const instruments = ['Power Supply', 'Probe', 'Scope', 'Function Generator']
    assert.deepEqual(editingLabels(), [])
    assert.equal(toolbar.find('button', 'aria-label', 'Native project').props.disabled, false)
    panel.canShowAssembly = panel.canShowSchematic = true
    panel.visibleEditor = 'schematic'
    await nextTick()
    assert.deepEqual(editingLabels(), ['Select', 'Wire'])
    panel.visibleEditor = '3d'
    panel.viewport = { hasContent: true, fit() {}, zoomIn() {}, zoomOut() {}, focus() {} }
    await nextTick()
    assert.deepEqual(editingLabels(), [...tools, 'Fit assembly'])
    assert.equal(toolbar.find('button', 'aria-label', 'Fit assembly').props.disabled, false)
    assert.deepEqual(labels(view).slice(0, 5), ['Projects and navigation', 'Circuit editing', 'Component library', 'Lab results', 'Lab execution'])
    assert.deepEqual(labels(view).slice(5, 9), instruments)
    const launchers = instruments.map(name => view.find('button', 'aria-label', name))
    for (const launcher of launchers) { assert.ok(launcher); assert.equal(launcher.props['aria-pressed'], undefined) }
    const [supply, , , generator] = launchers
    const iconPath = (button: typeof supply) => button.children.find(node => node.tag === 'svg')!.children.find(node => node.tag === 'path')!.props.d
    assert.notEqual(iconPath(supply), iconPath(generator))
    for (const tool of ['select', 'wire', 'move', 'rotate'] as const) {
      workspace.tool = tool; workspace.selectedModuleId = 'selected'; workspace.pendingPort = 'selected.OUT'; workspace.zoomAreaActive = false
      await nextTick()
      const toolButton = toolbar.find('button', 'aria-label', tool[0].toUpperCase() + tool.slice(1))
      assert.equal(toolButton.props['aria-pressed'], true)
      workspace.zoomAreaActive = true
      await nextTick()
      assert.equal(toolButton.props['aria-pressed'], true)
      const before = JSON.stringify(workspace.$state)
      for (const launcher of launchers) {
        dispatch(launcher, 'onClick'); await nextTick()
        assert.equal(JSON.stringify(workspace.$state), before)
      }
    }
    assert.deepEqual(ui.windows.map(window => window.kind), ['power-supply', 'monitor', 'oscilloscope', 'generator'])
    for (const window of ui.windows) { assert.equal(window.activation, 4); assert.equal(window.open, true) }
  } finally {
    toolbar.app.unmount()
    view.app.unmount(); assert.equal(listeners.size, 0)
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('each instrument launcher reopens its own window without touching the native schematic', async context => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  } })
  context.after(() => {
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const pinia = createPinia()
  setActivePinia(pinia)
  const ui = useUiStore(), native = useNativeWorkbench()
  const drawing = supplyFixture(), edits: DesignEdit[] = []
  native.setSchematic('main', drawing, edit => edits.push(edit))
  const view = mountSfc(await loadSfc('components/workbench/chrome/ToolRail.vue'), pinia,
    { assemblyActive: false, assemblyAvailable: false })
  try {
    for (const [label, kind] of [['Power Supply', 'power-supply'], ['Probe', 'monitor'], ['Scope', 'oscilloscope'], ['Function Generator', 'generator']] as const) {
      const button = view.find('button', 'aria-label', label)
      dispatch(button, 'onClick')
      await nextTick()
      const window = ui.windows.find(candidate => candidate.kind === kind)!
      assert.equal(window.open, true)
      ui.closeWindow(kind)
      dispatch(button, 'onClick')
      await nextTick()
      assert.equal(ui.windows.filter(candidate => candidate.kind === kind).length, 1)
      assert.equal(window.open, true)
      assert.equal(window.activation, 2)
    }
    assert.equal(native.nativeSchematic.value, drawing)
    assert.deepEqual(edits, [])
  } finally { view.app.unmount() }
})

test('supply controls route one edit to the selected native source and display committed voltage only', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const native = useNativeWorkbench(), instrument = useInstrumentStore()
  const drawing = supplyFixture(), edits: DesignEdit[] = []
  const publish = (schematic: NativeSchematic) => native.setSchematic('main', schematic, edit => edits.push(edit))
  publish(drawing)
  const view = mountSfc(await loadSfc('components/instruments/PowerSupplyWindow.vue'), pinia)
  const currentInstrument = JSON.stringify(instrument.$state)
  try {
    assert.match(view.text(), /NO SUPPLY SELECTED/)
    const choose = view.find('select', 'aria-label', 'Native DC supply').props['onUpdate:modelValue'] as (id: string) => void
    choose('first')
    await nextTick()
    dispatch(view.find('input', 'aria-label', 'Voltage knob'), 'onChange', '5.5')
    assert.deepEqual(edits, [{ kind: 'set_component_parameter', instance: 'first', parameter: 'voltage', value: '5.5', unit: 'volt' }])
    const afterVoltage = structuredClone(drawing)
    afterVoltage.instances![0].parameters[0].value = '5.5'
    for (const [revision, expected] of [[afterVoltage, 5.5], [drawing, 5], [afterVoltage, 5.5]] as const) {
      publish(revision)
      await nextTick()
      assert.equal(view.find('input', 'aria-label', 'Voltage setpoint').props.value, expected)
    }
    choose('second')
    await nextTick()
    dispatch(view.find('input', 'aria-label', 'Requested current limit'), 'onChange', '2')
    dispatch(view.find('button', 'aria-label', 'Power switch'), 'onClick')
    assert.deepEqual(edits.slice(1), [
      { kind: 'set_requested_current_limit', instance: 'second', ampere: '2' },
      { kind: 'set_initial_control', instance: 'second', control: 'state', value: '1' },
    ])
    publish({ ...afterVoltage, initial_controls: [{ instance: 'second', control: 'state', value: '1' }] })
    await nextTick()
    assert.match(view.text(), /LOCAL SETPOINTS/)
    assert.match(view.text(), /NO TELEMETRY/)
    const wattage = view.all().filter(node => node.props.class === 'supply-reading').at(-1)!
    assert.equal(wattage.children.find(node => node.tag === 'b')!.text, '—')
    assert.equal(JSON.stringify(instrument.$state), currentInstrument)
    publish({ ...drawing, instances: [] })
    await nextTick()
    assert.match(view.text(), /NO SUPPLY SELECTED/)
  } finally { view.app.unmount() }
})

test('an out-of-range supply draft and a schematic without a source never emit native edits', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const native = useNativeWorkbench(), edits: DesignEdit[] = []
  const drawing = supplyFixture()
  native.setSchematic('main', { ...drawing, instances: drawing.instances?.slice(0, 1) }, edit => edits.push(edit))
  const view = mountSfc(await loadSfc('components/instruments/PowerSupplyWindow.vue'), pinia)
  try {
    dispatch(view.find('input', 'aria-label', 'Voltage setpoint'), 'onChange', '16')
    await nextTick()
    assert.equal(edits.length, 0)
    assert.ok(view.find('p', 'role', 'alert'))
    native.setSchematic('alternative', { ...drawing, instances: [] }, edit => edits.push(edit))
    await nextTick()
    assert.match(view.text(), /NO SUPPLY SELECTED/)
    assert.ok(view.find('fieldset', 'aria-label', 'Local supply setpoint controls').props.disabled)
  } finally { view.app.unmount() }
})

function supplyFixture(): NativeSchematic {
  return {
    kind: 'schematic', sheets: [{ id: 'main', name: 'Main' }], symbols: [], points: [], wires: [],
    instances: ['first', 'second'].map(id => ({
      id, reference: id, library: 'cirnet-standard', component: 'CIRNET-DC-SUPPLY', revision: 'r1', variant: 'standard',
      parameters: [{ id: 'voltage', value: '5', unit: 'volt' }],
    })),
    initial_controls: [{ instance: 'second', control: 'state', value: '0' }],
  }
}

test('generator renders two independent configuration previews and shared controls without applying output', async () => {
  const pinia = createPinia(), instrument = useInstrumentStore(pinia)
  const station=useStationStore(pinia),target=stationFixture();target.capabilities!.instrument_capabilities.generator.channels=2;station.setStations([target])
  const view = mountSfc(await loadSfc('components/instruments/GeneratorWindow.vue'), pinia)
  try {
    for (const label of ['CONFIGURATION PREVIEW', 'PLAN CONFIGURATION ONLY', 'CH1', 'CH2', 'FUNCTION', 'Frequency', 'Amplitude', 'Offset', 'Duty', 'Phase', ...GENERATOR_LAYOUT.buttons.map(b => b.label), ...GENERATOR_LAYOUT.outputs.map(o => o.label)]) assert.ok(view.text().includes(label), label)
    assert.ok(view.find('button', 'aria-label', 'Generator encoder'))
    for (const control of [view.find('fieldset', 'aria-label', 'Generator function controls'), view.find('fieldset', 'aria-label', 'Generator screen keys'), view.find('button', 'aria-label', 'Apply generator configuration')]) {
      assert.ok(control.props.disabled === true || control.props.disabled === '', 'HTML disabled attributes must be present')
    }
    assert.equal(view.all().filter(node => node.tag === 'canvas').length, 0)
    const root = view.all().find(node => node.props.class === 'generator-instrument')!
    const style = root.props.style as Record<string, string>
    assert.equal(style['--generator-ch1'], GENERATOR_CH1); assert.equal(style['--generator-ch2'], GENERATOR_CH2); assert.equal(style['--generator-sync'], GENERATOR_SYNC)
    const before = JSON.stringify(instrument.$state)
    dispatch(view.find('button', 'aria-label', 'Select CH2 configuration'), 'onClick'); await nextTick()
    assert.equal(view.find('button', 'aria-label', 'Select CH2 configuration').props['aria-pressed'], true)
    assert.equal(JSON.stringify(instrument.$state), before)
    const ch2 = Reflect.get(instrument.generator, 'channel2')
    assert.ok(ch2 && ch2 !== instrument.generator)
    instrument.generator.frequency = 2500; await nextTick()
    assert.notEqual(ch2.frequency, instrument.generator.frequency)
    assert.ok(view.text().includes('2,500'))
    assert.equal(instrument.generator.waveform, 'Sine', 'legacy CH1 contract remains readable')
  } finally { view.app.unmount() }
})

test('power supply and larger generator defaults use the existing window lifecycle and safe areas', () => {
  const supply = Reflect.get(windowDefinitions, 'power-supply')
  assert.ok(supply); assert.equal(supply.title, 'Power Supply')
  assert.ok(windowDefinitions.generator.width >= 680)
  const pinia = createPinia(), ui = useUiStore(pinia)
  ui.setWorkbenchSize(1200, 800); ui.setViewport(1200, 800)
  ui.openWindow('generator')
  ui.setWorkbenchSize(320, 480); ui.setViewport(320, 350)
  const window = ui.windows[0]
  assert.ok(window.x >= 54 && window.y >= 96 && window.x + window.width <= 320 && window.y + window.height <= 350)
  ui.setWorkbenchSize(1200, 800); ui.setViewport(1200, 800)
  assert.equal(window.width, windowDefinitions.generator.width)
})
