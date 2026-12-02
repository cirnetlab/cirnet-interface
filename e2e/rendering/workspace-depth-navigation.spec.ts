import { expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { getArtifactDirectory } from '../../scripts/utilities/artifact-paths.mjs'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { REVISION, type InstancedMesh, type Mesh, type Object3D, type PerspectiveCamera } from 'three'
import type { NativeJumperRoute } from '../../src/components/workbench/execution/nativeDesign'
import { authoredAssembly, benchPlacement, nativeBoard, openAssemblyFixture } from '../helpers/native-assembly-fixture'
import { nativeSceneEvidence, observeNativeScene, projectAssemblyJumper, projectContact, projectModuleCenter,
  sceneReady, workspaceCanvas } from '../helpers/native-scene'

type Canvas = HTMLCanvasElement & { nativeSceneProbe?: { scene: Object3D; camera: PerspectiveCamera; frames: number; memory: { geometries: number; textures: number } } }
const directory = getArtifactDirectory('depth-workspace-acceptance')
const nativeProjectAvailable = Boolean(process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN && process.env.CIRNET_E2E_STANDARD_CATALOG)
test.skip(!nativeProjectAvailable, 'Requires the native project helper and selected standard catalog.')

interface AssemblyPayload {
  assembly: { instances: ReturnType<typeof benchPlacement>[] }
  jumpers: (NativeJumperRoute & { id: string; start: { board: string; contact: string }; end: { board: string; contact: string } })[]
}
const readAssembly = async (page: Page): Promise<AssemblyPayload> =>
  (JSON.parse(await authoredAssembly(page).inputValue()) as { payload: AssemblyPayload }).payload

async function settled(page: Page) {
  let previous = '', stable = 0
  await expect.poll(async () => {
    const pose = await workspaceCanvas(page).evaluate(element => {
      const camera = (element as Canvas).nativeSceneProbe?.camera
      return camera ? JSON.stringify([...camera.position.toArray(), ...camera.quaternion.toArray(), ...camera.projectionMatrix.elements].map(value => Math.round(value * 1e7))) : ''
    })
    stable = pose && pose === previous ? stable + 1 : 0; previous = pose
    return stable
  }, { intervals: [100], timeout: 30_000 }).toBeGreaterThanOrEqual(2)
}

async function snapshot(page: Page) {
  return workspaceCanvas(page).evaluate((element, threeRevision) => {
    const canvas = element as Canvas, probe = canvas.nativeSceneProbe
    if (!probe) throw Error('Missing native workspace renderer.')
    const resources: unknown[] = []
    probe.scene.traverse(object => {
      if (object.userData.kind !== 'module' && object.name !== 'committed-wires') return
      object.traverse(child => {
        const mesh = child as Mesh
        if (!mesh.isMesh) return
        resources.push({ mesh: mesh.uuid, geometry: mesh.geometry.uuid, material: (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(material => material.uuid), matrix: [...mesh.matrixWorld.elements] })
      })
    })
    const gl = canvas.getContext('webgl2'), debug = gl?.getExtension('WEBGL_debug_renderer_info')
    return { near: probe.camera.near, far: probe.camera.far, position: probe.camera.position.toArray(), quaternion: probe.camera.quaternion.toArray(), resources, memory: probe.memory,
      graphics: { threeRevision, backend: debug ? gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER), depthBits: gl?.getParameter(gl.DEPTH_BITS), drawingBuffer: [canvas.width, canvas.height], dpr: window.devicePixelRatio } }
  }, REVISION)
}

async function open(page: Page, payload: Parameters<typeof openAssemblyFixture>[1]) {
  await observeNativeScene(page)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Open account', exact: true })).toHaveText('Guest', { timeout: 30_000 })
  await openAssemblyFixture(page, payload)
  await workspaceCanvas(page).scrollIntoViewIfNeeded()
  await sceneReady(page)
  await settled(page)
}

async function tool(page: Page, name: string) {
  const expand = page.getByRole('button', { name: 'Expand Tools', exact: true })
  if (await expand.isVisible()) await expand.click()
  await page.getByRole('button', { name, exact: true }).click()
}

test('real workspace depth navigation preserves native assembly bytes and model resources through toolbar zoom, right Orbit, pan, Fit and ViewCube', async ({ page }, info) => {
  test.setTimeout(300_000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await mkdir(directory, { recursive: true })
  await open(page, {
    instances: [benchPlacement('BB', 'board', [0, 0, 0]), benchPlacement('SCOPE', 'OSCILLOSCOPE', [-6, 0, -4]),
      benchPlacement('GEN', 'GENERATOR', [4, 0, -4])],
    boards: [nativeBoard('BB')],
    jumpers: [{ id: 'jumper', start: { board: 'BB', contact: 'terminal_cA_c10' }, end: { board: 'BB', contact: 'terminal_cD_c26' } }],
  })
  await page.getByRole('button', { name: 'Zoom To View Entire Circuit', exact: true }).click(); await settled(page)
  const original = await authoredAssembly(page).inputValue(), before = await snapshot(page), stages: unknown[] = []
  expect(before.resources.length).toBeGreaterThan(0)
  const canvas = workspaceCanvas(page), rect = await canvas.boundingBox(); if (!rect) throw Error('Missing canvas bounds.')
  const record = async (name: string) => {
    await settled(page)
    const state = await snapshot(page)
    expect(state.near).toBeGreaterThan(0); expect(state.far).toBeGreaterThan(state.near)
    expect([...state.position, ...state.quaternion, state.near, state.far].every(Number.isFinite)).toBe(true)
    expect(state.resources, `${name}: navigation does not rebuild or move models`).toEqual(before.resources)
    expect(await authoredAssembly(page).inputValue(), `${name}: navigation preserves the authored assembly`).toEqual(original)
    const path = resolve(directory, `${name}.png`); await canvas.screenshot({ path, timeout: 90_000 }); await info.attach(name, { path, contentType: 'image/png' })
    stages.push({ name, near: state.near, far: state.far, position: state.position, quaternion: state.quaternion, memory: state.memory })
    return state
  }
  for (const zoom of [50, 100, 1000]) {
    // Establish this direction's explicit Fit overview before each absolute
    // toolbar level, then exercise the actual +/- buttons from its 100% state.
    await page.getByRole('button', { name: 'Zoom To View Entire Circuit', exact: true }).click(); await settled(page)
    let current = Number((await page.getByLabel('Workspace magnification', { exact: true }).textContent())?.replace('%', ''))
    for (let clicks = 0; current !== zoom && clicks < 110; clicks++) {
      await page.getByRole('button', { name: current > zoom ? 'Zoom Out' : 'Zoom In', exact: true }).click()
      current = Number((await page.getByLabel('Workspace magnification', { exact: true }).textContent())?.replace('%', ''))
    }
    await expect(page.getByLabel('Workspace magnification', { exact: true })).toHaveText(`${zoom}%`)
    const preOrbit = await record(`zoom-${zoom}`)
    await page.mouse.move(rect.x + rect.width * .55, rect.y + rect.height * .55)
    await page.mouse.down({ button: 'right' }); await page.mouse.move(rect.x + rect.width * .55 + 90, rect.y + rect.height * .55 + 20, { steps: 12 }); await page.mouse.up({ button: 'right' })
    const postOrbit = await record(`zoom-${zoom}-right-orbit`)
    expect(postOrbit.quaternion).not.toEqual(preOrbit.quaternion)
  }
  await page.getByRole('button', { name: 'Zoom To View Entire Circuit', exact: true }).click(); await record('fit')
  for (const view of ['TOP', 'FRONT', 'TOP-FRONT-RIGHT']) {
    await page.getByRole('button', { name: `View ${view}`, exact: true }).press('Enter')
    await expect(page.getByRole('button', { name: `View ${view}`, exact: true })).toHaveAttribute('aria-pressed', 'true')
    await record(`view-${view.toLowerCase()}`)
  }
  const prePan = await snapshot(page)
  await page.mouse.move(rect.x + rect.width * .6, rect.y + rect.height * .6)
  await page.mouse.down({ button: 'middle' }); await page.mouse.move(rect.x + rect.width * .6 + 45, rect.y + rect.height * .6 + 20, { steps: 8 }); await page.mouse.up({ button: 'middle' })
  const postPan = await record('middle-pan'); expect(postPan.position).not.toEqual(prePan.position)
  await page.getByRole('button', { name: 'Zoom To Area', exact: true }).click()
  await page.mouse.move(rect.x + rect.width * .35, rect.y + rect.height * .35); await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * .7, rect.y + rect.height * .7, { steps: 10 }); await page.mouse.up()
  const area = await record('zoom-to-area'); expect(area.position).not.toEqual(postPan.position)
  await page.getByRole('button', { name: 'Home view', exact: true }).click()
  const home = await record('home-reset'); expect(home.quaternion).not.toEqual(area.quaternion)
  expect((await nativeSceneEvidence(page)).trustedPointerDowns).toBeGreaterThanOrEqual(5)
  expect(errors).toEqual([])
  const evidence = JSON.stringify({ before: { ...before, resources: undefined }, stages, assembly: JSON.parse(original), native: await nativeSceneEvidence(page) }, null, 2)
  await writeFile(resolve(directory, 'navigation-evidence.json'), evidence)
  await info.attach('native-navigation-evidence', { body: Buffer.from(evidence), contentType: 'application/json' })
})

test('native wire drawing and bend editing retain endpoints after adaptive navigation', async ({ page }, info) => {
  test.setTimeout(180_000)
  await open(page, { instances: [benchPlacement('BB', 'board', [0, 0, 0])], boards: [nativeBoard('BB')] })
  await page.getByRole('button', { name: 'View TOP', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Zoom To View Entire Circuit', exact: true }).click(); await settled(page)
  await tool(page, 'Wire')
  const start = await projectContact(page, 'BB', 'terminal:A:10'), end = await projectContact(page, 'BB', 'terminal:D:26'), corner = await projectContact(page, 'BB', 'terminal:A:26')
  await page.mouse.click(start.x, start.y)
  await page.mouse.move(corner.x, corner.y); await page.mouse.click(corner.x, corner.y, { button: 'right' })
  await page.mouse.move(end.x, end.y); await page.mouse.click(end.x, end.y)
  await expect.poll(async () => (await readAssembly(page)).jumpers?.length).toBe(1)
  const drawn = (await readAssembly(page)).jumpers[0]
  expect(drawn.start).toEqual({ board: 'BB', contact: 'terminal_cA_c10' })
  expect(drawn.end).toEqual({ board: 'BB', contact: 'terminal_cD_c26' })
  expect(drawn.points.length).toBeGreaterThan(0)
  await tool(page, 'Select')
  const wirePoint = await projectAssemblyJumper(page)
  await page.mouse.click(wirePoint.x, wirePoint.y)
  await expect(page.getByRole('region', { name: 'Jumper wire options', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Purple wire', exact: true }).click()
  await expect.poll(async () => (await readAssembly(page)).jumpers[0].color_rgb).toEqual([134, 86, 168])
  const recolored = (await readAssembly(page)).jumpers[0]
  const handle = await workspaceCanvas(page).evaluate(element => {
    const canvas = element as Canvas, probe = canvas.nativeSceneProbe!, handles = probe.scene.getObjectByName('wire-handles') as InstancedMesh
    if (!handles?.count) throw Error('Missing actual wire bend handles.')
    const matrix = handles.matrix.clone(); handles.getMatrixAt(0, matrix)
    const point = handles.position.clone().setFromMatrixPosition(matrix).applyMatrix4(handles.matrixWorld).project(probe.camera), rect = canvas.getBoundingClientRect()
    return { x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 }
  })
  await page.mouse.move(handle.x, handle.y); await page.mouse.down(); await page.mouse.move(handle.x - 24, handle.y + 15, { steps: 10 }); await page.mouse.up()
  await expect.poll(async () => (await readAssembly(page)).jumpers[0].points).not.toEqual(recolored.points)
  const edited = (await readAssembly(page)).jumpers[0]
  expect(edited.start).toEqual(drawn.start)
  expect(edited.end).toEqual(drawn.end)
  await page.getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect.poll(async () => (await readAssembly(page)).jumpers[0]).toEqual(recolored)
  await page.getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect.poll(async () => (await readAssembly(page)).jumpers[0]).toEqual(edited)
  await mkdir(directory, { recursive: true })
  await workspaceCanvas(page).screenshot({ path: resolve(directory, 'wire-drawn-and-edited.png') })
  const evidence = JSON.stringify({ drawn, recolored, edited, native: await nativeSceneEvidence(page) }, null, 2)
  await writeFile(resolve(directory, 'wire-evidence.json'), evidence); await info.attach('native-wire-evidence', { body: Buffer.from(evidence), contentType: 'application/json' })
})

test('an empty workspace supports a visible ground placement preview, commit and history after adaptive navigation', async ({ page }, info) => {
  test.setTimeout(150_000)
  await open(page, { instances: [] })
  await page.getByRole('button', { name: 'View TOP-FRONT-RIGHT', exact: true }).press('Enter'); await settled(page)
  const original = await authoredAssembly(page).inputValue(), empty = await snapshot(page)
  await mkdir(directory, { recursive: true })
  const captureGrid = async (name: string) => {
    const png = await workspaceCanvas(page).screenshot({ path: resolve(directory, `${name}.png`) })
    const metadata = await sharp(png).metadata(), width = metadata.width!, height = metadata.height!
    const roi = { left: 180, top: Math.floor(height * .78), width: 120, height: 100 }
    const pixels = await sharp(png).extract(roi).removeAlpha().raw().toBuffer()
    const colors = new Map<string, number>()
    for (let index = 0; index < pixels.length; index += 3) { const key = `${pixels[index]},${pixels[index + 1]},${pixels[index + 2]}`; colors.set(key, (colors.get(key) ?? 0) + 1) }
    const background = [...colors].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number)
    let gridPixels = 0
    for (let index = 0; index < pixels.length; index += 3) if (Math.max(...background.map((value, channel) => Math.abs(value - pixels[index + channel]))) > 3) gridPixels++
    await info.attach(name, { body: png, contentType: 'image/png' })
    return { name, pixels, imageSize: [width, height], roi, background, gridPixels, camera: (await snapshot(page)).position }
  }
  const emptyGrid = await captureGrid('empty-workspace-grid-before-placement')
  expect(emptyGrid.gridPixels, 'the empty-workspace background ROI contains visible grid strokes').toBeGreaterThan(10)
  const expand = page.getByRole('button', { name: 'Expand Ribbon', exact: true })
  if (await expand.isVisible()) await expand.click()
  await page.locator('[data-group="instruments"]').click()
  await page.locator('[data-component-type="OSCILLOSCOPE"]').click()
  const canvas = workspaceCanvas(page), rect = await canvas.boundingBox(); if (!rect) throw Error('Missing empty workspace bounds.')
  const point = { x: rect.x + rect.width * .6, y: rect.y + rect.height * .62 }
  await page.mouse.move(point.x, point.y)
  await expect.poll(async () => (await nativeSceneEvidence(page)).preview).toBe(true)
  expect(await authoredAssembly(page).inputValue(), 'the visible preview leaves authored assembly bytes unchanged').toEqual(original)
  const preview = await snapshot(page)
  expect(preview.near).toBeGreaterThan(0); expect(preview.far).toBeGreaterThan(preview.near)
  const previewGrid = await captureGrid('empty-workspace-grid-with-preview')
  expect(previewGrid.camera).toEqual(emptyGrid.camera)
  expect(previewGrid.pixels, 'placement preview cannot alter the distant grid').toEqual(emptyGrid.pixels)
  await page.mouse.click(point.x, point.y)
  await expect.poll(async () => (await readAssembly(page)).assembly.instances.length).toBe(1)
  await canvas.press('Escape')
  const placed = await readAssembly(page), instance = placed.assembly.instances[0]
  expect(instance.extensions).toEqual({ 'cirnet.bench-instrument': 'OSCILLOSCOPE' })
  expect(instance.transform.translation_mm.every(Number.isFinite)).toBe(true)
  expect(placed.jumpers ?? []).toEqual([])
  await page.getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect(authoredAssembly(page)).toHaveValue(original)
  await page.getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect.poll(() => readAssembly(page)).toEqual(placed)
  const placedGrid = await captureGrid('empty-workspace-ground-placement')
  expect(placedGrid.camera).toEqual(emptyGrid.camera)
  expect(placedGrid.pixels, 'committing a model cannot alter the distant grid').toEqual(emptyGrid.pixels)
  await tool(page, 'Move')
  const body = await projectModuleCenter(page, instance.id)
  await page.mouse.move(body.x, body.y); await page.mouse.down(); await page.mouse.move(body.x + 45, body.y - 20, { steps: 10 }); await page.mouse.up()
  await expect.poll(async () => (await readAssembly(page)).assembly.instances[0].transform.translation_mm).not.toEqual(instance.transform.translation_mm)
  const moved = await readAssembly(page)
  expect(moved.jumpers).toEqual(placed.jumpers)
  const movedGrid = await captureGrid('empty-workspace-grid-after-model-move')
  expect(movedGrid.camera).toEqual(emptyGrid.camera)
  expect(movedGrid.pixels, 'native model dragging cannot alter the distant grid').toEqual(emptyGrid.pixels)
  await page.getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect.poll(() => readAssembly(page)).toEqual(placed)
  await page.getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect.poll(() => readAssembly(page)).toEqual(moved)
  const evidence = JSON.stringify({ empty: { ...empty, resources: undefined }, preview: { ...preview, resources: undefined }, placed, moved, grid: [emptyGrid, previewGrid, placedGrid, movedGrid].map(({ pixels, ...record }) => record), native: await nativeSceneEvidence(page) }, null, 2)
  await writeFile(resolve(directory, 'empty-placement-evidence.json'), evidence); await info.attach('native-empty-placement-evidence', { body: Buffer.from(evidence), contentType: 'application/json' })
})
