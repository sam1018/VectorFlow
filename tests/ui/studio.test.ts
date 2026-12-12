import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import sharp from 'sharp'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Drives the real app in a headless browser. The point is the claim in the
 * architecture doc: every control changes real output, the interface stays
 * responsive while tracing, and what X-Ray shows is the document itself.
 */

const IMAGE = 'data/cartoon-boy-arms-crossed.jpg'
const TIMEOUT = 120_000

let server: ViteDevServer
let browser: Browser
let page: Page
let url: string
let scratch: string
const pageErrors: string[] = []

beforeAll(async () => {
  server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'silent' })
  await server.listen()
  const address = server.httpServer!.address()
  if (!address || typeof address === 'string') throw new Error('Dev server did not report a port')
  url = `http://127.0.0.1:${address.port}/`
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    // This test reads the shown SVG by fetching its blob URL, and now and then
    // catches one just after the app has replaced it. That is the test's doing.
    if (message.type() === 'error' && !message.location().url.startsWith('blob:')) pageErrors.push(message.text())
  })
  scratch = mkdtempSync(join(tmpdir(), 'vectorflow-ui-'))
}, TIMEOUT)

afterAll(async () => {
  await browser?.close()
  await server?.close()
})

/** The SVG currently shown on the canvas: the same string a download would contain. */
const shownSvg = (): Promise<string> =>
  page.evaluate(async () => {
    const image = document.querySelector<HTMLImageElement>('main img')
    if (!image) return ''
    try {
      return await (await fetch(image.src)).text()
    } catch {
      return '' // replaced while being read; the caller polls again
    }
  })

const stat = async (label: string): Promise<number> => {
  const text = await page.locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd').innerText()
  return Number(text.replace(/[^0-9.]/g, ''))
}

/** Performs an action and waits for the shown SVG to become different. Fails if it never does. */
async function expectNewOutput(action: () => Promise<unknown>): Promise<string> {
  const before = await shownSvg()
  await action()
  // An empty read means the image was being replaced; keep polling.
  await expect.poll(async () => (await shownSvg()) || before, { timeout: 30_000, interval: 100 }).not.toBe(before)
  // Let a trace that is still running finish, so the next step starts from rest.
  await page.getByRole('status').getByText(/Traced in/).waitFor({ timeout: 30_000 })
  return shownSvg()
}

const slider = (name: string) => page.getByRole('slider', { name: new RegExp(`^${name}`) })

async function open(file: string): Promise<void> {
  await page.setInputFiles('input[type=file]', file)
  await page.getByRole('status').getByText(/Traced in/).waitFor({ timeout: 60_000 })
  await expect.poll(shownSvg, { timeout: 10_000 }).toContain('<svg')
}

