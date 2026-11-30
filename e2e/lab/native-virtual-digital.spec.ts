import { test, expect } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import type { ExperimentRecord } from '@cirnet/contracts/dto'
import { decodeDigitalCapture } from '../../src/services/captures/digital'
import { expectEventConnection, fileCommand, selectRun } from '../helpers/workbench-ui'

const source = process.env.CIRNET_E2E_NATIVE_PROJECTION_FILE

test('runs a native AND projection and displays persisted digital evidence', async ({ page }) => {
  test.skip(!source, 'Requires the native AND projection and an approved Virtual Digital candidate')
  test.setTimeout(60000)
  await page.goto('/')
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.getByLabel('Username', { exact: true }).fill('e2e_admin')
  await page.getByLabel('Password', { exact: true }).fill(process.env.CIRNET_E2E_ADMIN_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
  await expectEventConnection(page)
  await fileCommand(page, 'Open Project')
  const projects = page.getByRole('region', { name: 'Project Manager', exact: true })
  await projects.getByLabel('New project name', { exact: true }).fill('Native digital ' + randomUUID())
  await projects.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(projects.getByRole('button', { name: 'Update project', exact: true })).toBeEnabled()

  const runToolbar = await selectRun(page)
  await runToolbar.getByRole('button', { name: 'Virtual Digital', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Virtual Digital', exact: true })
  await dialog.getByLabel('Projection file').setInputFiles(source!)
  await dialog.getByLabel('Circuit name').fill('Native AND')
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().includes('/api/v3/projects/') && response.status() === 201)
  await dialog.getByRole('button', { name: 'Validate and save projection' }).click()
  const document = await (await saved).json()
  expect(document.graph.provenance.kind).toBe('native')
  await expect(dialog.getByLabel('Saved circuit revision')).toHaveValue(document.document_id)
  await dialog.getByLabel('Signal names (comma-separated)').fill('L.sense,CLK.tick,SW1.q,P.sense')
  await dialog.getByLabel('Test vectors (JSON)').fill(JSON.stringify([
    { time_ns: 20, inputs: { 'SW1.q': 0 } },
    { time_ns: 40, inputs: { 'SW2.q': 1 } },
    { time_ns: 60, inputs: { 'SW1.q': 1 } },
    { time_ns: 80, inputs: { 'SW2.q': 0 } },
  ]))
  const created = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/v3/experiments' && response.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Run saved circuit' }).click()
  const acknowledgement = await created
  expect(acknowledgement.status()).toBe(201)
  expect(acknowledgement.request().postDataJSON()).toMatchObject({
    circuit_document_id: document.document_id, circuit_revision: document.revision,
  })
  expect(acknowledgement.request().postDataJSON()).not.toHaveProperty('circuit_graph')
  const createdRecord: ExperimentRecord = await acknowledgement.json()
  await expect(dialog).toBeHidden()

  const path = '/api/experiments/' + createdRecord.experiment_id
  let result = createdRecord
  await expect.poll(async () => {
    const response = await page.request.get(path + '/results')
    expect(response.status()).toBe(200)
    result = await response.json()
    return result.state
  }).toBe('COMPLETE')
  const capture = result.capture
  expect(capture?.available).toBe(true)
  const payload = await page.request.get('/api/captures/' + capture!.capture_id + '/payload', {
    headers: { Accept: 'application/vnd.cirnet.capture; version=1' },
  })
  expect(payload.status()).toBe(200)
  const bytes = await payload.body()
  const captureSha256 = createHash('sha256').update(bytes).digest('hex')
  expect(captureSha256).toBe(capture!.sha256)
  const evidence = decodeDigitalCapture(Uint8Array.from(bytes).buffer, capture!)
  expect(evidence.samples.filter(sample => sample.signal === 'L.sense').map(sample => [sample.time_ns, sample.value]))
    .toEqual([[0, 'X'], [6, 0], [66, 1], [86, 0]])

  const replay: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && ['/api/v3/experiments', path + '/run'].includes(new URL(request.url()).pathname)) replay.push(request.url())
  })
  await page.goto('/experiments/' + createdRecord.experiment_id)
  await expectEventConnection(page)
  await page.getByRole('button', { name: 'Probe', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Logic Analyzer', exact: true })).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Logic analyzer channels' }).getByText('L.sense', { exact: true })).toBeVisible()
  expect(replay).toEqual([])
  console.log(JSON.stringify({
    nativeExperimentId: createdRecord.experiment_id, captureId: capture!.capture_id, captureSha256, sampleCount: evidence.sample_count,
    circuitRevision: document.revision, replayedWrites: replay.length,
  }))
})
