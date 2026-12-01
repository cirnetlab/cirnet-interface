import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useStationStore } from '../../src/stores/lab/station'
import { useExperimentStore } from '../../src/stores/lab/experiment'
import { useInstrumentStore } from '../../src/stores/lab/instrument'
import { useAuthStore } from '../../src/stores/auth'
import { useUiStore } from '../../src/stores/workbench/ui'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { configureApiClient } from '../../src/services/api/client'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'
import { mountExecutionPanel } from '../helpers/executionPanel'
import { stationFixture, runningExperiment } from '../helpers/station'
import { sessionFixture } from '../helpers/auth'
import { deferred } from '../helpers/capture'
import { projection } from '../application/nativeProjectFixtures'

const Component = await loadSfc('components/workbench/execution/RunRibbonPanel.vue')
const createPath = '/api/v3/experiments'
const runPath = '/api/experiments/e1/run'
const stopPath = '/api/experiments/e1/stop'

function experimentResponse(state: 'CREATED' | 'QUEUED' | 'COMPLETE', hardware = false) {
  return Response.json({
    ...runningExperiment(state),
    ...(hardware ? { station_id: 'h1', mode: 'hardware', assignment_id: 'a1' } : {}),
    state_history: state === 'CREATED' ? ['CREATED'] : ['CREATED', state],
    revision: state === 'CREATED' ? 0 : state === 'QUEUED' ? 2 : 4,
    lease_expires_at: null,
  }, { status: state === 'CREATED' ? 201 : 200 })
}

function setup(context: TestContext, fetcher: typeof fetch) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const station = useStationStore(), experiment = useExperimentStore(), instrument = useInstrumentStore()
  const auth = useAuthStore(), native = useNativeWorkbench(), ui = useUiStore()
  auth.acceptSession(sessionFixture('STUDENT'))
  station.setStations([stationFixture('v1'), stationFixture('v2')])
  station.selectStation('v1')
  station.setEventsConnected(true)
  native.setSchematic('native-source', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })
  native.selectSavedCircuit({ documentId: 'd1', revision: 7, graph: projection() })
  configureApiClient({ fetcher })
  const view = mountExecutionPanel(Component, pinia)
  context.after(() => { view.app.unmount(); experiment.cancelPending(); configureApiClient({}) })
  const primary = (label: 'Run' | 'Stop') => view.find('button', 'aria-label', label)
  const action = async (label: 'Run' | 'Stop') => {
    const command = primary(label)
    assert.equal(command.props.disabled, false)
    return await (command.props.onClick as () => Promise<boolean | void>)()
  }
  return { pinia, station, experiment, instrument, auth, native, ui, view, primary, action }
}

test('the Run ribbon requires a saved revision and a connected execution station', async context => {
  let requests = 0
  const app = setup(context, async () => { requests++; throw new Error('Unexpected experiment request') })
  app.native.selectSavedCircuit(undefined)
  await nextTick()
  assert.equal(app.primary('Run').props.disabled, true)
  assert.match(String(app.primary('Run').props.title), /native circuit revision/)
  assert.equal(await app.view.commands.run(), false)
  assert.equal(app.native.nativeDocumentId.value, 'native-source')

  app.native.selectSavedCircuit({ documentId: 'd1', revision: 7, graph: projection() })
  app.station.setEventsConnected(false)
  await nextTick()
  assert.equal(app.primary('Run').props.disabled, true)
  assert.match(String(app.primary('Run').props.title), /available station/)
  assert.equal(await app.view.commands.run(), false)
  assert.equal(requests, 0)
})

