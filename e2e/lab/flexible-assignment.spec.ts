import { expectEventConnection } from '../helpers/workbench-ui'
import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('actual authoring UI creates, reopens, updates and publishes a private CircuitGraph 1.3 reference from the open native project', async ({ page, context, browser }, testInfo) => {
  test.setTimeout(120_000)
  const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
  test.skip(!token, 'Requires the selected native helper')
  const name = 'Native reference ' + randomUUID()
  await page.goto('/')
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.getByLabel('Username', { exact: true }).fill('e2e_admin')
  await page.getByLabel('Password', { exact: true }).fill(process.env.CIRNET_E2E_ADMIN_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account', exact: true }).click()
  await expectEventConnection(page)
  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  const workbench = page.getByRole('region', { name: 'Native project', exact: true })
  const fixture = join(import.meta.dirname, 'fixtures', 'native-and')
  const [library, schematic] = await Promise.all([
    readFile(join(fixture, 'lab-library.cirlib'), 'utf8'),
    readFile(join(fixture, 'schematic.cirsch'), 'utf8'),
  ])
  await workbench.getByLabel('Project helper token').fill(token!)
  await workbench.getByLabel('Native project ID').fill('assignment-native')
  await workbench.getByLabel('Native project name').fill(name)
  await workbench.getByRole('button', { name: 'Create native project' }).click()
  await workbench.getByText('Register native resources', { exact: true }).click()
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
  ]))
  await workbench.getByRole('button', { name: 'Register documents' }).click()
  await expect(workbench.getByRole('status')).toHaveText('Native documents registered.')
  await workbench.getByLabel('Native document', { exact: true }).selectOption('schematic')
  await workbench.getByRole('button', { name: 'Assignments', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Assignments', exact: true })
  await panel.getByRole('button', { name: 'New assignment draft', exact: true }).click()
  const title = `${name} original`
  await panel.getByLabel('Assignment title', { exact: true }).fill(title)
  await panel.getByLabel('Assignment title', { exact: true }).press('Tab')
  await panel.getByLabel('Assessment policy', { exact: true }).selectOption('STRICT_TOPOLOGY')
  const projected = page.waitForResponse(response =>
    new URL(response.url()).port === '18173' && response.request().method() === 'POST' &&
    response.request().postDataJSON().action === 'project')
  await panel.getByRole('button', { name: 'Use current circuit as reference', exact: true }).click()
  const projection = await projected
  expect(projection.status()).toBe(200)
  const graph = JSON.parse((await projection.json()).graph)
  expect(graph.provenance).toMatchObject({kind: 'native', schematic_id: 'schematic', project_id: 'assignment-native'})
  await expect(panel.getByText('A saved reference snapshot is attached.')).toBeVisible()

  const id = await panel.getByLabel('Assignment ID', { exact: true }).inputValue()
  const base = `/api/v3/assignment-documents/${id}`
  const creating = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/v3/assignment-documents')
  await panel.getByRole('button', { name: 'Save assignment draft', exact: true }).click()
  const create = (await creating).postDataJSON()
  expect(create.definition.schema_version).toBe('3.0'); expect(create.definition.reference_design_graph).toEqual(graph)
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('revision 1')
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('saved')
  const savedResponse = await context.request.get(base)
  expect(savedResponse.status()).toBe(200)
  const saved = await savedResponse.json()
  expect(saved.definition.reference_design_graph).toEqual(graph); expect(saved.revision).toBe(1)
  // The UI performs its own real read; authoritative response bodies are read
  // through the context request API so router navigation cannot discard CDP data.
  // Use a distinct local value so "original" can become true only when the
  // confirmed reload has actually reached the store and rendered the form.
  await panel.getByLabel('Assignment title', { exact: true }).fill(`${name} local discard`)
  await panel.getByLabel('Assignment title', { exact: true }).press('Tab')
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('dirty')
  const reopening = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === base)
  await panel.getByRole('button', { name: 'Reload assignment draft', exact: true }).click()
  await panel.getByRole('button', { name: 'Replace assignment draft', exact: true }).click()
  const reloaded = await reopening
  expect(reloaded.status()).toBe(200); expect(await reloaded.finished()).toBeNull()
  await expect(panel.getByLabel('Assignment title', { exact: true })).toHaveValue(title)
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('saved')
  await panel.getByLabel('Assignment title', { exact: true }).fill(`${name} revised`)
  await panel.getByLabel('Assignment title', { exact: true }).press('Tab')
  const updating = page.waitForRequest(request => request.method() === 'PUT' && new URL(request.url()).pathname === base)
  await panel.getByRole('button', { name: 'Save assignment draft', exact: true }).click()
  const update = (await updating).postDataJSON()
  expect(update.base_revision).toBe(1); expect(update.definition.reference_design_graph).toEqual(graph)
  expect(update.definition.title).toBe(`${name} revised`)
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('revision 2')
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('saved')
  const revised = await (await context.request.get(base)).json()
  expect(revised.title).toBe(`${name} revised`); expect(revised.definition.reference_design_graph).toEqual(graph)
  await panel.getByRole('button', { name: 'Publish saved assignment', exact: true }).click()
  await expect(panel.getByLabel('Assignment save status', { exact: true })).toContainText('published revision 3')
  const published = await (await context.request.get(base)).json()
  expect(published.published_revision).toBe(3); expect(published.definition.reference_design_graph).toEqual(graph)
  const student = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    expect((await student.request.get('/api/auth/session')).status()).toBe(200)
    const response = await student.request.get(`/api/v3/assignments/${id}`)
    expect(response.status()).toBe(200)
    const view = await response.json()
    expect(view.document_kind).toBe('student'); expect(view).not.toHaveProperty('reference_design_graph'); expect(view).not.toHaveProperty('expected_behavior')
  } finally { await student.close() }
  await expect(workbench.getByLabel('Native document', { exact: true })).toHaveValue('schematic')
  await testInfo.attach('graph-1.3-assignment-reference', { body: Buffer.from(JSON.stringify({ assignment_id: id, revision: published.revision, published_revision: published.published_revision, graph })), contentType: 'application/json' })
})
