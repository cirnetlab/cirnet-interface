import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CircuitGraphV13, VirtualCircuitDocument } from '@cirnet/contracts/dto'
import { restartApiProcess } from '../helpers/lifecycle'

const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
const password = process.env.CIRNET_E2E_ADMIN_PASSWORD
const fixture = join(import.meta.dirname, '..', 'lab', 'fixtures', 'native-and')
const workbench = (page: Page) => page.getByRole('region', { name: 'Native project', exact: true })
const panel = (page: Page) => page.getByRole('region', { name: 'Project Manager', exact: true })
const status = (page: Page) => panel(page).getByLabel('Server save status', { exact: true })
const contents = (page: Page) => workbench(page).getByLabel('Native document contents', { exact: true })
const projectionName = (page: Page) => panel(page).getByLabel('Projection name', { exact: true })
const saveNew = (page: Page) => panel(page).getByRole('button', { name: 'Save as new Remote circuit', exact: true })
const update = (page: Page) => panel(page).getByRole('button', { name: 'Update selected Remote revision', exact: true })
const documentPath = (id: string) => '/api/v3/circuits/' + id
const deepLink = (document: VirtualCircuitDocument) => '/projects/' + document.project_id + '/circuits/' + document.document_id

test.beforeEach(({ page }) => page.setDefaultTimeout(15_000))

async function projects(page: Page) {
  await workbench(page).getByRole('button', { name: 'Remote projects', exact: true }).click()
  await expect(panel(page)).toBeVisible()
}

async function createProject(page: Page, name: string) {
  await panel(page).getByLabel('New project name', { exact: true }).fill(name)
  await panel(page).getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(panel(page).getByRole('button', { name: 'Update project', exact: true })).toBeEnabled()
}

async function openNative(page: Page, register = false) {
  const project = workbench(page)
  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  await project.getByLabel('Project helper token').fill(token!)
  const opened = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
    response.request().method() === 'POST' && response.request().postDataJSON().action === 'open')
  await project.getByRole('button', { name: 'Open native project' }).click()
  const response = await opened
  if (register && !response.ok()) {
    await project.getByLabel('Native project ID').fill('native-projects')
    await project.getByLabel('Native project name').fill('Native Projects acceptance')
    await project.getByRole('button', { name: 'Create native project' }).click()
  } else {
    expect(response.ok()).toBe(true)
  }
  const documents = project.getByLabel('Native document', { exact: true })
  await expect(documents).toBeVisible()
  if (register && process.env.CIRNET_E2E_STANDARD_CATALOG && await documents.locator('option').count() === 1) {
    await project.getByRole('button', { name: 'Initialize standard workspace', exact: true }).click()
    await expect(project.getByRole('status')).toHaveText('Standard library, schematic and assembly are ready.')
  }
  if (register && await documents.locator('option[value="projects-schematic"]').count() === 0) {
    const [library, source] = await Promise.all([
      readFile(join(fixture, 'lab-library.cirlib'), 'utf8'),
      readFile(join(fixture, 'schematic.cirsch'), 'utf8'),
    ])
    const schematic = { ...JSON.parse(source), id: 'projects-schematic', extensions: { 'io.cirnet.e2e': { nested: ['retain', 42] } } }
    await project.getByText('Register native resources', { exact: true }).click()
    const libraryExists = await documents.locator('option[value="lab-library"]').count() !== 0
    const libraryEntry = {
      entry: { id: 'lab-library', kind: 'library', schema_version: 'cirnet-library-1.1', path: 'lab-library.cirlib', links: [] },
      contents: library,
    }
    await project.getByLabel('Document entries and contents (JSON)').fill(JSON.stringify([
      ...(libraryExists ? [] : [libraryEntry]),
      {
        entry: { id: 'projects-schematic', kind: 'schematic', schema_version: 'cirnet-schematic-1.1', path: 'projects-schematic.cirsch',
          links: [{ relationship: 'library', target: 'lab-library' }] },
        contents: JSON.stringify(schematic),
      },
    ]))
    await project.getByRole('button', { name: 'Register documents' }).click()
    await expect(project.getByRole('status')).toHaveText('Native documents registered.')
  }
  await documents.selectOption('projects-schematic')
  await expect(contents(page)).toBeVisible()
}

async function exactProjection(page: Page) {
  const pending = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
    response.request().method() === 'POST' && response.request().postDataJSON().action === 'project')
  await workbench(page).getByRole('button', { name: 'Generate CircuitGraph 1.3' }).click()
  const response = await pending
  expect(response.status()).toBe(200)
  const graph = JSON.parse((await response.json()).graph) as CircuitGraphV13
  expect(graph).toMatchObject({ schema_version: '1.3', provenance: { kind: 'native' } })
  expect(graph.instances).not.toHaveLength(0)
  await expect(workbench(page).getByRole('status')).toHaveText('Projection ready for validation and saving.')
  return graph
}