test('Create pins the saved native revision and complete pre-run configuration through ribbon changes', async context => {
  const sent = deferred<void>(), acknowledge = deferred<Response>()
  const calls: { path: string; key: string | null; body: unknown }[] = []
  const app = setup(context, async (url, options) => {
    const path = String(url)
    calls.push({ path, key: new Headers(options?.headers).get('Idempotency-Key'),
      body: options?.body ? JSON.parse(String(options.body)) : null })
    if (path === createPath) { sent.resolve(); return acknowledge.promise }
    assert.equal(path, runPath)
    return experimentResponse('QUEUED')
  })
  app.instrument.clockDraft = { enabled: true, signal: 'clock.OUT', period_ns: 20, cycles: 2 }
  app.instrument.testVectors = [{ time_ns: 10, inputs: { x: 1 } }]

  app.ui.selectRibbonTab('run')
  const pending = app.action('Run')
  await sent.promise
  app.ui.selectRibbonTab('component')
  app.ui.toggleComponentToolbar()
  app.ui.selectRibbonTab('run')
  app.instrument.clockDraft.period_ns = 40
  app.instrument.testVectors.push({ time_ns: 20, inputs: { x: 0 } })
  app.instrument.captureDurationNs = 100
  app.station.selectStation('v2')
  app.native.selectSavedCircuit({ documentId: 'd2', revision: 8, graph: projection() })
  await nextTick()
  assert.equal(await app.view.commands.run(), false)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, {
    station_id: 'v1', circuit_document_id: 'd1', circuit_revision: 7,
    capture_config: { signals: [], duration_ns: 1_000_000 },
    clock_config: { signal: 'clock.OUT', period_ns: 20, cycles: 2 },
    test_vectors: [{ time_ns: 10, inputs: { x: 1 } }],
  })

  acknowledge.resolve(experimentResponse('CREATED'))
  assert.equal(await pending, true)
  await nextTick()
  assert.deepEqual(calls.map(call => call.path), [createPath, runPath])
  assert.ok(calls.every(call => call.key))
  assert.notEqual(calls[0].key, calls[1].key)
  assert.equal(app.experiment.executionState, 'QUEUED')
  assert.equal(app.native.savedCircuit.value?.documentId, 'd2')
  assert.equal(app.native.nativeDocumentId.value, 'native-source')
  assert.equal(app.primary('Stop').props.disabled, false)
})

test('Stop while Create is pending waits for its identity and stops without dispatching Run', async context => {
  const sent = deferred<AbortSignal>(), acknowledge = deferred<Response>()
  const calls: string[] = []
  const app = setup(context, async (url, options) => {
    const path = String(url)
    calls.push(path)
    if (path === createPath) { sent.resolve(options!.signal!); return acknowledge.promise }
    assert.equal(path, stopPath)
    return experimentResponse('COMPLETE')
  })
  const pending = app.action('Run')
  const signal = await sent.promise
  await nextTick()
  await app.action('Stop')
  assert.equal(signal.aborted, false)
  assert.deepEqual(calls, [createPath])
  acknowledge.resolve(experimentResponse('CREATED'))
  assert.equal(await pending, false)
  assert.deepEqual(calls, [createPath, stopPath])
  assert.equal(app.experiment.currentExecution, null)
})

test('Remote revision rejection surfaces the canonical error and never advances to Run', async context => {
  const calls: string[] = []
  const app = setup(context, async url => {
    calls.push(String(url))
    return Response.json({
      code: 'REVISION_CONFLICT', message: 'The requested saved revision is unavailable.', request_id: 'test-request',
    }, { status: 409 })
  })
  assert.equal(await app.action('Run'), false)
  assert.deepEqual(calls, [createPath])
  assert.equal(app.experiment.error, 'The requested saved revision is unavailable.')
  assert.equal(app.experiment.currentExecution, null)
  assert.equal(app.native.savedCircuit.value?.revision, 7)
})

test('a cancelled request scope fences a late Remote validation reply', async context => {
  const sent = deferred<AbortSignal>(), acknowledge = deferred<Response>()
  const calls: string[] = []
  const app = setup(context, async (url, options) => {
    calls.push(String(url))
    sent.resolve(options!.signal!)
    return acknowledge.promise
  })
  const pending = app.action('Run')
  const signal = await sent.promise
  app.experiment.cancelPending()
  app.experiment.error = 'Current scope message'
  assert.equal(signal.aborted, true)
  acknowledge.resolve(Response.json({
    code: 'INVALID_REQUEST', message: 'Previous scope rejection', request_id: 'old-request',
  }, { status: 422 }))
  assert.equal(await pending, false)
  assert.deepEqual(calls, [createPath])
  assert.equal(app.experiment.error, 'Current scope message')
  assert.equal(app.experiment.currentExecution, null)
})

