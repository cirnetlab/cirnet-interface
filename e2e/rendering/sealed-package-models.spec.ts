import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import type { SealedPackageGallery } from './sealed-package-harness'

type GalleryWindow = Window & { sealedPackageGallery: SealedPackageGallery }
const canvas = (page: Page) => page.getByLabel('Sealed package rendering gallery')
const iso: [number, number, number] = [1, 1, 1]
const views: Record<string, [number, number, number]> = {
  isometric: iso, top: [0, 1, 0], front: [0, .4, 1], right: [1, .4, 0], 'notch-end': [-1, .6, .3], 'value-side': [-1, .5, 1],
}

async function openGallery(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/e2e/rendering/sealed-package-harness.html')
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true')
}

async function show(page: Page, type: string, last?: number, properties?: Record<string, unknown>) {
  return page.evaluate(({ type, last, properties }) => (window as Window & Partial<GalleryWindow>).sealedPackageGallery!.place(type, last, properties),
    { type, last, properties })
}

async function capture(page: Page, testInfo: TestInfo, name: string, direction = iso, detail = false) {
  const evidence = await page.evaluate(({ direction, detail }) => (window as Window & Partial<GalleryWindow>).sealedPackageGallery!.frame(direction, detail),
    { direction, detail })
  expect(evidence.bodyPixels).toBeGreaterThanOrEqual(180)
  expect(evidence.size.every(axis => Number.isFinite(axis) && axis > 0)).toBe(true)
  expect(evidence.selected).toBe(false)
  const path = testInfo.outputPath(name + '.png')
  await canvas(page).screenshot({ path, scale: 'css', timeout: 90_000 })
  const { entropy } = await sharp(path).stats()
  expect(entropy, 'Rendered closeup retains populated RGBA pixels').toBeGreaterThan(1)
  await testInfo.attach(name, { path, contentType: 'image/png' })
  return evidence
}

test('sealed package gallery retains mounted families and multiview WebGL closeups', async ({ page }, testInfo) => {
  test.setTimeout(300_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openGallery(page)
  const cases = [
    ['resistor-horizontal', 'GENERIC_RESISTOR', 13, ['isometric', 'right']],
    ['resistor-standing', 'GENERIC_RESISTOR', 11, ['isometric', 'front']],
    ['diode-horizontal', 'GENERIC_DIODE', 13, ['isometric', 'right']],
    ['diode-standing', 'GENERIC_DIODE', 11, ['isometric']],
    ['zener-horizontal', 'GENERIC_ZENER_DIODE', 13, ['isometric', 'right']],
    ['zener-standing', 'GENERIC_ZENER_DIODE', 11, ['isometric']],
    ['ceramic-upright', 'GENERIC_CAPACITOR', 11, ['isometric', 'front']],
    ['electrolytic-upright', 'GENERIC_CAPACITOR_ELECTROLYTIC', 11, ['isometric', 'value-side']],
    ['led-upright', 'GENERIC_LED', 11, ['isometric']],
    ['dip14', 'SN74HC08N', undefined, ['isometric', 'top', 'front', 'notch-end']],
    ['to92', 'GENERIC_BJT', undefined, ['isometric', 'front', 'right']],
  ] as const
  const evidence = []
  for (const [name, type, last, orientations] of cases) {
    const properties = type === 'GENERIC_RESISTOR' ? { resistanceOhms: 4700, tolerancePercent: 1 } : undefined
    const descriptor = await show(page, type, last, properties)
    for (const view of orientations) {
      const observed = await capture(page, testInfo, name + '-' + view, views[view])
      if (last) expect(observed.terminals).toHaveLength(2)
      evidence.push({ name, view, descriptor, ...observed })
    }
    if (name === 'dip14') await capture(page, testInfo, 'dip14-notch-detail', views['notch-end'], true)
  }
  expect(errors).toEqual([])
  await testInfo.attach('sealed-native-evidence', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
})

test('capacitor markings and LED optics survive the native package renderer', async ({ page }, testInfo) => {
  test.setTimeout(90_000)
  await openGallery(page)
  await show(page, 'GENERIC_CAPACITOR', 11, { capacitanceFarads: 100e-9, voltageRatingVolts: 50 })
  await capture(page, testInfo, 'ceramic-100nf-50v', views.front)
  await show(page, 'GENERIC_CAPACITOR_ELECTROLYTIC', 11, { capacitanceFarads: 47e-6, voltageRatingVolts: 25 })
  await capture(page, testInfo, 'electrolytic-47uf-25v', views['value-side'])
  await show(page, 'GENERIC_LED', 11, { color: '#ff0000' })
  const optics = await page.evaluate(() => (window as Window & Partial<GalleryWindow>).sealedPackageGallery!.optics())
  expect(optics).toEqual({ color: '781521', opacity: .98, transmission: .28, roughness: .25, frame: [true, true, true, true] })
  await capture(page, testInfo, 'led-optics-isometric')
  await capture(page, testInfo, 'led-optics-front', views.front)
  await capture(page, testInfo, 'led-optics-side', views.right)
})
