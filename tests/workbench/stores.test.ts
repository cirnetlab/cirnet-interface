import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { useStationStore } from '../../src/stores/lab/station'
import { virtualDigitalApi } from '../../src/services/api/virtualDigital'
import { deferred } from '../helpers/capture'
import { projection } from '../application/nativeProjectFixtures'
import { configureApiClient } from '../../src/services/api/client'
import { stationStatus, isStationDescriptor } from '../../src/types/station'
import { stationFixture } from '../helpers/station'

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => configureApiClient({}))

test('wire station states have five distinct frontend outcomes', () => {
  const cases = [
    ['simulation', 'ready', 'SIMULATION'], ['hardware', 'ready', 'HARDWARE_AVAILABLE'],
    ['hardware', 'busy', 'HARDWARE_BUSY'], ['hardware', 'unavailable', 'HARDWARE_OFFLINE'], ['hardware', 'error', 'FAULT'],
  ] as const
  for (const [mode, state, expected] of cases) assert.equal(stationStatus({ station_id: 'station-1', mode, state }), expected)
})

test('disconnected or removed physical selections stay hardware/offline', () => {
  const store = useStationStore()
  store.setStations([{ station_id: 'physical-1', mode: 'hardware', state: 'ready' }])
  store.setEventsConnected(true)
  store.selectStation('physical-1')
  assert.equal(store.status, 'HARDWARE_AVAILABLE')
  store.setEventsConnected(false)
  assert.equal(store.status, 'HARDWARE_OFFLINE')
  store.setEventsConnected(true)
  store.setStations([])
  assert.equal(store.mode, 'hardware')
  assert.equal(store.status, 'HARDWARE_OFFLINE')
  store.useSimulation()
  assert.equal(store.status, 'SIMULATION')
})

test('station refresh failures keep the selected physical mode and expose a retry error', async () => {
  const store = useStationStore()
  store.setStations([{ station_id: 'physical-1', mode: 'hardware', state: 'ready' }])
  store.setEventsConnected(true)
  store.selectStation('physical-1')
  configureApiClient({ fetcher: async () => { throw new TypeError('offline') } })
  await store.refresh()
  assert.equal(store.status, 'HARDWARE_OFFLINE')
  assert.ok(store.error)
  assert.equal(store.loading, false)
})

test('a changed station mode cannot silently switch a physical selection to simulation', () => {
  const store = useStationStore()
  store.setStations([{ station_id: 'physical-1', mode: 'hardware', state: 'ready' }])
  store.setEventsConnected(true)
  store.selectStation('physical-1')
  store.setStations([{ station_id: 'physical-1', mode: 'simulation', state: 'ready' }])
  assert.equal(store.mode, 'hardware')
  assert.equal(store.status, 'HARDWARE_OFFLINE')
  store.selectStation('physical-1')
  assert.equal(store.status, 'SIMULATION')
  store.updateStation({ station_id: 'physical-1', mode: 'hardware', state: 'ready' })
  assert.equal(store.mode, 'simulation')
  assert.equal(store.status, 'HARDWARE_OFFLINE')
})

test('station state must be a string enum, never a coerced array or value', () => {
  for (const state of [['error'], ['ready'], ['busy'], null, 1, {}]) {
    assert.equal(isStationDescriptor({ station_id: 'p1', mode: 'hardware', state }), false)
  }
})

test('the canonical validator accepts native 1.3 and rejects an older graph before transport', async () => {
  const requests: unknown[] = []
  configureApiClient({ fetcher: async (url, options) => {
    assert.equal(String(url), '/api/v3/circuits/validate')
    assert.equal(options?.method, 'POST')
    requests.push(JSON.parse(String(options?.body)))
    return Response.json({ valid: true, code: 'VALID', message: 'Valid native projection' })
  } })
  const signal = new AbortController().signal
  await assert.rejects(virtualDigitalApi.validate({ schema_version: '1.2', circuit_id: 'old', modules: [], connections: [] }, signal))
  assert.deepEqual(requests, [])
  await virtualDigitalApi.validate(projection(), signal)
  assert.deepEqual(requests, [projection()])
})

test('a cancelled validation request cannot approve a superseded native projection', async () => {
  const requested = deferred<AbortSignal>(), reply = deferred<Response>()
  const next = { ...projection(), circuit_id: 'next-native-reference' }
  configureApiClient({ fetcher: async (_url, options) => {
    const graph = JSON.parse(String(options?.body))
    if (graph.circuit_id === 'next-native-reference') {
      return Response.json({ valid: false, code: 'INVALID', message: 'Native projection has a disconnected port.' })
    }
    requested.resolve(options!.signal!)
    return reply.promise
  } })
  const source = new AbortController()
  const validating = virtualDigitalApi.validate(projection(), source.signal)
  const rejected = assert.rejects(validating, { code: 'REQUEST_CANCELLED' })
  const signal = await requested.promise
  source.abort()
  assert.equal(signal.aborted, true)
  await assert.rejects(virtualDigitalApi.validate(next, new AbortController().signal), /disconnected port/)
  reply.resolve(Response.json({ valid: true, code: 'VALID', message: 'Previous revision' }))
  await rejected
})

test('an older discovery response cannot overwrite a newer refresh', async () => {
  const responses: ((response: Response) => void)[] = []
  configureApiClient({ fetcher: async () => new Promise<Response>((resolve) => { responses.push(resolve) }) })
  const store = useStationStore()
  const first = store.refresh()
  const second = store.refresh()
  responses[1](Response.json([stationFixture('physical-1','hardware','error')]))
  await second
  responses[0](Response.json([stationFixture('physical-1','hardware')]))
  await first
  assert.equal(store.stations[0].status, 'FAULT')
  assert.equal(store.loading, false)
})
