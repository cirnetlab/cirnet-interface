import { expect, test } from '@playwright/test'
import { getArtifactDirectory } from '../../scripts/utilities/artifact-paths.mjs'
import { resolve } from 'node:path'
import type { Camera, Object3D, WebGLRenderer } from 'three'
import { nativeShellEvidence, observeNativeScene, sceneReady, workspaceCanvas } from '../helpers/native-scene'

test('native workspace opens, keeps the displayed view on a blocked switch and preserves editor state', async ({ page }) => {
  const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
  if (!token) throw new Error('Select a disposable native project helper with the standard catalog.')
  test.setTimeout(120_000)
  await observeNativeScene(page)
  await page.goto('/')
  const workspace = page.getByRole('region', { name: 'Native project', exact: true })
  const manager = workspace.getByRole('group', { name: 'Local Project Manager' })
  const assemblyTab = page.getByRole('tab', { name: '3D Simulation', exact: true })
  const schematicTab = page.getByRole('tab', { name: 'Schematic', exact: true })
  const drawing = page.getByLabel('Schematic drawing', { exact: true })
  const canvas = workspaceCanvas(page)
  const contents = workspace.getByLabel('Native document contents', { exact: true })
  const views = page.getByRole('tablist', { name: 'Workspace views' })
  const tools = page.getByRole('group', { name: 'Native editing tools' })
  const navigation = page.getByRole('toolbar', { name: 'Workspace view controls' })
  const editActivity = page.getByRole('button', { name: 'Circuit editing', exact: true })
  await expect(workspace.getByText('No native project open', { exact: true })).toBeVisible()
  await expect(views.getByRole('tab', { selected: true })).toHaveCount(0)
  await expect(editActivity).toHaveAttribute('aria-pressed', 'false')
  await expect(navigation).toHaveCount(0)
  await expect(canvas).toHaveCount(0)
  await expect(manager).toBeHidden()
  await expect(workspace.getByRole('button', { name: 'Open Project Manager', exact: true })).toBeEnabled()

  await page.keyboard.press('Control+n')
  await expect(manager.getByLabel('Native project name')).toBeFocused()
  await manager.getByLabel('Project helper token').fill(token)
  await manager.getByLabel('Native project ID').fill('workbench-recovery')
  await manager.getByLabel('Native project name').fill('Workbench recovery')
  const create = manager.getByRole('button', { name: 'Create native project' })
  await page.route('http://127.0.0.1:18173/project', route => route.abort(), { times: 1 })
  await create.click()
  await expect(workspace.getByRole('alert')).toContainText('Cannot reach the local native project helper.')
  await create.click()
  await manager.getByRole('button', { name: 'Initialize standard workspace' }).click()
  await expect(drawing).toBeVisible()
  await expect(schematicTab).toHaveAttribute('aria-selected', 'true')

  await workspace.getByLabel('Annotation text').fill('Recovered native workspace')
  await workspace.getByRole('button', { name: 'Save annotation', exact: true }).click()
  await expect(drawing.getByText('Recovered native workspace')).toBeVisible()
  await assemblyTab.click()
  await expect(canvas).toBeVisible()
  await sceneReady(page)
  await expect(editActivity).toHaveAttribute('aria-pressed', 'true')
  await expect(navigation).toBeVisible()
  await expect(assemblyTab).toHaveAttribute('aria-selected', 'true')
  const size = async () => (await canvas.boundingBox())!.height
  const large = await size()
  expect(large).toBeGreaterThan(220)
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect.poll(size).toBeLessThan(large)

  await canvas.evaluate(node => node.setAttribute('data-workbench-recovery', 'original'))
  const before = await nativeShellEvidence(page)
  await schematicTab.click()
  await expect(drawing.getByText('Recovered native workspace')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()
  await assemblyTab.click()
  await expect(canvas).toHaveAttribute('data-workbench-recovery', 'original')
  const after = await nativeShellEvidence(page)
  expect(after.position).toEqual(before.position)
  expect(after.quaternion).toEqual(before.quaternion)

  const original = await contents.inputValue()
  const documents = manager.getByRole('combobox', { name: 'Native document' })
  await page.route('http://127.0.0.1:18173/project', route => {
    const request = route.request()
    if (request.method() === 'POST' && request.postDataJSON().action === 'read') return route.abort()
    return route.fallback()
  })
  await documents.selectOption('schematic')
  await expect(workspace.getByRole('alert')).toContainText('Cannot reach the local native project helper.')
  await expect(documents).toHaveValue('assembly')
  await expect(assemblyTab).toHaveAttribute('aria-selected', 'true')
  await expect(navigation).toBeVisible()
  await page.unroute('http://127.0.0.1:18173/project')

  await documents.selectOption('cirnet-standard')
  await expect(canvas).toBeHidden()
  await expect(views.getByRole('tab', { selected: true })).toHaveCount(0)
  await expect(editActivity).toHaveAttribute('aria-pressed', 'false')
  await expect(tools.getByRole('button')).toHaveCount(0)
  await expect(navigation).toHaveCount(0)
  await editActivity.click()
  await expect(canvas).toHaveAttribute('data-workbench-recovery', 'original')
  await contents.fill(original + '\n')
  await schematicTab.click()
  await expect(assemblyTab).toHaveAttribute('aria-selected', 'true')
  await expect(canvas).toBeVisible()
  await expect(contents).toHaveValue(original + '\n')
  await manager.getByRole('button', { name: 'Discard local edit' }).click()
  await expect(contents).toHaveValue(original)
  await workspace.locator('.native-project-manager > summary').click()
  await expect(manager).toBeHidden()
  const screenshot = resolve(getArtifactDirectory('native-workbench-evidence'), 'workbench-1280.png')
  await page.screenshot({ path: screenshot })

  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  await manager.getByRole('button', { name: 'Close native project' }).click()
  await expect(workspace.getByText('No native project open', { exact: true })).toBeVisible()
  await page.keyboard.press('Control+o')
  await expect(manager.getByLabel('Project helper token')).toBeFocused()
  await manager.getByLabel('Project helper token').fill(token)
  await manager.getByRole('button', { name: 'Open native project' }).click()
  await expect(canvas).toBeVisible()
  await schematicTab.click()
  await expect(drawing.getByText('Recovered native workspace')).toBeVisible()

  await page.locator('#native-workspace-heading').focus()
  await page.keyboard.press('Control+n')
  const pending = manager.getByLabel('Project helper token')
  await expect(pending).toHaveValue('')
  await pending.fill('f'.repeat(64))
  await manager.getByLabel('Native project ID').fill('other-project')
  await manager.getByLabel('Native project name').fill('Other project')
  await create.click()
  await expect(workspace.getByRole('alert')).toBeVisible()
  await expect(drawing.getByText('Recovered native workspace')).toBeVisible()
  await manager.getByRole('button', { name: 'Cancel new project' }).click()
  await page.locator('#native-workspace-heading').focus()
  await page.keyboard.press('Control+o')
  await expect(pending).toHaveValue('')
  await pending.fill('f'.repeat(64))
  await manager.getByRole('button', { name: 'Open native project' }).click()
  await expect(workspace.getByRole('alert')).toBeVisible()
  await manager.getByRole('button', { name: 'Cancel open project' }).click()
  await workspace.getByLabel('Annotation text').fill('Original session still writes')
  await workspace.getByRole('button', { name: 'Save annotation', exact: true }).click()
  await expect(drawing.getByText('Original session still writes')).toBeVisible()
})

for (const [stage, message] of [
  ['context', 'Could not create a WebGL context.'],
  ['scene', 'Could not initialize the 3D scene.'],
  ['draw', 'Could not draw the 3D viewport.'],
] as const) {
  test(`reports a ${stage} failure and keeps project controls available`, async ({ page }) => {
    const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
    if (!token) throw new Error('Select the local native project helper.')
    await page.addInitScript(mode => {
      if (mode === 'context') {
        const getContext = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, options?: unknown) {
          if (id === 'webgl2' && this.getAttribute('aria-label') === 'Assembly placement origins') return null
          return Reflect.apply(getContext, this, [id, options])
        } as typeof getContext
        return
      }
      const events = new EventTarget()
      Object.defineProperty(window, '__THREE_DEVTOOLS__', { value: events })
      events.addEventListener('observe', event => {
        const renderer = (event as CustomEvent<WebGLRenderer>).detail
        if (!renderer || !('isWebGLRenderer' in renderer) ||
          renderer.domElement.getAttribute('aria-label') !== 'Assembly placement origins') return
        const render = renderer.render.bind(renderer)
        renderer.render = (scene: Object3D, camera: Camera) => {
          const workbenchFrame = Boolean(scene.getObjectByName('flexible-edit-handles'))
          if (workbenchFrame === (mode === 'draw')) throw new Error('Injected graphics failure')
          render(scene, camera)
        }
      })
    }, stage)
    await page.goto('/')
    await page.getByRole('button', { name: 'Native project', exact: true }).click()
    const manager = page.getByRole('group', { name: 'Local Project Manager' })
    await manager.getByLabel('Project helper token').fill(token)
    const opened = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
      response.request().method() === 'POST' && response.request().postDataJSON().action === 'open')
    await manager.getByRole('button', { name: 'Open native project' }).click()
    if (!(await opened).ok()) {
      await manager.getByLabel('Native project ID').fill('workbench-diagnostics')
      await manager.getByLabel('Native project name').fill('Workbench diagnostics')
      await manager.getByRole('button', { name: 'Create native project' }).click()
    }
    const documents = manager.getByRole('combobox', { name: 'Native document', exact: true })
    await expect(documents).toBeVisible()
    if (!await documents.locator('option[value="assembly"]').count()) {
      await manager.getByRole('button', { name: 'Initialize standard workspace' }).click()
      await expect(documents.locator('option[value="assembly"]')).toHaveCount(1)
    }
    await page.getByRole('tab', { name: '3D Simulation', exact: true }).click()
    const assembly = page.getByRole('region', { name: 'Native 3D assembly' })
    await expect(assembly.getByRole('alert')).toContainText(message)
    await expect(page.getByRole('toolbar', { name: 'Workspace view controls' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Fit assembly', exact: true }).first()).toBeDisabled()
    await expect(assembly.getByLabel('Assembly placement', { exact: true })).toBeEnabled()
    await expect(manager.getByRole('button', { name: 'Close native project' })).toBeEnabled()
  })
}
