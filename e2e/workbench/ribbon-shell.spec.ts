import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { ExperimentRecord, VirtualCircuitDocument } from '@cirnet/contracts/dto'
import { expect, test, type Page } from '@playwright/test'
import { getArtifactDirectory } from '../../scripts/utilities/artifact-paths.mjs'
import { nativeShellEvidence, observeNativeScene, sceneReady, workspaceCanvas } from '../helpers/native-scene'
import { expectEventConnection } from '../helpers/workbench-ui'

const directory = getArtifactDirectory('ribbon-shell')
const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
const standardCatalog = process.env.CIRNET_E2E_STANDARD_CATALOG
const projectionFixture = process.env.CIRNET_E2E_NATIVE_PROJECTION_FILE
const password = process.env.CIRNET_E2E_ADMIN_PASSWORD
const fileItems = ['New', 'Open Project', 'Save', 'Export Project Package', 'Import Projection', 'Restore Project Package', 'History', 'Assignment']
const tab = (page: Page, name: 'Component' | 'Simulate' | 'File') => page.getByRole('tab', { name, exact: true })
const filePanel = (page: Page) => page.getByRole('tabpanel', { name: 'File', exact: true })
const message = (page: Page) => page.locator('.system-message-text:not(:empty)')
const footer = (page: Page) => page.locator('.simulation-statusbar')
const workbench = (page: Page) => page.getByRole('region', { name: 'Native project', exact: true })
const assembly = (page: Page) => workbench(page).getByRole('region', { name: 'Native 3D assembly' })
const documentSelect = (page: Page) => workbench(page).getByLabel('Native document', { exact: true })
const contents = (page: Page) => workbench(page).getByLabel('Native document contents', { exact: true })
const controls = (page: Page) => page.getByRole('toolbar', { name: 'Execution controls', exact: true })
const projectStatus = (page: Page) => workbench(page).getByRole('status')

async function start(page: Page, waitForScene = false) {
  page.setDefaultTimeout(15_000)
  await observeNativeScene(page)
  await page.goto('/')
  if (waitForScene) await sceneReady(page)
  await expect(page.getByRole('button', { name: 'Open account', exact: true })).toHaveText('Guest', { timeout: 30_000 })
  await mkdir(directory, { recursive: true })
}

async function openStandardProject(page: Page) {
  const project = workbench(page)
  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  await project.getByLabel('Project helper token').fill(token!)
  const opened = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
    response.request().method() === 'POST' && response.request().postDataJSON().action === 'open')
  await project.getByRole('button', { name: 'Open native project' }).click()
  const response = await opened
  if (!response.ok()) {
    await project.getByLabel('Native project ID').fill('native-ribbon')
    await project.getByLabel('Native project name').fill('Native Ribbon acceptance')
    await project.getByRole('button', { name: 'Create native project' }).click()
  }
  const documents = documentSelect(page)
  await expect(documents).toBeVisible()
  if (await documents.locator('option[value="assembly"]').count() === 0) {
    await project.getByRole('button', { name: 'Initialize standard workspace' }).click()
    await expect(projectStatus(page)).toHaveText('Standard library, schematic and assembly are ready.')
  }
}

async function openAssembly(page: Page) {
  await openStandardProject(page)
  await documentSelect(page).selectOption('assembly')
  const editor = assembly(page)
  const placement = editor.getByLabel('Assembly placement', { exact: true })
  await expect(placement).toBeVisible()
  if (await placement.locator('option').count() === 1) {
    await editor.getByText('Assembly placement and mounting', { exact: true }).click()
    await editor.getByRole('combobox', { name: 'Placement schematic', exact: true }).selectOption('schematic')
    await editor.getByRole('button', { name: 'Read placements' }).click()
    await editor.getByRole('combobox', { name: 'Breadboard', exact: true }).selectOption({ label: 'breadboard-830-v1' })
    await editor.getByRole('button', { name: 'Add board' }).click()
    await expect(projectStatus(page)).toHaveText('Native assembly placement saved.')
    await editor.getByText('Assembly placement and mounting', { exact: true }).click()
  }
  await expect(placement.locator('option')).toHaveCount(2)
  await placement.selectOption({ index: 1 })
  await sceneReady(page)
  await editor.getByRole('button', { name: 'Fit assembly' }).click()
  await stable(page)
  return placement
}