describe('studio', () => {
  it('starts by asking for an image', async () => {
    await page.goto(url)
    await expect.poll(() => page.getByText('Drop an image here to vectorize it').isVisible()).toBe(true)
    expect(await page.getByRole('button', { name: 'Download SVG' }).isDisabled()).toBe(true)
  }, TIMEOUT)

  it('explains why a file that is not an image was not opened', async () => {
    const notImage = join(scratch, 'notes.txt')
    writeFileSync(notImage, 'not an image')
    await page.setInputFiles('input[type=file]', notImage)
    await page.getByText('notes.txt is not an image. Choose a PNG, JPG or WebP file.').waitFor()
    await page.getByRole('button', { name: 'Dismiss' }).click()
  }, TIMEOUT)

  it('traces an opened image and reports what it produced', async () => {
    await open(IMAGE)
    const svg = await shownSvg()
    expect(svg).toContain('<path')
    expect(svg).not.toContain('<image')
    expect(await stat('Anchor points')).toBeGreaterThan(500)
    expect(await stat('Shapes')).toBeGreaterThan(50)
    expect(await page.getByText('1200 × 896 px').isVisible()).toBe(true)
  }, TIMEOUT)

  it('shows in X-Ray exactly the anchors the document has', async () => {
    await page.getByRole('button', { name: 'X-Ray' }).click()
    await page.getByLabel('Handles').check()
    // Each anchor is one zero-length stroke in the anchors path.
    const drawn = await page.evaluate(() => {
      const paths = [...document.querySelectorAll('main svg path')]
      const anchors = paths.find((p) => p.getAttribute('stroke-linecap') === 'square')
      return (anchors?.getAttribute('d')?.match(/h0/g) ?? []).length
    })
    expect(drawn).toBe(await stat('Anchor points'))
    await page.getByRole('button', { name: 'X-Ray' }).click()
    expect(await page.locator('main svg').count()).toBe(0)
  }, TIMEOUT)

  it.each([
    ['Detail', '120'],
    ['Region merging', '8'],
    ['Tolerance', '2'],
    ['Corner threshold', '100'],
    ['Sensitivity', '25'],
    ['Colour stops', '2'],
    ['Noise reduction', '16'],
    ['Seam guard', '0'],
  ])('changes the output when %s is moved', async (name, value) => {
    await expectNewOutput(() => slider(name).fill(value))
  }, TIMEOUT)

  it('changes the output when gradients are turned off, and removes them all', async () => {
    const svg = await expectNewOutput(() => page.getByLabel('Detect gradients').uncheck())
    expect(svg).not.toContain('Gradient')
    expect(await stat('Gradients')).toBe(0)
    await expectNewOutput(() => page.getByLabel('Detect gradients').check())
  }, TIMEOUT)

  it('limits flat colours to the number asked for', async () => {
    await expectNewOutput(() => page.getByLabel('Limit colours').check())
    expect(await stat('Flat colours')).toBeLessThanOrEqual(8)
    await expectNewOutput(() => slider('Colours').fill('3'))
    expect(await stat('Flat colours')).toBeLessThanOrEqual(3)
    await expectNewOutput(() => page.getByLabel('Limit colours').uncheck())
  }, TIMEOUT)

  it('applies a preset and can return to it after changes', async () => {
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('minimal-icon'))
    expect(await stat('Gradients')).toBe(0)
    const preset = await shownSvg()
    await expectNewOutput(() => slider('Tolerance').fill('0.2'))
    await expectNewOutput(() => page.getByRole('button', { name: 'Reset to this preset' }).click())
    expect(await shownSvg()).toBe(preset)
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('balanced'))
  }, TIMEOUT)

  it('hides the background and individual shapes without tracing again', async () => {
    const shapes = await stat('Shapes')
    await expectNewOutput(() => page.getByLabel('Hide background').check())
    expect(await stat('Shapes')).toBe(shapes - 1)
    await expectNewOutput(() => page.getByLabel('Hide background').uncheck())
    await expectNewOutput(() => page.getByRole('checkbox', { name: /^Show Shape/ }).first().uncheck())
    expect(await stat('Shapes')).toBe(shapes - 1)
  }, TIMEOUT)

  it('recolours a selected flat shape', async () => {
    await page.getByRole('button', { name: 'Background' }).click()
    await expectNewOutput(() => page.getByLabel('Fill colour of Background').fill('#123456'))
    expect(await shownSvg()).toContain('#123456')
  }, TIMEOUT)

  it('switches between the three comparison views', async () => {
    for (const name of ['Side by side', 'Onion skin', 'Slider']) {
      await page.getByRole('radio', { name }).click()
      expect(await page.getByRole('radio', { name }).getAttribute('aria-checked')).toBe('true')
      expect(await page.locator('main canvas').count()).toBe(1)
      expect(await page.locator('main img').count()).toBe(1)
    }
  }, TIMEOUT)

  it('zooms and fits', async () => {
    const zoomLabel = () => page.getByTitle('Show at 100%').innerText()
    await page.getByTitle('Show at 100%').click()
    expect(await zoomLabel()).toBe('100%')
    await page.getByRole('button', { name: 'Zoom in' }).click()
    expect(await zoomLabel()).toBe('125%')
    await page.getByRole('button', { name: 'Fit' }).click()
    expect(await zoomLabel()).not.toBe('125%')
  }, TIMEOUT)

  it('stays responsive while tracing, and can cancel', async () => {
    // A larger image, so a trace lasts long enough to observe.
    const large = join(scratch, 'large.png')
    await sharp(IMAGE).resize(2000).png().toFile(large)
    await open(large)

    // Longest gap between animation frames while a trace runs: the main thread must not be blocked.
    await page.evaluate(() => {
      const w = window as unknown as { longestGap: number }
      w.longestGap = 0
      let last = performance.now()
      const tick = (now: number) => {
        w.longestGap = Math.max(w.longestGap, now - last)
        last = now
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await expectNewOutput(() => slider('Tolerance').fill('1'))
    const gap = await page.evaluate(() => (window as unknown as { longestGap: number }).longestGap)
    expect(gap).toBeLessThan(250)

    // Cancel as soon as a trace is under way: the previous result must survive.
    const before = await shownSvg()
    await slider('Tolerance').fill('0.3')
    await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 10_000 })
    await page.getByText('Cancelled. The previous result is still shown.').waitFor({ timeout: 10_000 })
    expect(await shownSvg()).toBe(before)
    await expectNewOutput(() => page.getByRole('button', { name: 'Trace again' }).click())
  }, TIMEOUT)

  it('ran without errors in the browser', () => {
    expect(pageErrors).toEqual([])
  })
})