test('invalid numeric intent blocks Create across form remount until the field is corrected', async context => {
  const calls: string[] = []
  const app = setup(context, async (url, options) => {
    const path = String(url)
    calls.push(path)
    if (path === createPath) {
      assert.deepEqual(JSON.parse(String(options?.body)).capture_config, { signals: [], duration_ns: 40 })
      return experimentResponse('CREATED')
    }
    assert.equal(path, runPath)
    return experimentResponse('QUEUED')
  })
  const Form = await loadSfc('components/instruments/InstrumentConfigurationForm.vue')
  let form = mountSfc(Form, app.pinia)
  context.after(() => form.app.unmount())
  const field = () => form.find('input', 'aria-label', 'Capture duration (ns)')
  dispatch(field(), 'onChange', '9007199254740993')
  assert.equal(await app.action('Run'), false)
  assert.match(app.instrument.configurationError ?? '', /invalid requested settings/i)
  assert.deepEqual(calls, [])

  form.app.unmount()
  form = mountSfc(Form, app.pinia)
  assert.equal(field().props.value, '9007199254740993')
  assert.equal(await app.action('Run'), false)
  assert.deepEqual(calls, [])
  dispatch(field(), 'onChange', '40')
  assert.equal(await app.action('Run'), true)
  assert.deepEqual(calls, [createPath, runPath])
})

test('physical admission requires both an assignment and the target safety capabilities', async context => {
  const calls: { path: string; body: unknown }[] = []
  const app = setup(context, async (url, options) => {
    const path = String(url)
    calls.push({ path, body: options?.body ? JSON.parse(String(options.body)) : null })
    if (path === '/api/v3/physical-experiments') return experimentResponse('CREATED', true)
    assert.equal(path, runPath)
    return experimentResponse('QUEUED', true)
  })
  const physical = stationFixture('h1', 'hardware')
  physical.capabilities = {
    ...physical.capabilities, virtual_digital: false, physical_digital: true, physical_execution_slots: 1,
    topology_scan_supported: true, safety_gate_supported: false, guarded_run_supported: true,
  }
  app.station.setStations([physical])
  app.station.selectStation('h1')
  app.native.selectSavedCircuit(undefined)
  app.experiment.assignmentId = 'a1'
  await nextTick()
  assert.equal(app.primary('Run').props.disabled, true)
  assert.equal(await app.view.commands.run(), false)
  assert.deepEqual(calls, [])

  app.station.updateStation({ ...physical, capabilities: { ...physical.capabilities, safety_gate_supported: true } })
  app.experiment.assignmentId = null
  await nextTick()
  assert.equal(app.primary('Run').props.disabled, true)
  assert.match(String(app.primary('Run').props.title), /assignment/)
  assert.equal(await app.view.commands.run(), false)
  assert.deepEqual(calls, [])

  app.experiment.assignmentId = 'a1'
  await nextTick()
  assert.equal(await app.action('Run'), true)
  assert.deepEqual(calls, [
    { path: '/api/v3/physical-experiments', body: {
      station_id: 'h1', assignment_id: 'a1', capture_config: { signals: [], duration_ns: 1_000_000 },
    } },
    { path: runPath, body: null },
  ])
})

test('Pause and Step stay disabled with an explanation accessible from the keyboard', context => {
  let requests = 0
  const app = setup(context, async () => { requests++; throw new Error('Unexpected experiment request') })
  for (const label of ['Pause', 'Step']) {
    const button = app.view.find('button', 'aria-label', label)
    assert.ok([true, ''].includes(button.props.disabled as boolean | string))
    assert.equal(button.props['aria-describedby'], 'execution-capability-help')
  }
  const help = app.view.all().find(node => node.props.id === 'execution-capability-help')
  assert.equal(String(help?.props.tabindex), '0')
  assert.match(help?.text ?? '', /not supported/)
  assert.equal(requests, 0)
})