async function stable(page: Page) {
  let previous = '', count = 0
  await expect.poll(async () => {
    const state = await nativeShellEvidence(page)
    const pose = JSON.stringify([state.position, state.quaternion, state.projection])
    count = pose === previous ? count + 1 : 0; previous = pose
    return count
  }, { intervals: [100], timeout: 30_000 }).toBeGreaterThanOrEqual(2)
}

async function screenshot(page: Page, name: string) {
  await page.screenshot({ path: resolve(directory, name + '.png'), fullPage: true, timeout: 45_000 })
}

async function singleRow(page: Page, assemblyVisible: boolean) {
  await expect(page.locator('.component-panel')).toHaveCount(1)
  await expect(footer(page).locator('.execution-buttons,.simulation-state,.mode,.verification,.connection-status,.component-count,.wire-count')).toHaveCount(0)
  const zoom = footer(page).getByRole('button', { name: 'Zoom In', exact: true })
  if (assemblyVisible) await expect(zoom).toBeVisible()
  else await expect(zoom).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(message(page)).toHaveCSS('color', 'rgb(24, 42, 67)')
  await expect(message(page)).toHaveCSS('opacity', '1')
}

test('Header order, File Ribbon keyboard focus and manual Component/Simulate tab activation', async ({ page }) => {
  test.setTimeout(90_000)
  await start(page, false)
  await expect(tab(page, 'Component')).toHaveAttribute('aria-selected', 'true')
  const header = page.locator('.app-titlebar')
  await expect(header.getByRole('button', { name: 'File', exact: true })).toHaveCount(0)
  const ordered = [header.locator('.brand'), header.getByRole('button', { name: 'Undo', exact: true }), header.getByRole('button', { name: 'Redo', exact: true }), header.locator('.project-title'), header.getByRole('button', { name: 'Open account', exact: true }), header.getByRole('button', { name: 'Open Inspector', exact: true })]
  const boxes = await Promise.all(ordered.map(item => item.boundingBox()))
  for (let index = 1; index < boxes.length; index++) {
    expect(boxes[index]!.x).toBeGreaterThanOrEqual(boxes[index - 1]!.x)
    expect(Math.abs(boxes[index]!.y + boxes[index]!.height / 2 - boxes[0]!.y - boxes[0]!.height / 2)).toBeLessThan(15)
    expect(await ordered[index - 1]!.evaluate((element, next) => !!(element.compareDocumentPosition(next as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await ordered[index]!.elementHandle())).toBe(true)
  }
  await tab(page, 'Component').press('Home')
  await expect(tab(page, 'File')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(tab(page, 'File')).toHaveAttribute('aria-selected', 'true')
  await expect(filePanel(page).getByRole('button')).toHaveText(fileItems)
  await page.keyboard.press('Tab')
  await expect(filePanel(page).getByRole('button', { name: 'New', exact: true })).toBeFocused()
  await screenshot(page, 'after-file')
  await tab(page, 'Component').click(); await expect(filePanel(page)).toBeHidden()
  await tab(page, 'Component').focus(); await page.keyboard.press('ArrowRight')
  await expect(tab(page, 'Simulate')).toBeFocused(); await expect(tab(page, 'Component')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter'); await expect(tab(page, 'Simulate')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#workbench-panel-run')).toHaveAttribute('aria-labelledby', 'workbench-tab-run')
  await tab(page, 'File').click()
  await filePanel(page).getByRole('button', { name: 'Open Project', exact: true }).press('Enter')
  const workbench = page.getByRole('region', { name: 'Native project', exact: true })
  await expect(workbench.getByLabel('Project helper token')).toBeFocused()
  await workbench.getByRole('button', { name: 'Remote projects', exact: true }).click()
  const projects = page.getByRole('region', { name: 'Project Manager', exact: true })
  await expect(projects).toBeVisible()
  expect(await projects.evaluate(element => element.closest('[role="dialog"]')?.contains(document.activeElement) ?? element.contains(document.activeElement))).toBe(true)
  await singleRow(page, false)
})

test('native canvas identity, camera, document, selection and undo survive tabs, File, collapse and messages', async ({ page }) => {
  test.skip(!token || !standardCatalog, 'Requires the local helper and selected standard native catalog')
  test.setTimeout(120_000)
  await start(page)
  const placement = await openAssembly(page)
  const selected = await placement.inputValue()
  const original = await contents(page).inputValue()
  await assembly(page).getByRole('button', { name: '+X', exact: true }).click()
  await expect(projectStatus(page)).toHaveText('Native graphical edit saved.')
  const moved = await contents(page).inputValue()
  expect(moved).not.toEqual(original)
  await stable(page)
  const before = await nativeShellEvidence(page)
  expect(before.globalListeners['window:keydown:false']).toBeGreaterThan(0)
  expect(before.globalListeners['document:keydown:false']).toBeGreaterThan(0)
  const zoom = await page.getByLabel('Workspace magnification', { exact: true }).textContent()
  await workspaceCanvas(page).evaluate(element => element.setAttribute('data-ribbon-identity', 'native-original'))
  let mutations = 0, sockets = 0
  page.on('request', request => {
    if (request.method() === 'POST' && /^\/api\/(?:v3\/)?(?:physical-)?experiments(?:\/|$)/.test(new URL(request.url()).pathname)) mutations++
  })
  page.on('websocket', () => sockets++)

  for (let index = 0; index < 8; index++) {
    await tab(page, 'File').click()
    await tab(page, index % 2 ? 'Component' : 'Simulate').click()
  }
  await screenshot(page, 'after-component')
  await tab(page, 'Simulate').click()
  await expect(controls(page).getByRole('button', { name: 'Run', exact: true })).toBeVisible()
  for (const name of ['Pause', 'Step']) await expect(controls(page).getByRole('button', { name, exact: true })).toBeDisabled()
  const capability = page.locator('#execution-capability-help')
  await capability.focus()
  await expect(capability).toBeFocused()
  await expect(capability).toContainText(/not supported|unavailable/)
  await screenshot(page, 'after-run')

  for (const name of ['Simulate', 'Component'] as const) {
    await tab(page, name).click()
    await page.getByRole('button', { name: 'Collapse Ribbon', exact: true }).click()
    await expect(page.locator('.component-panel')).toHaveAttribute('data-drawer-occupied', 'false')
    await tab(page, name).click()
    await expect(page.locator('.component-panel')).toHaveAttribute('data-drawer-occupied', 'true')
  }
  await page.getByRole('button', { name: 'Read full system message', exact: true }).click()
  await expect(page.locator('#system-message-details')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('#system-message-details')).toBeHidden()
  await stable(page)
  const after = await nativeShellEvidence(page)
  expect(after).toEqual(before)
  await expect(workspaceCanvas(page)).toHaveAttribute('data-ribbon-identity', 'native-original')
  await expect(contents(page)).toHaveValue(moved)
  await expect(page.getByLabel('Workspace magnification', { exact: true })).toHaveText(zoom!)
  await expect(placement).toHaveValue(selected)
  const header = page.locator('.app-titlebar')
  await header.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(contents(page)).toHaveValue(original)
  await header.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(contents(page)).toHaveValue(moved)
  expect({ mutations, sockets }).toEqual({ mutations: 0, sockets: 0 })
  await writeFile(resolve(directory, 'native-stability.json'), JSON.stringify({ before, after, mutations, sockets }, null, 2))
})

test('Component groups, search, real drag placement and no ghost palette across Simulate', async ({ page }) => {
  test.skip(!token || !standardCatalog, 'Requires the local helper and selected standard native catalog')
  test.setTimeout(120_000)
  await start(page)
  await openStandardProject(page)
  await documentSelect(page).selectOption('schematic')
  const drawing = workbench(page).getByLabel('Schematic drawing', { exact: true })
  await expect(drawing).toBeVisible()
  const original = JSON.parse(await contents(page).inputValue())
  const families = page.getByRole('toolbar', { name: 'Component families', exact: true })
  await expect(families.locator('button[data-group]')).toHaveText(['Structure', 'Passive', 'Active', 'Output', 'Contacts', 'Logic ICs', 'Arithmetic ICs', 'Display', 'Instruments', 'Notation'])
  await expect(families.locator('[data-group="input"]')).toContainText('Contacts')
  await families.locator('[data-group="logic"]').click()
  const search = page.getByRole('searchbox', { name: 'Search components', exact: true })
  const hc08 = page.locator('.palette-items [data-component-type="SN74HC08N"]')
  await search.fill('74HC08')
  await expect(hc08).toBeVisible()
  await page.getByRole('button', { name: 'Clear component search', exact: true }).click()
  await expect(search).toHaveValue('')
  await search.fill('74HC08')

  const bounds = (await drawing.boundingBox())!
  const edit = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
    response.request().method() === 'POST' && response.request().postDataJSON().edit?.kind === 'place_component')
  await hc08.dragTo(drawing, { targetPosition: { x: bounds.width * 0.7, y: bounds.height * 0.7 } })
  const response = await edit
  expect(response.status()).toBe(200)
  const placed = response.request().postDataJSON().edit.placement
  expect(placed.component).toBe('TI-SN74HC08N')
  await expect(projectStatus(page)).toHaveText('Native graphical edit saved.')
  const instances = JSON.parse(await contents(page).inputValue()).payload.schematic.instances
  expect(instances).toHaveLength(original.payload.schematic.instances.length + 1)
  expect(instances.find((instance: { id: string }) => instance.id === placed.instance))
    .toMatchObject({ reference: placed.reference, component: { component: 'TI-SN74HC08N' } })
  await tab(page, 'Simulate').click()
  await expect(page.locator('#ribbon-palette')).toBeHidden()
  await expect(search).toBeHidden()
  await tab(page, 'Component').click()
  await expect(page.locator('#ribbon-palette')).toBeHidden()
  await families.locator('[data-group="logic"]').click()
  await expect(search).toBeVisible()
  await page.getByRole('button', { name: 'Collapse Ribbon', exact: true }).click()
  await expect(page.locator('#ribbon-palette')).toBeHidden()
  await tab(page, 'Simulate').click()
  await expect(page.locator('#ribbon-palette')).toBeHidden()
})

test('native import failure preserves the schematic and a project error exposes full footer text', async ({ page }) => {
  test.skip(!token || !standardCatalog, 'Requires the local helper and selected standard native catalog')
  test.setTimeout(120_000)
  test.info().annotations.push({ type: 'coverage gap', description: 'Native import and package status are local panel feedback. The footer does not receive native file notifications, filename text or the old zoom-area hint.' })
  await start(page)
  await openStandardProject(page)
  const initialFooter = await footer(page).boundingBox()
  await documentSelect(page).selectOption('schematic')
  await expect(workbench(page).getByLabel('Schematic drawing', { exact: true })).toBeVisible()
  const bytes = await contents(page).inputValue()
  await workbench(page).getByLabel('Apply CircuitGraph to the native schematic').setInputFiles({
    name: 'long-' + 'filename-'.repeat(25) + '.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{invalid'),
  })
  await expect(workbench(page).getByRole('alert')).toBeVisible()
  await expect(contents(page)).toHaveValue(bytes)
  await screenshot(page, 'after-native-import-error')
  await workbench(page).getByText('Native project package', { exact: true }).click()
  await workbench(page).getByRole('button', { name: 'Export .cirpkg' }).click()
  await expect(projectStatus(page)).toContainText(/Exported .*\.cirpkg/)
  expect(await footer(page).boundingBox()).toEqual(initialFooter)

  await page.goto('/unknown/ribbon/project/error')
  await expect(message(page)).toContainText('This workspace address does not exist.')
  const error = (await message(page).textContent())!
  await page.getByRole('button', { name: 'Read full system message', exact: true }).click()
  const details = page.locator('#system-message-details')
  await expect(details).toBeFocused()
  await expect(details).toContainText(error)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Read full system message', exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'Dismiss system message', exact: true }).click()
  await expect(message(page)).not.toHaveText(error)
  await singleRow(page, false)

  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  await openAssembly(page)
  await workspaceCanvas(page).scrollIntoViewIfNeeded()
  const before = await nativeShellEvidence(page)
  const zoomArea = footer(page).getByRole('button', { name: 'Zoom To Area', exact: true })
  await zoomArea.click()
  await expect(zoomArea).toHaveAttribute('aria-pressed', 'true')
  await workspaceCanvas(page).press('Escape')
  await expect(zoomArea).toHaveAttribute('aria-pressed', 'false')
  await workspaceCanvas(page).scrollIntoViewIfNeeded()
  await stable(page)
  expect(await nativeShellEvidence(page)).toEqual(before)
  await expect(page.locator('.file-error,.editor-error,.graphics-notice,.placement-notice,.zoom-area-notice,.marquee-notice,.duplicate-notice')).toHaveCount(0)
})