async function saveProjection(page: Page, name: string) {
  await projectionName(page).fill(name)
  const saved = page.waitForResponse(response => response.request().method() === 'POST' &&
    /\/api\/v3\/projects\/[^/]+\/circuits$/.test(new URL(response.url()).pathname))
  await saveNew(page).click()
  const response = await saved
  expect(response.status()).toBe(201)
  const document = await response.json() as VirtualCircuitDocument
  expect(document).toMatchObject({ name, revision: 1 })
  await expect(status(page)).toHaveText('Selected revision 1')
  return document
}

async function selectRevision(page: Page, name: string, revision: number) {
  await panel(page).getByRole('button', { name: 'Select saved circuit ' + name, exact: true }).click()
  await expect(status(page)).toHaveText('Selected revision ' + revision)
}

async function login(page: Page) {
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.getByLabel('Username', { exact: true }).fill('e2e_admin')
  await page.getByLabel('Password', { exact: true }).fill(password!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
}

function variantBytes(bytes: string, sheetName: string) {
  const parsed = JSON.parse(bytes)
  parsed.payload.schematic.sheets[0].name = sheetName
  return JSON.stringify(parsed)
}

test('native projection Save As, deep-link reload and API restart preserve exact revisions and the session', async ({ page, context }) => {
  test.skip(!token, 'Requires the real local Native Project Manager helper')
  test.setTimeout(120_000)
  await page.goto('/')
  await openNative(page, true)
  const canonical = await exactProjection(page)
  const drawing = workbench(page).getByLabel('Schematic drawing', { exact: true })
  await drawing.evaluate(element => element.setAttribute('data-project-navigation', 'preserved'))
  const initialBytes = await contents(page).inputValue()
  expect(JSON.parse(initialBytes).extensions['io.cirnet.e2e']).toEqual({ nested: ['retain', 42] })
  await projects(page)
  await createProject(page, 'Persistence ' + randomUUID())
  const document = await saveProjection(page, 'Original projection')
  expect(document.graph).toEqual(canonical)
  await expect(drawing).toHaveAttribute('data-project-navigation', 'preserved')
  expect(await (await context.request.get(documentPath(document.document_id))).json()).toEqual(document)

  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  const updatedBytes = variantBytes(initialBytes, 'Native sheet ' + randomUUID())
  await contents(page).fill(updatedBytes)
  await projects(page)
  await projectionName(page).fill('Updated projection')
  await expect(update(page)).toBeDisabled()
  expect((await (await context.request.get(documentPath(document.document_id))).json()).revision).toBe(1)
  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  await workbench(page).getByRole('button', { name: 'Save native document', exact: true }).click()
  await expect(workbench(page).getByRole('status')).toHaveText('Native document saved.')
  const updatedGraph = await exactProjection(page)
  await projects(page)
  await selectRevision(page, 'Original projection', 1)
  await projectionName(page).fill('Updated projection')
  await update(page).click()
  await expect(status(page)).toHaveText('Selected revision 2')
  const address = deepLink(document)
  const principalId = (await (await context.request.get('/api/auth/session')).json()).principal.principal_id
  await page.goto(address)
  await expect(status(page)).toHaveText('Selected revision 2')
  await page.reload()
  await expect(status(page)).toHaveText('Selected revision 2')
  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  await expect(workbench(page).getByLabel('Project helper token')).toBeVisible()

  if (process.env.CIRNET_E2E_DATA_DIR) {
    await restartApiProcess()
    expect((await (await context.request.get('/api/auth/session')).json()).principal.principal_id).toBe(principalId)
    await page.reload()
    await expect(status(page)).toHaveText('Selected revision 2')
  } else {
    test.info().annotations.push({ type: 'coverage gap', description: 'The current backend harness does not expose its owned actual-process restart mailbox.' })
  }
  await expect(page).toHaveURL(new RegExp(address + '$'))
  expect(await (await context.request.get(documentPath(document.document_id))).json())
    .toMatchObject({ document_id: document.document_id, graph: updatedGraph, name: 'Updated projection', revision: 2 })
  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  await openNative(page)
  await expect(contents(page)).toHaveValue(updatedBytes)
  expect(JSON.parse(await contents(page).inputValue()).extensions['io.cirnet.e2e']).toEqual({ nested: ['retain', 42] })
})

test('unknown and inaccessible project addresses show an error inside the mounted workspace', async ({ page }) => {
  await page.goto('/unknown/workspace/resource')
  await expect(panel(page).getByRole('alert')).toContainText('does not exist')
  await expect(page).toHaveURL(/\/unknown\/workspace\/resource$/)
  await expect(workbench(page)).toBeVisible()
  await page.goto('/projects/missing-project/circuits/missing-document')
  await expect(panel(page).getByRole('alert')).toBeVisible()
  await expect(page).toHaveURL(/\/projects\/missing-project\/circuits\/missing-document$/)
  await expect(workbench(page)).toBeVisible()
})

test('two browser tabs preserve the native draft and Save As leaves the conflicting Remote revision intact', async ({ page, context }) => {
  test.skip(!token, 'Requires the real local Native Project Manager helper')
  test.setTimeout(120_000)
  await page.goto('/')
  await openNative(page, true)
  await projects(page)
  const projectName = 'Conflict ' + randomUUID()
  await createProject(page, projectName)
  const document = await saveProjection(page, 'Original projection')
  const other = await context.newPage()
  try {
    await other.goto(deepLink(document))
    await expect(status(other)).toHaveText('Selected revision 1')
    await other.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
    await openNative(other)
    const bytes = await contents(other).inputValue()
    const draft = variantBytes(bytes, 'Second tab authoring ' + randomUUID())
    await contents(other).fill(draft)
    await expect(workbench(other)).toContainText('Recovery copy saved in this browser.')
    await projectionName(page).fill('First writer')
    await update(page).click()
    await expect(status(page)).toHaveText('Selected revision 2')
    await projects(other)
    await projectionName(other).fill('Second tab projection')
    await expect(update(other)).toBeDisabled()
    await other.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
    await expect(contents(other)).toHaveValue(draft)
    await workbench(other).getByRole('button', { name: 'Save native document', exact: true }).click()
    await expect(workbench(other).getByRole('status')).toHaveText('Native document saved.')
    const forkGraph = await exactProjection(other)
    await projects(other)
    await projectionName(other).fill('Second tab projection')
    const rejected = other.waitForResponse(response => response.request().method() === 'PUT' &&
      new URL(response.url()).pathname === documentPath(document.document_id))
    await update(other).click()
    expect([409, 412]).toContain((await rejected).status())
    await expect(panel(other).getByRole('alert')).toBeVisible()
    await expect(status(other)).toHaveText('Selected revision 1')
    const fork = await saveProjection(other, 'Second tab projection')
    expect(fork.document_id).not.toBe(document.document_id)
    expect(fork.graph).toEqual(forkGraph)
    expect(await (await context.request.get(documentPath(document.document_id))).json())
      .toMatchObject({ name: 'First writer', revision: 2, graph: document.graph })

    await panel(other).getByRole('button', { name: 'Delete project', exact: true }).click()
    await panel(other).getByRole('button', { name: 'Confirm project action', exact: true }).click()
    await expect(status(other)).toHaveText('No saved revision selected')
    expect((await context.request.get(documentPath(fork.document_id))).status()).toBe(404)
    await other.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
    await expect(contents(other)).toHaveValue(draft)
  } finally {
    await other.close()
  }
})

test('explicit guest transfer preserves the native IndexedDB draft and the Remote projection', async ({ page, context }) => {
  test.skip(!token || !password, 'Requires the real local Native Project Manager helper and test account')
  test.setTimeout(120_000)
  await page.goto('/')
  await openNative(page, true)
  const name = 'Private recovery ' + randomUUID()
  const canonical = await exactProjection(page)
  await projects(page)
  const guestProject = 'Guest transfer ' + randomUUID()
  await createProject(page, guestProject)
  const guestDocument = await saveProjection(page, 'Guest saved projection')
  expect(guestDocument.graph).toEqual(canonical)
  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  const bytes = await contents(page).inputValue()
  const draft = variantBytes(bytes, name)
  await contents(page).fill(draft)
  await expect(workbench(page)).toContainText('Recovery copy saved in this browser.')
  await page.reload()
  await openNative(page)
  await expect(contents(page)).toHaveValue(bytes)
  await workbench(page).getByRole('button', { name: 'Restore native draft', exact: true }).click()
  await expect(contents(page)).toHaveValue(draft)
  await workbench(page).evaluate(element => element.setAttribute('data-project-workspace', 'same'))

  await login(page)
  await expect(workbench(page)).toHaveAttribute('data-project-workspace', 'same')
  await openNative(page)
  await expect(contents(page)).toHaveValue(bytes)
  await expect(workbench(page).getByRole('button', { name: 'Restore native draft', exact: true })).toBeHidden()
  expect((await context.request.get(documentPath(guestDocument.document_id))).status()).toBe(403)
  await projects(page)
  const guestProjectButton = panel(page).getByRole('button', { name: 'Open project ' + guestProject, exact: true })
  await expect(guestProjectButton).toBeHidden()
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  const transfer = page.getByLabel('Guest data transfer', { exact: true })
  await expect(transfer).toBeVisible()
  await page.getByLabel('Confirm guest data transfer', { exact: true }).check()
  await page.getByRole('button', { name: 'Claim guest data', exact: true }).click()
  await expect(transfer).toBeHidden()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Refresh projects', exact: true }).click()
  await expect(guestProjectButton).toBeVisible()
  await guestProjectButton.click()
  await selectRevision(page, 'Guest saved projection', 1)
  expect((await (await context.request.get(documentPath(guestDocument.document_id))).json()).graph).toEqual(canonical)
  await page.getByRole('button', { name: 'Close Project Manager', exact: true }).click()
  await expect(contents(page)).toHaveValue(bytes)
  await workbench(page).getByRole('button', { name: 'Restore native draft', exact: true }).click()
  await expect(contents(page)).toHaveValue(draft)
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
  await expect(workbench(page)).toHaveAttribute('data-project-workspace', 'same')
  await openNative(page)
  await expect(contents(page)).toHaveValue(bytes)
  await expect(workbench(page).getByRole('button', { name: 'Restore native draft', exact: true })).toBeHidden()
})
