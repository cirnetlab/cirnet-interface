import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { MM_TO_WORLD } from '../../src/data/partCatalog'

const library = {
  version: 'r1',
  library: { resource: 'cirnet-standard', sha256: '08a5b3d77ad59fb80e7a26b2f185ea593529b43a3e83be52823a23edfbf99b0f' },
}

export function benchPlacement(id: string, kind: 'OSCILLOSCOPE' | 'GENERATOR' | 'board', [x, y, z]: readonly number[]) {
  return {
    id, name: id, transform: { translation_mm: [x / MM_TO_WORLD, y / MM_TO_WORLD, z / MM_TO_WORLD], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] },
    ...(kind === 'board' ? {} : { extensions: { 'cirnet.bench-instrument': kind } }),
  }
}

export const nativeBoard = (instance: string) => ({ instance, board: { board: 'breadboard-830-v1', revision: 'r1', library } })

export const authoredAssembly = (page: Page) => page.getByLabel('Native document contents', { exact: true })

type FixtureInstance = {
  id: string
  name: string
  parent?: string
  transform: { translation_mm: number[]; rotation_xyzw: number[]; scale: number[] }
  extensions?: Record<string, unknown>
}

export async function openAssemblyFixture(page: Page, payload: {
  instances: FixtureInstance[]; boards?: ReturnType<typeof nativeBoard>[]; jumpers?: object[]
}) {
  const panel = page.getByRole('region', { name: 'Native project', exact: true })
  await page.getByRole('button', { name: 'Native project', exact: true }).click()
  const documents = panel.getByRole('combobox', { name: 'Native document', exact: true })
  if (!await documents.isVisible()) {
    const token = panel.getByLabel('Project helper token')
    await token.fill(process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN!)
    const opened = page.waitForResponse(response => response.url().endsWith(':18173/project') &&
      response.request().method() === 'POST' && response.request().postDataJSON().action === 'open')
    await panel.getByRole('button', { name: 'Open native project' }).click()
    if (!(await opened).ok()) {
      await panel.getByLabel('Native project ID').fill('browser-' + randomUUID())
      await panel.getByLabel('Native project name').fill('Native browser fixture')
      await panel.getByRole('button', { name: 'Create native project' }).click()
    }
  }
  await expect(documents).toBeVisible()
  if (await documents.locator('option[value="assembly"]').count() === 0) {
    await panel.getByRole('button', { name: 'Initialize standard workspace' }).click()
  }
  await documents.selectOption('assembly')
  const editor = authoredAssembly(page)
  await expect(editor).toHaveValue(/"id"\s*:\s*"assembly"/)
  const opened = await editor.inputValue()
  const bytes = JSON.parse(opened)
  bytes.payload = { assembly: { name: 'Browser fixture', instances: payload.instances }, boards: payload.boards ?? [], jumpers: payload.jumpers ?? [] }
  const authored = JSON.stringify(bytes)
  if (authored === opened) return
  await editor.fill(authored)
  await panel.getByRole('button', { name: 'Save native document' }).click()
  await expect(panel.getByText('Native document saved.', { exact: true })).toBeVisible()
}
