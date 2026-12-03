import { expect, test } from '@playwright/test'
import { nativeSceneEvidence, observeNativeScene, sceneReady } from '../helpers/native-scene'

test('oversized native recovery preserves the recorded draft and leaves the viewport responsive', async ({ page }) => {
  test.setTimeout(120_000)
  const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
  test.skip(!token || !process.env.CIRNET_E2E_STANDARD_CATALOG, 'Requires the native project helper and selected catalog')
  await observeNativeScene(page)
  await page.goto('/')
  const project = page.getByRole('region', { name: 'Native project', exact: true })
  const documents = project.getByRole('combobox', { name: 'Native document', exact: true })
  const open = async () => {
    await page.getByRole('button', { name: 'Native project', exact: true }).click()
    await project.getByLabel('Project helper token').fill(token!)
    const pending = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
      response.request().method() === 'POST' && response.request().postDataJSON().action === 'open')
    await project.getByRole('button', { name: 'Open native project' }).click()
    if (!(await pending).ok()) {
      await project.getByLabel('Native project ID').fill('native-recovery-limit')
      await project.getByLabel('Native project name').fill('Native recovery limit')
      await project.getByRole('button', { name: 'Create native project' }).click()
    }
    await expect(documents).toBeVisible()
    if (await documents.locator('option[value="assembly"]').count() === 0) {
      await project.getByRole('button', { name: 'Initialize standard workspace' }).click()
    }
  }
  await open()
  await documents.selectOption('assembly')
  const assembly = project.getByRole('region', { name: 'Native 3D assembly' })
  const drawing = project.getByLabel('Native document contents')
  await expect(drawing).toHaveValue(/"id"\s*:\s*"assembly"/)
  const before = await drawing.inputValue()
  const draft = before + '\n'
  await drawing.fill(draft)
  await expect(project.getByText('Recovery copy saved in this browser.')).toBeVisible()
  await drawing.fill(before + ' '.repeat(2_100_001))
  await expect(project.getByText('The recovery draft exceeds its size limit.')).toBeVisible()
  await page.reload()
  await open()
  await documents.selectOption('assembly')
  await expect(drawing).toHaveValue(before)
  await project.getByRole('button', { name: 'Restore native draft', exact: true }).click()
  await expect(drawing).toHaveValue(draft)
  await project.getByRole('button', { name: 'Discard local edit' }).click()
  await sceneReady(page)
  const frames = (await nativeSceneEvidence(page)).frames
  await page.getByRole('button', { name: 'View TOP', exact: true }).press('Enter')
  await expect.poll(async () => (await nativeSceneEvidence(page)).frames).toBeGreaterThan(frames)
  await expect(drawing).toHaveValue(before)
})
