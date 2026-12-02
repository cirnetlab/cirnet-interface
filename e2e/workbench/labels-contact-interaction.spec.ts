import { expect, test, type Page } from '@playwright/test'
import type { Camera, Mesh, Object3D } from 'three'
import { authoredAssembly, benchPlacement, nativeBoard, openAssemblyFixture } from '../helpers/native-assembly-fixture'
import { observeNativeScene, projectAssemblyJumper, projectContact, projectModuleCenter, sceneReady, workspaceCanvas } from '../helpers/native-scene'

type Annotation = { text: string; paddingMm: number }
type Instance = {
  id: string
  parent?: string
  component?: object
  transform: { translation_mm: number[]; rotation_xyzw: number[]; scale: number[] }
  extensions?: { 'cirnet.board-annotation'?: Annotation }
}
type Jumper = {
  id: string
  start: { board: string; contact: string }
  end: { board: string; contact: string }
  color_rgb: number[]
  mode: 'orthogonal'
  frame: string
  points: { position_mm: number[]; frame: string }[]
}
type AssemblyPayload = { assembly: { instances: Instance[] }; jumpers: Jumper[] }

const project = (page: Page) => page.getByRole('region', { name: 'Native project', exact: true })
const assembly = (page: Page) => project(page).getByRole('region', { name: 'Native 3D assembly' })
const placements = (page: Page) => assembly(page).getByLabel('Assembly placement', { exact: true })
const contents = (page: Page) => authoredAssembly(page)
const readAssembly = async (page: Page): Promise<AssemblyPayload> => JSON.parse(await contents(page).inputValue()).payload
const annotations = (payload: AssemblyPayload) =>
  payload.assembly.instances.filter(item => item.extensions?.['cirnet.board-annotation'])
const update = (page: Page) => expect(project(page).getByRole('status')).toHaveText('Native graphical edit saved.')

async function openBoard(page: Page) {
  await observeNativeScene(page)
  await page.goto('/')
  const board = benchPlacement('BB', 'board', [0, 0, 0])
  await openAssemblyFixture(page, { instances: [board], boards: [nativeBoard(board.id)] })
  await sceneReady(page)
  await assembly(page).getByRole('button', { name: 'Fit assembly', exact: true }).click()
}

async function previewLabel(page: Page, text: string) {
  await page.locator('[data-group="notation"]').click()
  await page.locator('.palette-items [data-component-type="LABEL"]').click()
  await assembly(page).getByRole('textbox', { name: 'Label text', exact: true }).fill(text)
  await assembly(page).getByRole('button', { name: 'Preview Label', exact: true }).click()
}

async function placeLabel(page: Page, text: string) {
  const before = await contents(page).inputValue()
  await previewLabel(page, text)
  await workspaceCanvas(page).scrollIntoViewIfNeeded()
  const point = await projectContact(page, 'BB', 'terminal:B:18')
  await page.mouse.move(point.x, point.y)
  await expect(contents(page)).toHaveValue(before)
  await page.mouse.click(point.x, point.y)
  await update(page)
  const payload = await readAssembly(page)
  expect(annotations(payload)).toHaveLength(1)
  const label = annotations(payload)[0]
  expect(label.parent).toBe('BB')
  expect(label.extensions?.['cirnet.board-annotation']).toMatchObject({ text, paddingMm: 1 })
  expect(label).not.toHaveProperty('component')
  expect(payload.jumpers).toEqual([])
  return label
}

async function undoRedo(page: Page, before: string, after: string) {
  await project(page).getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect(contents(page)).toHaveValue(before)
  await project(page).getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect(contents(page)).toHaveValue(after)
}

function worldPosition(page: Page) {
  return assembly(page).getByText(/^Position \(mm\)/).innerText()
    .then(text => text.replace('Position (mm) ', '').split(', ').map(Number))
}

test.beforeEach(({ page }) => {
  page.setDefaultTimeout(15_000)
  test.skip(!process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN || !process.env.CIRNET_E2E_STANDARD_CATALOG,
    'Requires the native helper and standard catalog')
})

test('native Unicode board annotation keeps preview, persistence and history separate', async ({ page }) => {
  test.setTimeout(150_000)
  await openBoard(page)
  const initial = await contents(page).inputValue()
  await previewLabel(page, 'Cancelled annotation')
  await workspaceCanvas(page).press('Escape')
  await expect(contents(page)).toHaveValue(initial)

  const label = await placeLabel(page, 'Nguồn thử − 5 V < rail A 🧪')
  const placed = await contents(page).inputValue()
  await undoRedo(page, initial, placed)
  await placements(page).selectOption(label.id)
  await assembly(page).getByRole('button', { name: '+X', exact: true }).click()
  await expect(contents(page)).not.toHaveValue(placed)
  const moved = await contents(page).inputValue()
  const changed = annotations(await readAssembly(page))[0]
  expect(changed.transform.translation_mm[0]).toBeCloseTo(label.transform.translation_mm[0] + 1)
  expect(changed.extensions).toEqual(label.extensions)
  await undoRedo(page, placed, moved)

  await project(page).getByLabel('Native document', { exact: true }).selectOption('schematic')
  await expect(page.getByLabel('Schematic drawing', { exact: true })).toBeVisible()
  await project(page).getByLabel('Native document', { exact: true }).selectOption('assembly')
  await expect(contents(page)).toHaveValue(moved)
})

