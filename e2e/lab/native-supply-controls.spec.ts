import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import type { Camera, Object3D } from 'three'
import { authoredAssembly, benchPlacement, nativeBoard, openAssemblyFixture } from '../helpers/native-assembly-fixture'
import { observeNativeScene, sceneReady, workspaceCanvas } from '../helpers/native-scene'

test('native 3D supply knob commits one setpoint and preserves the physical link through history', async ({ page }) => {
  const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
  test.skip(!token || !process.env.CIRNET_E2E_STANDARD_CATALOG,
    'Requires the native helper and standard catalog')
  test.setTimeout(180_000)
  page.setDefaultTimeout(15_000)
  await observeNativeScene(page)
  await page.goto('/')
  const board = benchPlacement('BB', 'board', [-6, 0, 0])
  await openAssemblyFixture(page, { instances: [board], boards: [nativeBoard(board.id)] })
  const project = page.getByRole('region', { name: 'Native project', exact: true })
  const documents = project.getByLabel('Native document', { exact: true })
  const status = project.getByRole('status')
  await documents.selectOption('schematic')
  await project.getByRole('button', { name: 'Read linked component variants' }).click()
  const variants = project.getByRole('combobox', { name: 'Native component variant', exact: true })
  const supply = variants.locator('option').filter({ hasText: /Power Supply.*isolated DC/i })
  await expect(supply).toHaveCount(1)
  await variants.selectOption((await supply.getAttribute('value'))!)
  await project.getByLabel('Component reference').fill('PS')
  await project.getByRole('button', { name: 'Place on sheet' }).click()
  await expect(status).toHaveText('Native graphical edit saved.')
  await documents.selectOption('assembly')

  const assembly = project.getByRole('region', { name: 'Native 3D assembly' })
  const placementPanel = assembly.locator('details').filter({ hasText: 'Assembly placement and mounting' })
  if (await placementPanel.getAttribute('open') === null) await placementPanel.locator('summary').click()
  const placementSchematic = placementPanel.getByRole('combobox', { name: 'Placement schematic', exact: true })
  await expect(placementSchematic).toBeVisible()
  await placementSchematic.selectOption('schematic')
  await assembly.getByRole('button', { name: 'Read placements', exact: true }).click()
  await assembly.getByRole('combobox', { name: 'Schematic instance', exact: true }).selectOption({ index: 1 })
  await assembly.getByRole('button', { name: 'Add component', exact: true }).click()
  await expect(status).toHaveText('Native assembly placement saved.')

  await project.getByText('Assembly wiring', { exact: true }).click()
  await project.getByLabel('Wiring schematic', { exact: true }).selectOption('schematic')
  await project.getByRole('button', { name: 'Read assembly endpoints', exact: true }).click()
  const starts = project.getByLabel('Wire start', { exact: true })
  const plus = starts.locator('option').filter({ hasText: / · PLUS$/ })
  await expect(plus).toHaveCount(1)
  const plusName = (await plus.innerText()).trim()
  const instance = plusName.split(' · ')[0]
  await starts.selectOption((await plus.getAttribute('value'))!)
  await project.getByLabel('Wire end', { exact: true }).selectOption({ label: 'BB · terminal_cA_c10' })
  await project.getByRole('button', { name: 'Connect assembly endpoints', exact: true }).click()
  await expect(status).toHaveText('Native assembly link saved.')
  const linkedAssembly = await authoredAssembly(page).inputValue()
  expect(JSON.parse(linkedAssembly).payload.assembly.extensions['cirnet.physical-links.v1']).toEqual(
    expect.arrayContaining([expect.objectContaining({ start: { kind: 'port', instance, port: 'PLUS' },
      end: { kind: 'contact', board: 'BB', contact: 'terminal_cA_c10' } })]))
  await assembly.getByRole('button', { name: 'Fit assembly', exact: true }).click()
  await page.getByRole('button', { name: 'View FRONT', exact: true }).press('Enter')
  const canvas = workspaceCanvas(page)
  await canvas.scrollIntoViewIfNeeded()
  await sceneReady(page)

  type SceneCanvas = HTMLCanvasElement & { nativeSceneProbe?: { scene: Object3D; camera: Camera } }
  async function measure() {
    return canvas.evaluate((element, id) => {
      const surface = element as SceneCanvas
      const probe = surface.nativeSceneProbe
      const model = probe?.scene.getObjectByName('native-assembly')?.children.find(child => child.userData.assemblyId === id)
      const knob = model?.getObjectByName('supply-knob-0')
      const display = model?.getObjectByName('supply-display')
      if (!probe || !knob || !display) throw new Error('The rendered supply controls are unavailable.')
      const position = knob.position.clone().set(0, 0, .11)
      const point = knob.localToWorld(position).project(probe.camera)
      const rect = surface.getBoundingClientRect()
      return { voltage: display.userData.settings[1] as number,
        x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 }
    }, instance)
  }
  await expect.poll(async () => (await measure()).voltage).toBe(5)
  let last = ''
  await expect.poll(async () => {
    const point = await measure(), current = JSON.stringify([point.x, point.y])
    const stable = current === last
    last = current
    return stable
  }, { intervals: [120] }).toBe(true)

  const editRequests: unknown[] = []
  page.on('request', request => {
    if (!request.url().endsWith(':18173/project') || request.method() !== 'POST') return
    const body = request.postDataJSON()
    if (body.action === 'edit_design') editRequests.push(body.edit)
  })
  const point = await measure()
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 20, point.y, { steps: 4 })
  await expect.poll(async () => (await measure()).voltage).toBeCloseTo(6)
  expect(editRequests).toHaveLength(0)
  await canvas.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true, isPrimary: true })
  await page.mouse.up()
  await expect.poll(async () => (await measure()).voltage).toBe(5)
  await expect(authoredAssembly(page)).toHaveValue(linkedAssembly)
  expect(editRequests).toHaveLength(0)

  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 20, point.y, { steps: 4 })
  await page.mouse.up()
  await expect(status).toHaveText('Native graphical edit saved.')
  expect(editRequests).toEqual([expect.objectContaining({
    kind: 'set_component_parameter', parameter: 'voltage', unit: 'volt', value: '6',
  })])
  await expect.poll(async () => (await measure()).voltage).toBe(6)
  const drawing = await page.request.post('http://127.0.0.1:18173/project', {
    headers: { Origin: new URL(page.url()).origin, Authorization: 'Bearer ' + token },
    data: { action: 'read', id: 'schematic' },
  })
  expect(drawing.ok()).toBe(true)
  const drawingBytes = (await drawing.json()).contents as string
  const expectedAssembly = JSON.parse(linkedAssembly)
  const pinned = expectedAssembly.payload.assembly.instances.find((item: { id: string }) => item.id === instance)
  pinned.schematic.document.sha256 = createHash('sha256').update(drawingBytes).digest('hex')
  const powered = await authoredAssembly(page).inputValue()
  expect(JSON.parse(powered)).toEqual(expectedAssembly)
  await project.getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect.poll(async () => (await measure()).voltage).toBe(5)
  await expect(authoredAssembly(page)).toHaveValue(linkedAssembly)
  await project.getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect.poll(async () => (await measure()).voltage).toBe(6)
  await expect(authoredAssembly(page)).toHaveValue(powered)
})