for (const dpr of [1, 2]) test('responsive native Ribbon at DPR ' + dpr + ', reduced motion and rapid toggles', async ({ browser, baseURL }) => {
  test.skip(!token || !standardCatalog, 'Requires the local helper and selected standard native catalog')
  test.setTimeout(180_000)
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dpr, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const layouts: unknown[] = []
  try {
    await start(page)
    await openAssembly(page)
    for (const width of [1440, 1280, 900, 480]) {
      await page.setViewportSize({ width, height: 1000 })
      await tab(page, 'Component').click()
      await workspaceCanvas(page).scrollIntoViewIfNeeded()
      await stable(page)
      await singleRow(page, true)
      const before = await nativeShellEvidence(page), footerBefore = await footer(page).boundingBox()
      expect(before.graphics.dpr).toBe(dpr)
      await tab(page, 'File').click()
      const fileBounds = (await filePanel(page).boundingBox())!
      expect(fileBounds.x).toBeGreaterThanOrEqual(0)
      expect(fileBounds.x + fileBounds.width).toBeLessThanOrEqual(width)
      for (let index = 0; index < 5; index++) {
        await tab(page, index % 2 ? 'Component' : 'Simulate').click()
        await page.getByRole('button', { name: 'Collapse Ribbon', exact: true }).click()
        await tab(page, index % 2 ? 'Component' : 'Simulate').click()
      }
      await tab(page, 'Component').click()
      await expect(page.locator('.component-panel')).toHaveAttribute('data-drawer-occupied', 'true')
      await workspaceCanvas(page).scrollIntoViewIfNeeded()
      await stable(page)
      const after = await nativeShellEvidence(page)
      expect(after).toEqual(before)
      expect(await footer(page).boundingBox()).toEqual(footerBefore)
      await singleRow(page, true)
      await screenshot(page, 'after-' + width + '-dpr' + dpr)
      layouts.push({ width, dpr, native: after, header: await page.locator('.app-titlebar').boundingBox(),
        footer: footerBefore, message: await message(page).boundingBox(),
        viewportControls: await footer(page).getByRole('toolbar', { name: 'Workspace view controls', exact: true }).evaluateAll(elements =>
          elements.map(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth }))) })
    }
    await writeFile(resolve(directory, 'after-layout-dpr' + dpr + '.json'), JSON.stringify(layouts, null, 2))
  } finally {
    await context.close()
  }
})

