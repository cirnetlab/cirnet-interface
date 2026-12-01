import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { VirtualExperimentDocumentReference } from '@cirnet/contracts/dto'
import { createPinia, setActivePinia } from 'pinia'
import { useExperimentStore } from '../../src/stores/lab/experiment'
import { useAuthStore } from '../../src/stores/auth'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { configureApiClient } from '../../src/services/api/client'
import { deferred } from '../helpers/capture'
import { runningExperiment } from '../helpers/station'
import { sessionFixture } from '../helpers/auth'
import { loadSfc, mountSfc, dispatch } from '../helpers/vueSfc'
import { mockBrowserFetch, projection } from '../application/nativeProjectFixtures'
import { flushProjectView } from '../application/nativeRecoveryFixtures'

const History = await loadSfc('components/lab/ExperimentHistoryWindow.vue')
const referencePath = (id: string) => '/api/v3/experiments/' + id + '/document-reference'
const live = runningExperiment()
const historical = {
  ...runningExperiment('COMPLETE'), experiment_id: 'past',
  lease_expires_at: null, state_history: ['CREATED', 'RUNNING', 'COMPLETE'] as const,
}

function reference(id: string, revision: number): VirtualExperimentDocumentReference {
  return {
    schema_version: '3.0', experiment_id: id, snapshot_id: 'snapshot-' + id, source: 'SAVED_DOCUMENT',
    execution_mode: 'simulation', circuit_id: projection().circuit_id, graph_schema_version: '1.3',
    assignment_id: null, document_id: 'document-' + id, revision,
  }
}

function setup(context: TestContext, fetcher: typeof fetch) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().acceptSession(sessionFixture('STUDENT'))
  const experiment = useExperimentStore(), native = useNativeWorkbench()
  experiment.receive(live)
  experiment.receive(historical, 'history')
  experiment.selectExperiment('past')
  native.setSchematic('local-schematic', { kind: 'schematic', sheets: [], symbols: [], points: [], wires: [] })
  native.selectSavedCircuit({ documentId: 'own-selection', revision: 9, graph: projection() })
  configureApiClient({ fetcher })
  mockBrowserFetch(context, fetcher)
  const view = mountSfc(History, pinia)
  context.after(() => { view.app.unmount(); experiment.cancelPending(); configureApiClient({}) })
  return { experiment, native, view }
}

test('history reads an immutable canonical source while Stop still targets the current owned execution', async context => {
  const calls: string[] = []
  const { experiment, native, view } = setup(context, async (url, options) => {
    const path = String(url)
    calls.push(path)
    if (path === '/api/experiments/e1/stop' && options?.method === 'POST') {
      return Response.json({
        ...live, state: 'COMPLETE', revision: 2, state_history: ['CREATED', 'RUNNING', 'COMPLETE'], lease_expires_at: null,
      })
    }
    if (path === referencePath('past')) return Response.json(reference('past', 7))
    assert.equal(path, '/api/experiments/history?limit=50')
    return Response.json({ schema_version: '1.0', items: [historical, live], next_cursor: null })
  })

  await flushProjectView()
  assert.match(view.text(), /Selected evidence/)
  assert.match(view.text(), /Read-only history/)
  assert.match(view.text(), /Saved document document-past · revision 7/)
  assert.match(view.text(), /Snapshot snapshot-past/)
  const stop = view.find('button', 'aria-label', 'Stop current owned execution')
  assert.equal(stop.props.disabled, false)
  dispatch(stop, 'onClick')
  await flushProjectView()
  assert.ok(calls.includes(referencePath('past')))
  assert.deepEqual(calls.filter(path => path.endsWith('/stop')), ['/api/experiments/e1/stop'])
  assert.equal(experiment.activeId, 'past')
  assert.equal(experiment.currentExecution, null)
  assert.equal(native.nativeDocumentId.value, 'local-schematic')
  assert.equal(native.savedCircuit.value?.documentId, 'own-selection')
  assert.equal(native.savedCircuit.value?.revision, 9)
})

test('a late reference response cannot replace evidence for the newly selected experiment', async context => {
  const sent = deferred<AbortSignal>(), reply = deferred<Response>()
  const { experiment, view } = setup(context, async (url, options) => {
    const path = String(url)
    if (path === referencePath('past')) {
      sent.resolve(options!.signal!)
      return reply.promise
    }
    if (path === referencePath('e1')) return Response.json(reference('e1', 12))
    assert.equal(path, '/api/experiments/history?limit=50')
    return Response.json({ schema_version: '1.0', items: [historical, live], next_cursor: null })
  })
  const previous = await sent.promise
  experiment.selectExperiment('e1')
  await flushProjectView()
  assert.equal(previous.aborted, true)
  assert.match(view.text(), /Saved document document-e1 · revision 12/)
  reply.resolve(Response.json(reference('past', 7)))
  await flushProjectView()
  assert.match(view.text(), /Snapshot snapshot-e1/)
  assert.doesNotMatch(view.text(), /snapshot-past/)
})