test('native board transforms carry its annotation and deletion detaches at exact world pose', async ({ page }) => {
  test.setTimeout(150_000)
  await openBoard(page)
  const label = await placeLabel(page, 'Dòng gốc')
  const initial = await contents(page).inputValue()
  await placements(page).selectOption(label.id)
  const position = await worldPosition(page)
  await placements(page).selectOption('BB')
  await assembly(page).getByRole('button', { name: '+X', exact: true }).click()
  await expect(contents(page)).not.toHaveValue(initial)
  await placements(page).selectOption(label.id)
  expect((await worldPosition(page))[0]).toBeCloseTo(position[0] + 1)

  const translated = await contents(page).inputValue()
  await placements(page).selectOption('BB')
  await assembly(page).getByRole('button', { name: 'Rotate placement', exact: true }).click()
  await expect(contents(page)).not.toHaveValue(translated)
  expect(annotations(await readAssembly(page))[0]).toEqual(label)
  const rotated = await contents(page).inputValue()
  await placements(page).selectOption(label.id)
  const beforeDetach = await worldPosition(page)
  await placements(page).selectOption('BB')
  await assembly(page).getByRole('button', { name: 'Delete placement', exact: true }).click()
  await expect(placements(page).locator('option[value="BB"]')).toHaveCount(0)
  const detached = annotations(await readAssembly(page))[0]
  expect(detached).not.toHaveProperty('parent')
  expect(detached.extensions).toEqual(label.extensions)
  await placements(page).selectOption(label.id)
  const afterDetach = await worldPosition(page)
  for (const [index, coordinate] of afterDetach.entries()) expect(coordinate).toBeCloseTo(beforeDetach[index], 9)
  await undoRedo(page, rotated, await contents(page).inputValue())
})

test('mixed board and copper copy remaps native IDs in one undoable transaction', async ({ page }) => {
  test.setTimeout(150_000)
  await observeNativeScene(page)
  await page.goto('/')
  const board = benchPlacement('BB', 'board', [0, 0, 0])
  const wire: Jumper = { id: 'W', start: { board: 'BB', contact: 'terminal_cA_c10' },
    end: { board: 'BB', contact: 'terminal_cF_c28' }, frame: 'BB', mode: 'orthogonal',
    color_rgb: [57, 126, 198], points: [{ position_mm: [-25, 25, 0], frame: 'BB' }] }
  const label = {
    id: 'NOTE', name: 'Board annotation', parent: board.id,
    transform: { translation_mm: [-25, 8, -10], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] },
    extensions: { 'cirnet.board-annotation': {
      version: 1, text: 'Grouped native annotation', fontSizeMm: 3, textColor: '#20252A',
      backgroundColor: '#FAFAF7', paddingMm: 1,
    } },
  }
  await openAssemblyFixture(page, { instances: [board, label], boards: [nativeBoard(board.id)], jumpers: [wire] })
  await sceneReady(page)
  const canvas = workspaceCanvas(page)
  const initial = await contents(page).inputValue()

  await page.getByRole('button', { name: 'View TOP', exact: true }).press('Enter')
  await assembly(page).getByRole('button', { name: 'Fit assembly', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded()
  let prior = ''
  await expect.poll(async () => {
    const point = await projectModuleCenter(page, board.id), current = JSON.stringify(point)
    const settled = current === prior
    prior = current
    return settled
  }, { intervals: [120] }).toBe(true)
  const boardPoint = await projectContact(page, board.id, 'terminal:J:11')
  const wirePoint = await projectAssemblyJumper(page)
  await page.mouse.click(boardPoint.x, boardPoint.y)
  await expect(placements(page)).toHaveValue(board.id)
  const notePoint = await canvas.evaluate((element, id) => {
    const canvas = element as HTMLCanvasElement & { nativeSceneProbe?: { scene: Object3D; camera: Camera } }
    const probe = canvas.nativeSceneProbe
    const note = probe?.scene.getObjectByName('native-assembly')?.children.find(item => item.userData.assemblyId === id)
    const sheet = note?.getObjectByName('label-sheet') as Mesh | undefined
    if (!probe || !sheet) throw new Error('The native annotation sheet is unavailable.')
    sheet.geometry.computeBoundingBox()
    const bounds = sheet.geometry.boundingBox!
    const local = bounds.getCenter(sheet.position.clone())
    local.y = bounds.max.y
    const point = sheet.localToWorld(local).project(probe.camera)
    const rect = canvas.getBoundingClientRect()
    return { x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 }
  }, label.id)
  await page.keyboard.down('Control')
  await page.mouse.click(wirePoint.x, wirePoint.y)
  await page.mouse.click(notePoint.x, notePoint.y)
  await page.keyboard.up('Control')
  await expect(placements(page)).toHaveValue('')
  await expect(contents(page)).toHaveValue(initial)
  await canvas.press('Control+c')
  await canvas.press('Control+v')
  await update(page)
  const copied = await readAssembly(page)
  const copyOfBoard = copied.assembly.instances.find(item => item.id !== 'BB' && !item.parent)
  expect(copyOfBoard).toBeDefined()
  const copyOfLabel = annotations(copied).find(item => item.id !== label.id)
  expect(copyOfLabel?.parent).toBe(copyOfBoard?.id)
  expect(copyOfLabel?.extensions).toEqual(label.extensions)
  expect(copied.jumpers).toHaveLength(2)
  const copyOfWire = copied.jumpers.find(item => item.id !== wire.id)
  expect(copyOfWire).toMatchObject({
    start: { ...wire.start, board: copyOfBoard?.id },
    end: { ...wire.end, board: copyOfBoard?.id },
    frame: copyOfBoard?.id,
    color_rgb: wire.color_rgb,
    points: [{ ...wire.points[0], frame: copyOfBoard?.id }],
  })
  await undoRedo(page, initial, await contents(page).inputValue())
})
