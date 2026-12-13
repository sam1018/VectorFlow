import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  page = await context.newPage()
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
    // The app swaps the image's blob URL whenever the picture changes. A read that
    // lands on a URL just replaced fails, so try again with whatever is current.
    for (let attempt = 0; attempt < 20; attempt++) {
      const image = document.querySelector<HTMLImageElement>('main img')
      if (!image) return ''
      try {
        return await (await fetch(image.src)).text()
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    return ''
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
  // Wait for a picture that differs from the one already there: the status line
  // still says "Traced" for the previous image until the new trace begins.
  const before = await shownSvg()
  await page.setInputFiles('input[type=file]', file)
  await expect.poll(async () => (await shownSvg()) || before, { timeout: 60_000, interval: 100 }).not.toBe(before)
  await page.getByRole('status').getByText(/Traced in/).waitFor({ timeout: 60_000 })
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

  it('chooses settings from the image by default and says what it chose', async () => {
    expect(await page.getByLabel('Preset').inputValue()).toBe('auto')
    const summary = await page.getByTestId('preset-summary').innerText()
    expect(summary).toContain('Chose Balanced.')
    // This image is a JPEG, so its compression noise is found and noise reduction turned on.
    expect(summary).toContain('noise reduction is on')
    expect(await slider('Noise reduction').inputValue()).toBe('8')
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

  it('undoes and redoes a change of settings without tracing again', async () => {
    const toolbar = page.getByRole('banner')
    // Start from a fresh trace with no shape changes.
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('flat-logo'))
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('balanced'))
    const original = await shownSvg()
    expect(await toolbar.getByRole('button', { name: 'Redo' }).isDisabled()).toBe(true)

    const changed = await expectNewOutput(() => slider('Tolerance').fill('1.5'))
    await toolbar.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(original)
    expect(await slider('Tolerance').inputValue()).toBe('0.4')

    await toolbar.getByRole('button', { name: 'Redo' }).click()
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(changed)
    expect(await slider('Tolerance').inputValue()).toBe('1.5')
    expect(await toolbar.getByRole('button', { name: 'Redo' }).isDisabled()).toBe(true)

    // The keyboard does the same, even with a slider focused.
    await slider('Tolerance').focus()
    await page.keyboard.press('Control+z')
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(original)
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(changed)
    await page.keyboard.press('Control+z')
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(original)
  }, TIMEOUT)

  it('warns before and after a retrace removes shape changes, and undo brings them back', async () => {
    const firstShape = page.getByRole('checkbox', { name: /^Show Shape/ }).first()
    const warning = page.getByRole('note')
    expect(await warning.count()).toBe(0)

    const edited = await expectNewOutput(() => firstShape.uncheck())
    expect(await warning.innerText()).toContain('You have changed 1 shape')
    expect(await warning.innerText()).toContain('removes that change')

    // Undo and redo cover shape changes too.
    await page.keyboard.press('Control+z')
    await expect.poll(() => firstShape.isChecked()).toBe(true)
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(edited)

    // Changing a setting traces again, which drops the change and says so.
    await expectNewOutput(() => slider('Detail').fill('60'))
    const status = page.getByRole('status')
    await status.getByText('Tracing again removed 1 shape change.').waitFor()
    expect(await warning.count()).toBe(0)
    expect(await firstShape.isChecked()).toBe(true)

    await status.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(edited)
    expect(await firstShape.isChecked()).toBe(false)
    expect(await slider('Detail').inputValue()).toBe('16')
    // Leave no shape changes behind.
    await page.keyboard.press('Control+z')
    await expect.poll(() => firstShape.isChecked()).toBe(true)
  }, TIMEOUT)

  it('undoes a setting whose trace was cancelled, back to what is on screen', async () => {
    const before = await shownSvg()
    // Stop the change before its trace can finish.
    await slider('Tolerance').fill('2.2')
    await page.keyboard.press('Control+z')
    expect(await slider('Tolerance').inputValue()).toBe('0.4')
    await page.waitForTimeout(1200)
    expect(await shownSvg()).toBe(before)
    await page.getByRole('status').getByText(/Traced in/).waitFor()
  }, TIMEOUT)

  it('reports how closely the vector matches the original', async () => {
    // Trace afresh, so that the hidden and recoloured shapes of earlier steps are gone.
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('flat-logo'))
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('balanced'))
    const similarity = page.locator('dt', { hasText: /^Similarity$/ }).locator('xpath=following-sibling::dd')
    await expect.poll(() => similarity.innerText(), { timeout: 20_000 }).toMatch(/^0\.\d{3}$/)
    expect(Number(await similarity.innerText())).toBeGreaterThan(0.9)
    expect(await stat('Pixels visibly off')).toBeLessThan(20)
    // Hiding the background makes the vector differ from the original, and the report must say so.
    const before = Number(await similarity.innerText())
    await page.getByLabel('Hide background').check()
    // While it is being measured again the panel says so, never the old figure.
    await expect.poll(async () => Number(await similarity.innerText()) || 1, { timeout: 20_000 }).toBeLessThan(before - 0.1)
    await page.getByLabel('Hide background').uncheck()
    await expect.poll(async () => Number(await similarity.innerText()) || 0, { timeout: 20_000 }).toBeGreaterThan(0.9)
  }, TIMEOUT)

  it('exports readable or minified code, to the clipboard or a file', async () => {
    const code = () => page.getByTestId('export-code').innerText()
    const size = async () => {
      const text = await page.getByTestId('export-size').innerText()
      return Number(text.replace(/[^0-9.]/g, '')) * (text.includes('KB') ? 1024 : 1)
    }
    await page.getByRole('button', { name: 'Export options' }).click()
    await page.getByTestId('export-size').waitFor()
    const readable = await code()
    const readableSize = await size()
    expect(readable.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(readable).toContain('\n')

    await page.getByLabel('Minified').check()
    await expect.poll(size, { timeout: 30_000 }).toBeLessThan(readableSize)
    const minifiedSize = await size()
    expect(await code()).not.toContain('\n')

    await page.getByLabel('Decimal places').selectOption('0')
    await expect.poll(size, { timeout: 30_000 }).toBeLessThan(minifiedSize)

    await page.getByRole('button', { name: 'Copy code' }).click()
    await page.getByRole('button', { name: 'Copied' }).waitFor()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied.startsWith('<svg')).toBe(true)
    expect(copied.startsWith(await code())).toBe(true) // the preview may be cut short; the copy is whole
    expect(copied.endsWith('</svg>')).toBe(true)

    const [fromDialog] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download', exact: true }).click()])
    expect(fromDialog.suggestedFilename()).toBe('cartoon-boy-arms-crossed.svg')
    expect(readFileSync(await fromDialog.path(), 'utf8')).toBe(copied)

    // The one-click download in the toolbar uses the options just chosen.
    await page.getByRole('button', { name: 'Close' }).click()
    const [fromToolbar] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download SVG' }).click()])
    expect(readFileSync(await fromToolbar.path(), 'utf8')).toBe(copied)

    // Leave the defaults as they were.
    await page.getByRole('button', { name: 'Export options' }).click()
    await page.getByLabel('Readable').check()
    await page.getByLabel('Decimal places').selectOption('2')
    await page.getByRole('button', { name: 'Close' }).click()
  }, TIMEOUT)

  it('keeps results side by side and brings one back', async () => {
    const rows = page.getByRole('list', { name: 'Kept results' }).getByRole('listitem')
    const first = await shownSvg()
    await page.getByRole('button', { name: 'Keep this result' }).click()
    expect(await rows.count()).toBe(1)
    // The same result cannot be kept twice.
    expect(await page.getByRole('button', { name: 'This result is kept' }).isDisabled()).toBe(true)

    await expectNewOutput(() => slider('Tolerance').fill('2.5'))
    await page.getByRole('button', { name: 'Keep this result' }).click()
    expect(await rows.count()).toBe(2)
    const anchors = await rows.evaluateAll((items) => items.map((item) => Number(item.getAttribute('data-anchors'))))
    expect(anchors[1]).toBeLessThan(anchors[0])
    // Each kept result ends up with its own similarity figure.
    const measured = () => rows.evaluateAll((items) => items.filter((item) => /^0\.\d{3}$/.test(item.getAttribute('data-similarity') ?? '')).length)
    await expect.poll(measured, { timeout: 20_000 }).toBe(2)

    // Bringing the first one back restores its picture and its settings, without tracing again.
    await rows.nth(0).getByRole('button', { name: /^1\./ }).click()
    await expect.poll(shownSvg, { timeout: 10_000 }).toBe(first)
    expect(await slider('Tolerance').inputValue()).toBe('0.4')
    expect(await rows.nth(0).getByRole('button', { name: /^1\./ }).getAttribute('aria-current')).toBe('true')

    await rows.nth(1).getByRole('button', { name: /^Remove/ }).click()
    expect(await rows.count()).toBe(1)
  }, TIMEOUT)

  it('chooses differently for a different kind of image, and again on request', async () => {
    const gradient = join(scratch, 'radial.png')
    await sharp('tests/corpus/ground-truth/radial.svg').resize(512).png().toFile(gradient)
    await page.getByLabel('Preset').selectOption('auto')
    await open(gradient)
    await expect.poll(() => page.getByTestId('preset-summary').innerText(), { timeout: 20_000 }).toContain('Chose Smooth gradient art.')
    expect(await page.getByTestId('preset-summary').innerText()).toMatch(/\d+% of the artwork is smooth shading/)
    expect(await stat('Gradients')).toBe(1)
    // Clean rendered artwork: no noise reduction.
    expect(await slider('Noise reduction').inputValue()).toBe('0')

    // Moving a control takes over from Auto; asking again restores its choice.
    const chosen = await shownSvg()
    await expectNewOutput(() => page.getByLabel('Detect gradients').uncheck())
    expect(await stat('Gradients')).toBe(0)
    await expectNewOutput(() => page.getByRole('button', { name: 'Choose again from the image' }).click())
    expect(await shownSvg()).toBe(chosen)
  }, TIMEOUT)

  it('draws thin lines as strokes with the Line art preset', async () => {
    const drawing = join(scratch, 'sketch.png')
    await sharp('tests/corpus/line-art/sketch.svg').resize(768).png().toFile(drawing)
    await expectNewOutput(() => page.getByLabel('Preset').selectOption('line-art'))
    await open(drawing)
    expect(await stat('Strokes')).toBe(4)
    expect(await stat('Shapes')).toBe(5)
    expect(await shownSvg()).toContain('stroke-linecap="round"')
    expect(await page.getByRole('button', { name: /^Line \d/ }).count()).toBe(4)

    // X-Ray draws an anchor at both ends of an open line, so its count still matches.
    await page.getByRole('button', { name: 'X-Ray' }).click()
    const drawn = await page.evaluate(() => {
      const anchors = [...document.querySelectorAll('main svg path')].find((p) => p.getAttribute('stroke-linecap') === 'square')
      return (anchors?.getAttribute('d')?.match(/h0/g) ?? []).length
    })
    const stroked = await stat('Anchor points')
    expect(drawn).toBe(stroked)
    await page.getByRole('button', { name: 'X-Ray' }).click()

    // Turning strokes off traces the same lines as filled outlines, which takes more anchors.
    await expectNewOutput(() => page.getByLabel('Draw thin lines as strokes').uncheck())
    expect(await stat('Strokes')).toBe(0)
    expect(await stat('Anchor points')).toBeGreaterThan(stroked * 1.5)
    await expectNewOutput(() => page.getByLabel('Draw thin lines as strokes').check())
    expect(await stat('Strokes')).toBe(4)
  }, TIMEOUT)

  it('recognizes a scanned ink drawing and traces it as two solid colours', async () => {
    const scan = join(scratch, 'rose.png')
    await sharp('data/rose-ink-drawing.png').resize(600).png().toFile(scan)
    await page.getByLabel('Preset').selectOption('auto')
    await page.getByRole('status').getByText(/Traced in/).waitFor({ timeout: 30_000 })
    await open(scan)
    await expect.poll(() => page.getByTestId('preset-summary').innerText(), { timeout: 20_000 }).toContain('Chose Ink drawing.')
    expect(await stat('Flat colours')).toBe(2)
    expect(await stat('Gradients')).toBe(0)
    // The paper's texture is gone and the ink is dark: only two fills appear in the output.
    const fills = new Set((await shownSvg()).match(/fill="#[0-9a-f]{6}"/g))
    expect(fills.size).toBe(2)
  }, TIMEOUT)

  it('lists only the front shapes of a very complex trace, and stays usable', async () => {
    // A busy, photo-like texture: thousands of shapes.
    const size = 640
    const pixels = Buffer.alloc(size * size * 3)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = 128 + 60 * Math.sin(x / 37) * Math.cos(y / 53) + 30 * Math.sin((x + y) / 7) + 12 * Math.sin(x * 1.7) * Math.sin(y * 2.3)
        pixels.set([v, v * 0.8 + 20 * Math.sin(y / 19), 255 - v], (y * size + x) * 3)
      }
    }
    const texture = join(scratch, 'texture.png')
    await sharp(pixels, { raw: { width: size, height: size, channels: 3 } }).png().toFile(texture)
    // Fixed settings, so the count does not depend on what Auto would choose for a texture.
    await page.getByLabel('Preset').selectOption('high-fidelity')
    await page.getByRole('status').getByText(/Traced in/).waitFor({ timeout: 30_000 })
    await open(texture)
    const shapes = await stat('Shapes')
    expect(shapes).toBeGreaterThan(400)
    await page.getByText(new RegExp(`Showing the front 400 of ${shapes.toLocaleString()} shapes`)).waitFor()
    expect(await page.getByRole('checkbox', { name: /^Show / }).count()).toBe(400)
    // Still interactive with X-Ray on over all of it.
    await page.getByRole('button', { name: 'X-Ray' }).click()
    await page.getByRole('button', { name: 'Zoom in' }).click()
    expect(await page.locator('main svg path').count()).toBeGreaterThan(0)
    await page.getByRole('button', { name: 'X-Ray' }).click()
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
