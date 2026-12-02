import { expect, test } from '@playwright/test'
import type { Mesh, Object3D } from 'three'
import { observeNativeScene, sceneReady, workspaceCanvas } from '../helpers/native-scene'

interface Placement {
  id: string
  parent?: string
  component?: { component: string; revision: string }
  transform: { translation_mm: [number, number, number]; rotation_xyzw: [number, number, number, number] }
}
interface Mount {
  instance: string
  board: string
  contacts: { terminal: string; contact: string }[]
  leads: { terminal: string; control_points_mm: [number, number, number][] }[]
}
interface Assembly {
  assembly: { instances: Placement[] }
  mounts: Mount[]
  jumpers?: unknown[]
}

test('native schematic and assembly author independent passive values and rebuild exact flexible leads', async ({ page }, testInfo) => {
  const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
  test.skip(!token || !process.env.CIRNET_E2E_STANDARD_CATALOG, 'Requires a native helper with the selected standard catalog')
  test.setTimeout(240_000)
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await observeNativeScene(page)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  const workbench = page.getByRole('region', { name: 'Native project', exact: true })
  await workbench.getByLabel('Project helper token').fill(token!)
  await workbench.getByLabel('Native project ID').fill('flexible-placement')
  await workbench.getByLabel('Native project name').fill('Flexible component placement')
  await workbench.getByRole('button', { name: 'Create native project' }).click()
  await workbench.getByRole('button', { name: 'Initialize standard workspace' }).click()

  const selectDocument = workbench.getByLabel('Native document', { exact: true })
  await selectDocument.selectOption('schematic')
  await workbench.getByRole('button', { name: 'Read linked component variants' }).click()
  const variants = workbench.getByRole('combobox', { name: 'Native component variant', exact: true })
  const contents = workbench.getByLabel('Native document contents')
  const reference = workbench.getByLabel('Component reference')
  const persisted = new Map<string, string>()
  for (const [label, ref, parameter, unit, value, x] of [
    [/resistor.*r7.*standard/i, 'R1', 'resistance', 'ohm', '4700', '0'],
    [/^Ceramic Capacitor · r3 · standard/, 'C1', 'capacitance', 'farad', '2.2e-8', '15000000'],
    [/^Electrolytic Capacitor · r4 · standard/, 'C2', 'capacitance', 'farad', '4.7e-5', '30000000'],
  ] as const) {
    const option = variants.locator('option').filter({ hasText: label })
    await expect(option).toHaveCount(1)
    await variants.selectOption((await option.getAttribute('value'))!)
    await reference.fill(ref)
    await workbench.getByLabel('Symbol X (nm)').fill(x)
    await workbench.getByRole('button', { name: 'Place on sheet' }).click()
    const symbol = workbench.getByRole('button', { name: ref + ' (unit-0)', exact: true })
    await symbol.click()
    const input = workbench.getByRole('textbox', { name: parameter + ' (' + unit + ')', exact: true })
    const baseline = await contents.inputValue()
    await input.fill('')
    await input.press('Tab')
    await expect(contents).toHaveValue(baseline)
    const write = page.waitForResponse(response => new URL(response.url()).port === '18173' &&
      response.request().method() === 'POST' && response.request().postDataJSON().edit?.kind === 'set_component_parameter')
    await input.fill(value)
    await input.press('Tab')
    expect((await write).status()).toBe(200)
    await expect(workbench.getByText('Native graphical edit saved.', { exact: true })).toBeVisible()
    const instance = JSON.parse(await contents.inputValue()).payload.schematic.instances
      .find((item: { reference: string }) => item.reference === ref)
    expect(instance.parameters).toContainEqual({ id: parameter, unit, value: Number(value) })
    persisted.set(ref, instance.id)
  }

  await selectDocument.selectOption('assembly')
  const assembly = workbench.getByRole('region', { name: 'Native 3D assembly' })
  await assembly.getByText('Assembly placement and mounting', { exact: true }).click()
  await assembly.getByRole('combobox', { name: 'Placement schematic', exact: true }).selectOption('schematic')
  const read = assembly.getByRole('button', { name: 'Read placements' })
  await read.click()
  await assembly.getByRole('combobox', { name: 'Breadboard', exact: true }).selectOption({ label: 'breadboard-830-v1' })
  await assembly.getByRole('button', { name: 'Add board', exact: true }).click()
  await expect(workbench.getByText('Native assembly placement saved.', { exact: true })).toBeVisible()
  await read.click()
  await assembly.getByRole('combobox', { name: 'Schematic instance', exact: true }).selectOption(persisted.get('R1')!)
  await assembly.getByRole('button', { name: 'Add component', exact: true }).click()
  await expect(workbench.getByText('Native assembly placement saved.', { exact: true })).toBeVisible()
  const selected = assembly.getByLabel('Assembly placement', { exact: true })
  await selected.selectOption({ index: 2 })
  const id = await selected.inputValue()
  const readAssembly = async (): Promise<Assembly> => JSON.parse(await contents.inputValue()).payload
  await read.click()
  await assembly.getByRole('combobox', { name: 'Mounting board', exact: true }).selectOption({ index: 1 })
  const first = assembly.getByRole('combobox', { name: 'First terminal contact', exact: true })
  const second = assembly.getByRole('combobox', { name: 'Second terminal contact', exact: true })
  await first.selectOption('terminal_cC_c10')
  await second.selectOption('terminal_cC_c14')
  await assembly.getByRole('button', { name: 'Mount flexible leads', exact: true }).click()
  await expect(assembly.locator('dd')).toHaveText(['terminal_cC_c10', 'terminal_cC_c14'])
  await second.selectOption('terminal_cC_c15')
  await assembly.getByRole('button', { name: 'Reanchor flexible leads', exact: true }).click()
  await expect(assembly.locator('dd')).toHaveText(['terminal_cC_c10', 'terminal_cC_c15'])

  const before = await contents.inputValue(), original = await readAssembly()
  const previous = original.mounts.find(item => item.instance === id)!
  expect(previous.contacts.map(binding => binding.terminal)).toEqual(['A', 'B'])
  expect(previous.leads).toHaveLength(2)
  const preview = assembly.getByRole('button', { name: 'Preview rebuilt leads', exact: true })
  const apply = assembly.getByRole('button', { name: 'Apply rebuilt leads', exact: true })
  await preview.click()
  await expect(apply).toBeVisible()
  await expect(contents).toHaveValue(before)
  await assembly.getByRole('button', { name: 'Cancel lead rebuild', exact: true }).click()
  await expect(apply).toHaveCount(0)
  await expect(contents).toHaveValue(before)
  await preview.click()
  const commit = page.waitForResponse(response => new URL(response.url()).port === '18173' &&
    response.request().method() === 'POST' && response.request().postDataJSON().placement?.kind === 'flexible_mount')
  await apply.click()
  expect((await commit).status()).toBe(200)
  await expect(workbench.getByText('Board mount saved.', { exact: true })).toBeVisible()
  const after = await contents.inputValue(), rebuilt = await readAssembly()
  expect(rebuilt.mounts.find(item => item.instance === id)?.contacts).toEqual(previous.contacts)
  expect(rebuilt.assembly.instances.find(item => item.id === id)?.component)
    .toEqual(original.assembly.instances.find(item => item.id === id)?.component)
  expect(rebuilt.jumpers).toEqual(original.jumpers)
  await workbench.getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect(contents).toHaveValue(before)
  await workbench.getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect(contents).toHaveValue(after)

  await sceneReady(page)
  const probe = await workspaceCanvas(page).evaluate((element, id) => {
    const scene = (element as HTMLCanvasElement & { nativeSceneProbe?: { scene: Object3D } }).nativeSceneProbe?.scene
    const model = scene?.getObjectByName('native-assembly')?.children.find(child => child.userData.assemblyId === id)
    const leads = Object.keys(model?.userData.resolvedPinAnchors ?? {})
    return { leads, body: Boolean((model?.getObjectByName('package-body') as Mesh | undefined)?.geometry) }
  }, id)
  expect(probe).toEqual({ leads: ['A', 'B'], body: true })
  const screenshot = testInfo.outputPath('native-mounted-lead-rebuild.png')
  await workspaceCanvas(page).screenshot({ path: screenshot })
  await testInfo.attach('native-mounted-lead-rebuild', { path: screenshot, contentType: 'image/png' })

  await read.click()
  await assembly.getByLabel('X (mm)', { exact: true }).fill('100')
  await assembly.getByRole('combobox', { name: 'Schematic instance', exact: true }).selectOption(persisted.get('C1')!)
  await assembly.getByRole('button', { name: 'Add component', exact: true }).click()
  await expect(workbench.getByText('Native assembly placement saved.', { exact: true })).toBeVisible()
  await selected.selectOption({ index: 3 })
  const capacitorId = await selected.inputValue()
  await read.click()
  await first.selectOption('terminal_cA_c29')
  await second.selectOption('terminal_cA_c30')
  await assembly.getByRole('button', { name: 'Mount flexible leads', exact: true }).click()
  await expect(assembly.locator('dd')).toHaveText(['terminal_cA_c29', 'terminal_cA_c30'])
  const beforeReplacement = await contents.inputValue()
  const readSchematic = async () => {
    const response = await page.request.post('http://127.0.0.1:18173/project', {
      headers: { Origin: new URL(page.url()).origin, Authorization: 'Bearer ' + token },
      data: { action: 'read', id: 'schematic' },
    })
    expect(response.ok()).toBe(true)
    return (await response.json()).contents as string
  }
  const beforeDrawing = await readSchematic()
  await assembly.getByRole('button', { name: 'Replace with Electrolytic Capacitor', exact: true }).click()
  await expect(workbench.getByText('Native capacitor replaced.', { exact: true })).toBeVisible()
  const afterReplacement = await contents.inputValue(), afterDrawing = await readSchematic()
  const replaced = await readAssembly()
  const cap = replaced.assembly.instances.find(item => item.id === capacitorId)
  expect(cap?.component?.component).toBe('GENERIC-CAPACITOR-ELECTROLYTIC')
  expect(replaced.mounts.find(item => item.instance === capacitorId)?.contacts).toEqual([
    { terminal: 'PLUS', contact: 'terminal_cA_c29' }, { terminal: 'MINUS', contact: 'terminal_cA_c30' },
  ])
  const drawing = JSON.parse(afterDrawing).payload.schematic
  const originalDrawing = JSON.parse(beforeDrawing).payload.schematic
  const priorInstance = originalDrawing.instances.find((item: { id: string }) => item.id === persisted.get('C1'))
  const currentInstance = drawing.instances.find((item: { id: string }) => item.id === persisted.get('C1'))
  expect(currentInstance.parameters).toEqual(priorInstance.parameters)
  expect(drawing.points.map((point: { id: string }) => point.id)).toEqual(originalDrawing.points.map((point: { id: string }) => point.id))
  await workbench.getByRole('button', { name: 'Undo native edit', exact: true }).click()
  await expect(contents).toHaveValue(beforeReplacement)
  expect(await readSchematic()).toBe(beforeDrawing)
  await workbench.getByRole('button', { name: 'Redo native edit', exact: true }).click()
  await expect(contents).toHaveValue(afterReplacement)
  expect(await readSchematic()).toBe(afterDrawing)
  expect(errors).toEqual([])
})