for (const stop of [true, false]) test('pending canonical Create retains one Ribbon owner across tabs (' + (stop ? 'Stop' : 'release') + ')', async ({ page, context }) => {
  test.skip(!projectionFixture || !password, 'Requires the approved Virtual Digital station, native graph fixture and test administrator')
  test.setTimeout(90_000)
  test.info().annotations.push({ type: 'coverage gap', description: 'Physical Ribbon execution no longer starts preflight or exposes Cancel before Create. This case checks the same Ribbon ownership against a held, committed canonical Create, with Stop or a single Run.' })
  await start(page)
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.getByLabel('Username', { exact: true }).fill('e2e_admin')
  await page.getByLabel('Password', { exact: true }).fill(password!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
  await expectEventConnection(page)
  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = { Origin: new URL(page.url()).origin, 'X-CIRNET-CSRF': session.csrf_token }
  const project = await context.request.post('/api/projects', {
    headers, data: { name: 'Ribbon ownership ' + randomUUID(), description: '' },
  })
  expect(project.status()).toBe(201)
  const { project_id: projectId } = await project.json()
  const saved = await context.request.post('/api/v3/projects/' + projectId + '/circuits', {
    headers, data: { name: 'Canonical Ribbon AND', graph: JSON.parse(await readFile(projectionFixture!, 'utf8')) },
  })
  expect(saved.status()).toBe(201)
  const { document_id: documentId, revision } = await saved.json() as VirtualCircuitDocument
  await page.goto('/projects/' + projectId + '/circuits/' + documentId)
  const remote = page.getByRole('region', { name: 'Project Manager', exact: true })
  await expect(remote.getByLabel('Server save status')).toHaveText('Selected revision ' + revision)
  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  const marker = workbench(page)
  await marker.evaluate(element => element.setAttribute('data-ribbon-owner', 'original'))
  const creates: string[] = [], runs: string[] = [], stops: string[] = []
  const createPath = '/api/v3/experiments'
  const primary = (name: string) => controls(page).getByRole('button', { name, exact: true })
  let release!: () => void, committed!: (record: ExperimentRecord) => void
  const held = new Promise<void>(resolve => release = resolve)
  const createCompleted = new Promise<ExperimentRecord>(resolve => committed = resolve)
  page.on('request', request => {
    if (request.method() !== 'POST') return
    const path = new URL(request.url()).pathname
    if (path === createPath) creates.push(path)
    if (/\/run$/.test(path)) runs.push(path)
    if (/\/stop$/.test(path)) stops.push(path)
  })
  await page.route(url => url.pathname === createPath, async route => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON()
    expect(body).toMatchObject({ circuit_document_id: documentId, circuit_revision: revision })
    expect(body).not.toHaveProperty('circuit_graph')
    const response = await route.fetch({ maxRetries: 0 })
    expect(response.status()).toBe(201)
    committed(await response.json() as ExperimentRecord)
    await held
    await route.fulfill({ response })
  })
  try {
    await tab(page, 'Simulate').click()
    await expect(primary('Run')).toBeEnabled()
    await primary('Run').click()
    const record = await createCompleted
    const experimentPath = '/api/experiments/' + record.experiment_id
    for (let index = 0; index < 2; index++) {
      await tab(page, 'Component').click()
      await page.getByRole('button', { name: 'Collapse Ribbon', exact: true }).click()
      await tab(page, 'Simulate').click()
      await expect(primary('Stop')).toBeEnabled()
    }
    expect({ creates, runs, stops }).toEqual({ creates: [createPath], runs: [], stops: [] })
    if (stop) await primary('Stop').click()
    release()
    if (stop) {
      await expect.poll(async () => (await (await context.request.get(experimentPath)).json()).state, { timeout: 30_000 }).toBe('COMPLETE')
      expect(stops).toEqual([experimentPath + '/stop'])
      expect(runs).toEqual([])
    } else {
      await expect.poll(() => runs, { timeout: 30_000 }).toEqual([experimentPath + '/run'])
    }
    expect(creates).toEqual([createPath])
    await expect(marker).toHaveAttribute('data-ribbon-owner', 'original')
    await writeFile(resolve(directory, 'pending-create-' + (stop ? 'stop' : 'release') + '.json'),
      JSON.stringify({ experimentId: record.experiment_id, creates, runs, stops }, null, 2))
  } finally {
    release()
  }
})
