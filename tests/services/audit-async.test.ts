import { beforeEach, afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { configureApiClient, createApiClient, ApiError } from '../../src/services/api/client'
import { useStationStore } from '../../src/stores/lab/station'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { nativeProjectRequest } from '../../src/services/api/nativeProject'
import { mockBrowserFetch, nativeTarget, projection } from '../application/nativeProjectFixtures'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import { deferred } from '../helpers/capture'
import { stationFixture } from '../helpers/station'

beforeEach(() => setActivePinia(createPinia()))

afterEach(() => configureApiClient({}))

test('an in-flight discovery cannot overwrite a newer station fault event', async () => {
  const response = deferred<Response>()
  configureApiClient({ fetcher: async () => response.promise })
  const store = useStationStore()
  store.setStations([{ station_id: 'p1', mode: 'hardware', state: 'ready' }])
  store.selectStation('p1'); store.setEventsConnected(true)
  const pending = store.refresh()
  store.updateStation({ station_id: 'p1', mode: 'hardware', state: 'error' })
  response.resolve(Response.json([stationFixture('p1','hardware'),stationFixture('p2','hardware')]))
  await pending
  assert.equal(store.status, 'FAULT')
  assert.equal(store.stations.find((station) => station.station_id === 'p2')?.status, 'HARDWARE_AVAILABLE')
  assert.equal(store.loading, false)
})

test('a station first seen in an event survives older discovery without blocking other stations', async () => {
  const response = deferred<Response>()
  configureApiClient({ fetcher: async () => response.promise })
  const store = useStationStore()
  const pending = store.refresh()
  store.updateStation({ station_id: 'p3', mode: 'hardware', state: 'busy' })
  response.resolve(Response.json([stationFixture('p1','hardware')]))
  await pending
  assert.equal(store.stations.find((station) => station.station_id === 'p3')?.status, 'HARDWARE_BUSY')
  assert.equal(store.stations.find((station) => station.station_id === 'p1')?.status, 'HARDWARE_AVAILABLE')
})

test('cancelled API body completion cannot update station discovery after disposal', async () => {
  const response = deferred<Response>()
  configureApiClient({ fetcher: async () => response.promise })
  const store = useStationStore(), controller = new AbortController()
  const pending = store.refresh(controller.signal)
  controller.abort()
  response.resolve(Response.json([stationFixture('p1','hardware')]))
  await pending
  assert.deepEqual(store.stations, [])
  assert.equal(store.loaded, false)
  assert.equal(store.loading, false)
  assert.equal(store.error, null)
})

test('caller cancellation while JSON is pending is preserved even if the body completes', async () => {
  const body = deferred<unknown>(), controller = new AbortController()
  const stream = new ReadableStream<Uint8Array>({ async start(output) {
    const value = await body.promise
    if (!controller.signal.aborted) { output.enqueue(new TextEncoder().encode(JSON.stringify(value))); output.close() }
  } })
  const client = createApiClient({ fetcher: async () => new Response(stream, { headers: { 'Content-Type': 'application/json' } }) })
  const pending = client.request('/health', { signal: controller.signal })
  await Promise.resolve()
  controller.abort(); body.resolve({ status: 'ok' })
  await assert.rejects(pending, (error: unknown) => error instanceof ApiError && error.code === 'REQUEST_CANCELLED')
})

test('workspace zoom rejects non-finite inputs before they reach camera projection', () => {
  const store = useWorkspaceStore()
  store.setZoom(130)
  const request = store.zoomRequest
  for (const value of [NaN, Infinity, -Infinity]) {
    store.setZoom(value)
    assert.equal(store.requestedZoom, 130)
    assert.equal(store.zoomRequest, request, 'invalid input must not issue a camera request')
    assert.equal(store.zoom, 100, 'only the camera may publish measured zoom')
  }
})

test('native helper cancellation fences a delayed revision write response', async context => {
  const reply = deferred<Response>(), requested = deferred<AbortSignal>()
  const basis = {
    action: 'save', id: 'schematic', contents: '{"kind":"schematic"}',
    manifest_revision: nativeTarget.manifestRevision, document_revision: nativeTarget.documentRevision,
    resource_revisions: { schematic: nativeTarget.documentRevision },
  }
  mockBrowserFetch(context, async (url, options) => {
    assert.equal(String(url), 'http://127.0.0.1:18173/project')
    assert.equal(options?.method, 'POST')
    assert.deepEqual(JSON.parse(String(options?.body)), basis)
    requested.resolve(options!.signal!)
    return reply.promise
  })
  const owner = new AbortController()
  const write = nativeProjectRequest(nativeTarget.token, basis, owner.signal)
  const rejection = assert.rejects(write, { code: 'REQUEST_CANCELLED' })
  const signal = await requested.promise
  owner.abort()
  assert.equal(signal.aborted, true)
  reply.resolve(Response.json({ manifest_revision: 'd'.repeat(64) }))
  await rejection
})

test('a native projection invalidated by document selection cannot publish its delayed helper result', async context => {
  const requested = deferred<void>(), response = deferred<Response>()
  const next = { ...nativeTarget, documentRevision: 'f'.repeat(64) }
  mockBrowserFetch(context, async (_url, options) => {
    if (JSON.parse(String(options?.body)).document_revision === next.documentRevision) {
      return Response.json({ graph: JSON.stringify(projection(next)) })
    }
    requested.resolve()
    return response.promise
  })
  const native = useNativeWorkbench(), owner = Symbol()
  native.selectReferenceSource(owner, nativeTarget)
  const pending = assert.rejects(native.projectReference(), /selected native schematic changed/)
  await requested.promise
  native.selectReferenceSource(owner, next)
  assert.deepEqual(await native.projectReference(), projection(next))
  response.resolve(Response.json({ graph: JSON.stringify(projection()) }))
  await pending
  assert.deepEqual(native.projectedReference.value, projection(next))
})
