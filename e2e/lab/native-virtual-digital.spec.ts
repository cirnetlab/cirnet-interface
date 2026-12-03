import { test, expect } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExperimentRecord } from '@cirnet/contracts/dto'
import { decodeDigitalCapture } from '../../src/services/captures/digital'
import { expectEventConnection, selectRun } from '../helpers/workbench-ui'

const source = process.env.CIRNET_E2E_NATIVE_PROJECTION_FILE
const nativeToken = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN

test('runs a native AND projection and displays persisted digital evidence', async ({ page }) => {
  test.skip(!source && !nativeToken, 'Requires the approved Virtual Digital candidate and its native fixture')
  test.setTimeout(90000)
  page.setDefaultTimeout(15000)
  await page.goto('/')
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.getByLabel('Username', { exact: true }).fill('e2e_admin')
  await page.getByLabel('Password', { exact: true }).fill(process.env.CIRNET_E2E_ADMIN_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
  await expectEventConnection(page)
  await page.getByRole('button', { name: 'Remote projects', exact: true }).click()
  const projects = page.getByRole('region', { name: 'Project Manager', exact: true })
  await projects.getByLabel('New project name', { exact: true }).fill('Native digital ' + randomUUID())
  await projects.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(projects.getByRole('button', { name: 'Update project', exact: true })).toBeEnabled()

  const workbench = page.getByRole('region', { name: 'Native project', exact: true })
  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  let nativeSchematicSha256: string | undefined
  if (nativeToken) {
    await page.getByRole('button', { name: 'Native project', exact: true }).click()
    const fixture = join(import.meta.dirname, 'fixtures', 'native-and')
    const [library, schematic] = await Promise.all([
      readFile(join(fixture, 'lab-library.cirlib'), 'utf8'),
      readFile(join(fixture, 'schematic.cirsch'), 'utf8'),
    ])
    await workbench.getByLabel('Project helper token').fill(nativeToken)
    await workbench.getByLabel('Native project ID').fill('native-and')
    await workbench.getByLabel('Native project name').fill('Native engineering AND')
    await workbench.getByRole('button', { name: 'Create native project' }).click()
    await workbench.getByText('Register native resources', { exact: true }).click()
    const free = { id: 'free', transform: { translation_mm: [0.125, 2, 3], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] } }
    const frame = { ...free, id: 'frame', transform: { ...free.transform, translation_mm: [40, 0, 0] } }
    const child = { ...free, id: 'child', parent: frame.id }
    const assembly = {
      format: 'cirnet.document', format_version: '1.0', id: 'assembly', kind: 'assembly',
      schema_version: 'cirnet-assembly-1.1', extensions: {},
      payload: { assembly: { name: 'Assembly fixture', instances: [free, frame, child] } },
    }
    const memorySchematic = { ...JSON.parse(schematic), id: 'memory-schematic' }
    await workbench.getByLabel('Document entries and contents (JSON)').fill(JSON.stringify([
      {
        entry: { id: 'lab-library', kind: 'library', schema_version: 'cirnet-library-1.1', path: 'lab-library.cirlib', links: [] },
        contents: library,
      },
      {
        entry: { id: 'schematic', kind: 'schematic', schema_version: 'cirnet-schematic-1.1', path: 'schematic.cirsch',
          links: [{ relationship: 'library', target: 'lab-library' }] },
        contents: schematic,
      },
      {
        entry: { id: 'assembly', kind: 'assembly', schema_version: 'cirnet-assembly-1.1', path: 'assembly.cir3d', links: [] },
        contents: JSON.stringify(assembly),
      },
      {
        entry: { id: 'memory-schematic', kind: 'schematic', schema_version: 'cirnet-schematic-1.1', path: 'memory.cirsch',
          links: [{ relationship: 'library', target: 'lab-library' }] },
        contents: JSON.stringify(memorySchematic),
      },
    ]))
    await workbench.getByRole('button', { name: 'Register documents' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native documents registered.')
    const localResponse = (action: string) => page.waitForResponse(response =>
      new URL(response.url()).port === '18173' && response.request().method() === 'POST' &&
      response.request().postDataJSON().action === action)
    await workbench.getByLabel('Native document', { exact: true }).selectOption('memory-schematic')
    await workbench.getByText('Memory initialization', { exact: true }).click()
    await workbench.getByRole('combobox', { name: 'Memory instance' }).selectOption('G')
    const hex = workbench.getByLabel('Hex bytes (1–256)')
    await hex.fill('00 FG')
    await workbench.getByRole('button', { name: 'Apply hex bytes' }).click()
    await expect(workbench.getByRole('alert')).toContainText('two-digit hex bytes')
    await hex.fill('00 0F FF')
    await workbench.getByRole('button', { name: 'Apply hex bytes' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native memory image saved.')
    const memoryBytes = await workbench.getByLabel('Native document contents', { exact: true }).inputValue()
    const memoryProjection = localResponse('project')
    await workbench.getByRole('button', { name: 'Generate CircuitGraph 1.3' }).click()
    const memoryGraph = JSON.parse((await (await memoryProjection).json()).graph)
    expect(memoryGraph.memory).toEqual([{ instance: 'G', slot: 'memory', word_bits: 8, depth: 3, words: ['0', 'f', 'ff'] }])
    const openedDocument = localResponse('read')
    await workbench.getByLabel('Native document', { exact: true }).selectOption('schematic')
    const editor = workbench.getByLabel('Native document contents', { exact: true })
    await expect(editor).toHaveValue(schematic)
    const edited = JSON.parse(schematic)
    edited.payload.schematic.sheets[0].name = 'AND timing verification'
    const bytes = JSON.stringify(edited)
    await editor.fill(bytes)
    await workbench.getByRole('button', { name: 'Save native document' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native document saved.')
    const stale = await (await openedDocument).json()
    const graphical = workbench.getByRole('region', { name: 'Native schematic' })
    await graphical.getByRole('button', { name: 'G (placement)', exact: true }).click()
    await graphical.getByRole('button', { name: 'Move down' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native graphical edit saved.')
    const movedBytes = await editor.inputValue()
    const moved = JSON.parse(movedBytes)
    expect(moved.payload.schematic.instances.find((part: { id: string }) => part.id === 'G').units[0].position_nm)
      .toEqual([2000, 1000])
    const gatePins = (value: typeof moved) => value.payload.schematic.points.filter((point: { pin?: { instance: string } }) => point.pin?.instance === 'G')
    expect(gatePins(moved).map((point: { position_nm: number[] }) => point.position_nm))
      .toEqual(gatePins(edited).map((point: { position_nm: number[] }) => [point.position_nm[0], point.position_nm[1] + 1000]))
    expect(moved.payload.schematic.nets).toEqual(edited.payload.schematic.nets)
    await workbench.getByRole('button', { name: 'Undo native edit' }).click()
    await expect(editor).toHaveValue(bytes)
    await workbench.getByRole('button', { name: 'Redo native edit' }).click()
    await expect(editor).toHaveValue(movedBytes)
    await graphical.getByRole('button', { name: 'Read linked component variants' }).click()
    await graphical.getByLabel('Native component variant').selectOption({ label: 'source · r1 · logical (Virtual Digital fixture)' })
    await graphical.getByLabel('Component reference').fill('SW3')
    await graphical.getByLabel('Symbol X (nm)').fill('1500')
    await graphical.getByLabel('Symbol Y (nm)').fill('5000')
    await graphical.getByRole('button', { name: 'Place on sheet' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native graphical edit saved.')
    const withSource = JSON.parse(await editor.inputValue()).payload.schematic
    expect(withSource.instances.at(-1)).toMatchObject({ reference: 'SW3', component: { component: 'source', revision: 'r1', variant: 'logical' } })
    expect(withSource.points.at(-1)).toMatchObject({ pin: { symbol_pin: 'q', logical_pin: 'q' } })
    await graphical.getByRole('button', { name: 'SW3 (unit-0)' }).click()
    await graphical.getByRole('button', { name: 'Delete component' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native graphical edit saved.')
    await expect(editor).toHaveValue(movedBytes)
    await graphical.getByLabel('Start point').selectOption('G-left')
    await graphical.getByLabel('End point').selectOption('CLK-tick')
    await graphical.getByRole('button', { name: 'Connect points' }).click()
    await expect(workbench.getByRole('alert')).toContainText('different authored signal domains')
    await expect(editor).toHaveValue(movedBytes)
    await graphical.getByLabel('End point').selectOption('G-right')
    await graphical.getByRole('button', { name: 'Connect points' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native graphical edit saved.')
    const merged = JSON.parse(await editor.inputValue()).payload.schematic
    expect(merged.nets.find((net: { id: string }) => net.id === 'right')).toBeUndefined()
    expect(merged.nets.find((net: { id: string }) => net.id === 'left').points).toEqual(['G-left', 'SW1-q', 'SW2-q', 'G-right'])
    await workbench.getByRole('button', { name: 'Undo native edit' }).click()
    await expect(editor).toHaveValue(movedBytes)
    await graphical.getByLabel('End point').selectOption('SW1-q')
    await graphical.getByRole('button', { name: 'Connect points' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native graphical edit saved.')
    const wiredBytes = await editor.inputValue()
    const wired = JSON.parse(wiredBytes)
    expect(wired.payload.schematic.wires).toEqual([expect.objectContaining({ start: 'G-left', end: 'SW1-q', net: 'left' })])
    expect(wired.payload.schematic.nets).toEqual(moved.payload.schematic.nets)
    const staleSave = await page.request.post('http://127.0.0.1:18173/project', {
      headers: { Origin: new URL(page.url()).origin, Authorization: 'Bearer ' + nativeToken },
      data: { basis: { manifest_revision: stale.manifest_revision, document_revision: stale.document_revision,
        resource_revisions: stale.resource_revisions }, action: 'edit_design', id: 'schematic',
        edit: { kind: 'move_symbol', instance: 'G', placement: 'placement', delta_nm: [1000, 0] } },
    })
    expect(staleSave.status()).toBe(409)

    await workbench.getByLabel('Native document', { exact: true }).selectOption('assembly')
    const assemblyEditor = workbench.getByRole('region', { name: 'Native 3D assembly' })
    await expect(assemblyEditor.getByLabel('Assembly placement origins')).toBeVisible()
    await assemblyEditor.getByLabel('Assembly placement', { exact: true }).selectOption('child')
    await expect(assemblyEditor.getByRole('button', { name: '+X', exact: true })).toBeDisabled()
    await assemblyEditor.getByLabel('Assembly placement', { exact: true }).selectOption('free')
    await assemblyEditor.getByRole('button', { name: '+X', exact: true }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native graphical edit saved.')
    const assemblyBytes = await editor.inputValue()
    expect(JSON.parse(assemblyBytes).payload.assembly.instances).toEqual([
      { ...free, transform: { ...free.transform, translation_mm: [1.125, 2, 3] } }, frame, child,
    ])
    const memoryRevision = createHash('sha256').update(memoryBytes).digest('hex')
    const placed = (id: string, instance: string) => ({
      ...free, id, schematic: { document: { resource: 'memory-schematic', sha256: memoryRevision }, instance },
    })
    const electrical = {
      ...assembly, id: 'electrical',
      payload: { assembly: { name: 'Wired placement', instances: [placed('source', 'SW1'), placed('gate', 'G')] } },
    }
    await workbench.getByLabel('Document entries and contents (JSON)').fill(JSON.stringify([{
      entry: { id: 'electrical', kind: 'assembly', schema_version: 'cirnet-assembly-1.1',
        path: 'electrical.cir3d', links: [{ relationship: 'reference', target: 'memory-schematic' }] },
      contents: JSON.stringify(electrical),
    }]))
    await workbench.getByRole('button', { name: 'Register documents' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native documents registered.')
    await workbench.getByLabel('Native document', { exact: true }).selectOption('electrical')
    await workbench.getByText('Assembly wiring', { exact: true }).click()
    await workbench.getByRole('combobox', { name: 'Wiring schematic' }).selectOption('memory-schematic')
    await workbench.getByRole('button', { name: 'Read assembly endpoints' }).click()
    await workbench.getByRole('combobox', { name: 'Wire start' }).selectOption({ label: 'source · q' })
    await workbench.getByRole('combobox', { name: 'Wire end' }).selectOption({ label: 'gate · left' })
    await workbench.getByRole('button', { name: 'Connect assembly endpoints' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Native assembly link saved.')
    const wiredAssembly = await editor.inputValue()
    expect(JSON.parse(wiredAssembly).payload.assembly.extensions['cirnet.physical-links.v1']).toEqual([
      expect.objectContaining({
        start: { kind: 'port', instance: 'source', port: 'q' },
        end: { kind: 'port', instance: 'gate', port: 'left' },
      }),
    ])
    await workbench.getByRole('button', { name: 'Close native project' }).click()
    await workbench.getByLabel('Project helper token').fill(nativeToken)
    await workbench.getByRole('button', { name: 'Open native project' }).click()
    await workbench.getByLabel('Native document', { exact: true }).selectOption('memory-schematic')
    await workbench.getByText('Memory initialization', { exact: true }).click()
    await workbench.getByRole('combobox', { name: 'Memory instance' }).selectOption('G')
    await expect(hex).toHaveValue('00 0F FF')
    await workbench.getByLabel('Native document', { exact: true }).selectOption('assembly')
    await expect(editor).toHaveValue(assemblyBytes)
    await workbench.getByLabel('Native document', { exact: true }).selectOption('electrical')
    await expect(editor).toHaveValue(wiredAssembly)
    await workbench.getByLabel('Native document', { exact: true }).selectOption('schematic')
    await expect(editor).toHaveValue(wiredBytes)
    const projection = localResponse('project')
    await workbench.getByRole('button', { name: 'Generate CircuitGraph 1.3' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Projection ready for validation and saving.')
    const { graph } = await (await projection).json()
    await workbench.getByLabel('Apply CircuitGraph to the native schematic').setInputFiles({
      name: 'projection.json', mimeType: 'application/json', buffer: Buffer.from(graph),
    })
    await expect(workbench.getByRole('status')).toHaveText('Schematic updated from the projection.')
    nativeSchematicSha256 = createHash('sha256').update(await editor.inputValue()).digest('hex')
    await workbench.getByRole('button', { name: 'Generate CircuitGraph 1.3' }).click()
    await expect(workbench.getByRole('status')).toHaveText('Projection ready for validation and saving.')
    await workbench.getByText('Native project package', { exact: true }).click()
    await workbench.getByRole('button', { name: 'Export .cirpkg' }).click()
    await expect(workbench.getByRole('status')).toContainText('Exported')
    await workbench.getByRole('button', { name: 'Verify .cirpkg' }).click()
    await expect(workbench.getByRole('status')).toContainText('Verified')
    const restored = localResponse('restore_package')
    await workbench.getByRole('button', { name: 'Restore to new folder' }).click()
    await expect(workbench.getByRole('status')).toContainText('Restored')
    const { directory } = await (await restored).json()
    expect(await readFile(join(directory, 'assembly.cir3d'), 'utf8')).toBe(assemblyBytes)
  }
  const runToolbar = await selectRun(page)
  await runToolbar.getByRole('button', { name: 'Virtual Digital', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Virtual Digital', exact: true })
  if (nativeToken) {
    await dialog.getByRole('button', { name: 'Use open native project' }).click()
    const previewButton = dialog.getByRole('button', { name: 'Preview projected circuit' })
    if (await previewButton.isVisible()) {
      const previewed = page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/v3/circuits/physical-preview' && response.request().method() === 'POST')
      await previewButton.click()
      const response = await previewed
      expect(response.ok()).toBe(true)
      expect((await response.json()).provenance).toBe('simulation_preview')
      await expect(dialog.getByRole('region', { name: 'Simulation preview' })).toBeVisible()
    }
  } else {
    await dialog.getByLabel('Projection file').setInputFiles(source!)
  }
  await dialog.getByLabel('Circuit name').fill('Native AND')
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().includes('/api/v3/projects/') && response.status() === 201)
  await dialog.getByRole('button', { name: 'Validate and save projection' }).click()
  const document = await (await saved).json()
  expect(document.graph.provenance.kind).toBe('native')
  if (nativeToken) {
    expect(document.graph.sheets[0].name).toBe('AND timing verification')
    expect(document.graph.provenance).toMatchObject({ project_id: 'native-and', schematic_id: 'schematic' })
    expect(document.graph.provenance.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'schematic', sha256: nativeSchematicSha256 }),
    ]))
  }
  await expect(dialog.getByLabel('Saved circuit revision')).toHaveValue(document.document_id)
  await dialog.getByLabel('Signal names (comma-separated)').fill('L.sense,CLK.tick,SW1.q,P.sense')
  await dialog.getByLabel('Test vectors (JSON)').fill(JSON.stringify([
    { time_ns: 20, inputs: { 'SW1.q': 0 } },
    { time_ns: 40, inputs: { 'SW2.q': 1 } },
    { time_ns: 60, inputs: { 'SW1.q': 1 } },
    { time_ns: 80, inputs: { 'SW2.q': 0 } },
  ]))
  let stopEvidence: { experimentId: string; state: string } | undefined
  if (nativeToken) {
    const createPath = '/api/v3/experiments'
    const isCreate = (url: URL) => url.pathname === createPath
    let committed!: (record: ExperimentRecord) => void
    let release!: () => void
    const serverRecord = new Promise<ExperimentRecord>(resolve => { committed = resolve })
    const allowLoss = new Promise<void>(resolve => { release = resolve })
    let creates = 0, runs = 0
    const watchStart = (request: import('@playwright/test').Request) => {
      if (request.method() !== 'POST') return
      const path = new URL(request.url()).pathname
      if (path === createPath) creates++
      if (/^\/api\/experiments\/[^/]+\/run$/.test(path)) runs++
    }
    page.on('request', watchStart)
    await page.route(isCreate, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const response = await route.fetch({ maxRetries: 0 })
      expect(response.status()).toBe(201)
      committed(await response.json())
      await allowLoss
      await route.abort('connectionreset')
    })
    try {
      await dialog.getByRole('button', { name: 'Run saved circuit' }).click()
      const record = await serverRecord
      const path = '/api/experiments/' + record.experiment_id
      const stopped = page.waitForResponse(response =>
        new URL(response.url()).pathname === path + '/stop' && response.request().method() === 'POST')
      await dialog.getByRole('button', { name: 'Stop', exact: true }).click()
      release()
      expect((await stopped).ok()).toBe(true)
      await expect.poll(async () => {
        const response = await page.request.get(path)
        expect(response.ok()).toBe(true)
        return (await response.json()).state
      }, { timeout: 30000 }).toBe('COMPLETE')
      expect({ creates, runs }).toEqual({ creates: 1, runs: 0 })
      stopEvidence = { experimentId: record.experiment_id, state: 'COMPLETE' }
    } finally {
      release()
      page.off('request', watchStart)
      await page.unroute(isCreate)
    }
  }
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
  if (source) {
    await page.goto('/')
    await (await selectRun(page)).getByRole('button', { name: 'Virtual Digital', exact: true }).click()
    await dialog.getByRole('combobox', { name: 'Remote project' }).selectOption(document.project_id)
    await dialog.getByRole('combobox', { name: 'Saved circuit revision' }).selectOption(document.document_id)
    await dialog.getByLabel('Projection file').setInputFiles(source)
    await dialog.getByLabel('Circuit name').fill('Revised native digital projection')
    const updatePath = '/api/v3/circuits/' + document.document_id
    const saving = page.waitForResponse(response => new URL(response.url()).pathname === updatePath &&
      response.request().method() === 'PUT')
    await dialog.getByRole('button', { name: 'Update selected revision' }).click()
    const saved = await saving
    expect(saved.status()).toBe(200)
    expect(saved.request().postDataJSON().base_revision).toBe(document.revision)
    expect(await saved.json()).toMatchObject({ document_id: document.document_id, revision: document.revision + 1 })
  }
  if (nativeToken) {
    await page.goto('/')
    await page.getByRole('button', { name: 'Native project', exact: true }).click()
    const main = page.getByRole('region', { name: 'Native project', exact: true })
    await main.getByLabel('Project helper token').fill(nativeToken)
    await main.getByRole('button', { name: 'Open native project', exact: true }).click()
    await main.getByLabel('Native document', { exact: true }).selectOption('schematic')
    await expect(main.getByRole('region', { name: 'Native schematic' })).toBeVisible()
    await main.getByRole('button', { name: 'Generate CircuitGraph 1.3' }).click()
    await expect(main.getByRole('status')).toHaveText('Projection ready for validation and saving.')
  }
  console.log(JSON.stringify({
    nativeExperimentId: createdRecord.experiment_id, captureId: capture!.capture_id, captureSha256, sampleCount: evidence.sample_count,
    circuitRevision: document.revision, replayedWrites: replay.length,
    nativeAuthoring: !!nativeToken, nativeSchematicSha256, stop: stopEvidence,
  }))
})
