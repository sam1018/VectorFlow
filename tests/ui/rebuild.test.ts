import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Page, type Route } from 'playwright'
import sharp from 'sharp'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Drives the AI rebuild in the real app, in a headless browser, with Anthropic's API
 * replaced by a stand-in. The picture is simple enough that the stand-in can work out
 * a sensible answer from the shape table it is sent: a red disc with a dark ring, and
 * a blue square in front of it.
 */

const TIMEOUT = 180_000

let server: ViteDevServer
let browser: Browser
let page: Page
let scratch: string
const pageErrors: string[] = []
const requests: { step: string; model: string; images: number; authorized: boolean; optedIn: boolean }[] = []
let reject = false
/** Whether the page's own server reports Claude Code as installed. */
let claudeCode = false
const localRequests: { step: string; model: string; images: number; marked: boolean }[] = []

const stepOf = (text: string) => (text.includes('The person using the tool') ? 'feedback' : text.includes('solid objects in space') ? 'scene' : text.includes('DETAIL lines') ? 'lines' : text.includes('basic form') ? 'forms' : 'review')

/** What the stand-in answers to each question. */
function replyTo(step: string, text: string): string {
  let reply = '{"lines":[]}'
  if (step === 'scene') {
    // Table lines read "number #rrggbb area x,y". Tell the shapes apart by colour.
    const shapes = [...text.matchAll(/^(\d+) #([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2}) \d+ \d+,\d+$/gm)].map((m) => ({ n: Number(m[1]), r: parseInt(m[2], 16), g: parseInt(m[3], 16), b: parseInt(m[4], 16) }))
    const pick = (test: (s: { r: number; g: number; b: number }) => boolean) => shapes.filter(test).map((s) => s.n)
    reply = JSON.stringify({
      elements: [
        { name: 'square_fill', role: 'fill', of: null, group: 'front', shapes: pick((s) => s.b > 150 && s.r < 120) },
        { name: 'disc_fill', role: 'fill', of: null, group: 'back', shapes: pick((s) => s.r > 150 && s.b < 120) },
        { name: 'disc_outline', role: 'outline', of: 'disc_fill', group: 'back', shapes: pick((s) => s.r < 120 && s.g < 80 && s.b < 120) },
      ],
      hides: [['square_fill', 'disc_fill']],
    })
  } else if (step === 'forms') {
    reply = '{"shapes":[{"name":"disc_fill","form":"ellipse"},{"name":"square_fill","form":"cornered"}]}'
  } else if (step === 'feedback') {
    reply = '{"fixes":[{"element":"disc_outline","fix":"delete","other":null,"note":"Removes the ring."}]}'
  } else if (step === 'review') {
    reply = '{"fixes":[{"element":"square_fill","fix":"cannot_fix","other":null,"note":"Its corners are slightly rounded."}]}'
  }
  return reply
}

/** The stand-in for Anthropic's API: answers each of the rebuild's questions as a streamed message. */
async function anthropic(route: Route) {
  const request = route.request()
  const headers = await request.allHeaders()
  const body = JSON.parse(request.postData() ?? '{}')
  const text: string = body.messages[0].content.find((block: { type: string }) => block.type === 'text').text
  const step = stepOf(text)
  requests.push({
    step,
    model: body.model,
    images: body.messages[0].content.filter((block: { type: string }) => block.type === 'image').length,
    authorized: (headers['authorization'] ?? headers['x-api-key'] ?? '').includes('sk-ant-test'),
    optedIn: headers['anthropic-dangerous-direct-browser-access'] === 'true',
  })
  const cors = { 'access-control-allow-origin': '*' }
  if (reject) {
    await route.fulfill({ status: 401, contentType: 'application/json', headers: cors, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) })
    return
  }
  const reply = replyTo(step, text)
  const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const stream =
    event('message_start', { message: { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 1 } } }) +
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: reply } }) +
    event('content_block_stop', { index: 0 }) +
    event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 500 } }) +
    event('message_stop', {})
  await route.fulfill({ status: 200, contentType: 'text/event-stream', headers: cors, body: stream })
}

beforeAll(async () => {
  server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'silent' })
  await server.listen()
  const address = server.httpServer!.address()
  if (!address || typeof address === 'string') throw new Error('Dev server did not report a port')
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.route('https://api.anthropic.com/**', anthropic)
  // The page's own server would find the real Claude Code on this machine; the test decides instead.
  await context.route('**/api/claude/status', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available: claudeCode, version: claudeCode ? '9.9.9 (Claude Code)' : null }) }))
  await context.route('**/api/claude/ask', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    const step = stepOf(body.text)
    localRequests.push({ step, model: body.model, images: body.pictures.length, marked: (await route.request().allHeaders())['x-vectorflow'] === '1' })
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: replyTo(step, body.text), inputTokens: 4000, outputTokens: 500 }) })
  })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(error.message))

  // The test picture: 240 by 200, a red disc with a dark ring, a blue square over its right side.
  scratch = mkdtempSync(join(tmpdir(), 'vectorflow-rebuild-'))
  const W = 240
  const H = 200
  const pixels = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r = Math.hypot(x + 0.5 - 110, y + 0.5 - 100)
      const c = x >= 140 && x < 210 && y >= 60 && y < 140 ? [40, 80, 200] : r <= 52 ? [220, 40, 40] : r <= 60 ? [60, 20, 20] : [255, 255, 255]
      pixels.set(c, (y * W + x) * 3)
    }
  }
  await sharp(pixels, { raw: { width: W, height: H, channels: 3 } }).png().toFile(join(scratch, 'disc.png'))

  const url = `http://127.0.0.1:${address.port}/`
  await page.goto(url)
  // The dev server may reload the page once, the first time it meets the worker's dependencies.
  await page.waitForLoadState('networkidle')
  await page.setInputFiles('input[type=file]', join(scratch, 'disc.png'))
  await page.getByText(/Traced in/).waitFor({ timeout: TIMEOUT })
}, TIMEOUT)

afterAll(async () => {
  await browser?.close()
  await server?.close()
})

describe('AI rebuild in the app', () => {
  it('offers the rebuild only once a key is entered, and keeps the key out of sight', async () => {
    await page.getByRole('radio', { name: 'AI rebuild' }).click()
    const run = page.getByRole('button', { name: 'Rebuild with AI' })
    await expect.poll(() => run.isDisabled()).toBe(true)
    await page.getByLabel('Anthropic API key').fill('sk-ant-test-0123456789abcdefghijklmn')
    await page.getByRole('button', { name: 'Save key' }).click()
    await expect.poll(() => run.isDisabled()).toBe(false)
    expect(await page.getByText('sk-ant-…klmn').count()).toBe(1)
    expect(await page.content()).not.toContain('0123456789abcdefghij')
  })

  it('says so when Anthropic rejects the key, and leaves the trace on screen', async () => {
    reject = true
    await page.getByRole('button', { name: 'Rebuild with AI' }).click()
    const alert = page.getByRole('alert')
    await alert.waitFor({ timeout: TIMEOUT })
    expect(await alert.innerText()).toMatch(/did not accept the API key/)
    expect(await page.getByText(/Traced in/).count()).toBe(1)
    reject = false
    requests.length = 0
  })

  it('runs the four questions, shows the rebuilt drawing, and exports it with names and a true ellipse', async () => {
    await page.getByRole('button', { name: 'Rebuild with AI' }).click()
    await page.getByText(/Showing the AI rebuild/).waitFor({ timeout: TIMEOUT })
    expect(requests.map((r) => r.step)).toEqual(['scene', 'lines', 'forms', 'review'])
    // One crop: the original and the numbered map, then the original alone, then one side-by-side.
    expect(requests.map((r) => r.images)).toEqual([2, 2, 1, 1])
    expect(requests.every((r) => r.model === 'claude-opus-5-5' && r.authorized && r.optedIn)).toBe(true)
    // The panel reports what was used and what the review said.
    expect(await page.getByText(/18,000 tokens, about \$0\.10/).count()).toBe(1)
    expect(await page.getByText(/square fill/).first().innerText()).toMatch(/square fill/)
    expect(await page.getByText('Its corners are slightly rounded.', { exact: false }).count()).toBe(1)
    // The inspector lists the parts by name.
    expect(await page.getByRole('heading', { name: 'Parts' }).count()).toBe(1)
    expect(await page.getByRole('checkbox', { name: 'Show disc outline' }).count()).toBe(1)

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download SVG' }).click()])
    const svg = readFileSync(await download.path(), 'utf8')
    expect(svg).toMatch(/<g id="back">[\s\S]*<g id="front">/)
    expect(svg).toMatch(/<ellipse id="disc_fill" fill="#[0-9a-f]{6}" cx="1\d\d(\.\d+)?" cy="\d+(\.\d+)?" rx="5\d(\.\d+)?" ry="5\d(\.\d+)?"/)
    expect(svg).toMatch(/<ellipse id="disc_outline" fill="none" stroke="#[0-9a-f]{6}" stroke-width="\d/)
    expect(svg).toContain('<path id="square_fill"')
  }, TIMEOUT)

  it('hides a part from the export when it is unticked, and returns to the trace on request', async () => {
    await page.getByRole('checkbox', { name: 'Show disc outline' }).uncheck()
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download SVG' }).click()])
    const svg = readFileSync(await download.path(), 'utf8')
    expect(svg).not.toContain('disc_outline')
    expect(svg).toContain('disc_fill')

    await page.getByRole('radio', { name: 'Trace' }).click()
    await page.getByRole('heading', { name: 'Parts' }).waitFor({ state: 'detached' })
    const [traced] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download SVG' }).click()])
    expect(readFileSync(await traced.path(), 'utf8')).not.toContain('disc_fill')
    // And back again, without asking Claude a second time.
    const before = requests.length
    await page.getByRole('radio', { name: 'AI rebuild' }).click()
    await page.getByRole('heading', { name: 'Parts' }).waitFor()
    expect(requests.length).toBe(before)
    expect(pageErrors).toEqual([])
  }, TIMEOUT)

  it('applies a correction picked on a part without asking Claude, and one written as a note with a single question', async () => {
    // Pick the square in the parts list and ask for it to be removed.
    await page.getByRole('button', { name: /square fill/ }).click()
    await page.getByLabel('Correction for square fill').selectOption('delete')
    await page.getByRole('button', { name: 'Add to corrections' }).click()
    await page.getByText('Remove square fill').waitFor()
    expect(await page.getByText('(not applied yet)').count()).toBe(1)
    const before = requests.length
    await page.getByRole('button', { name: 'Apply corrections' }).click()
    await page.getByText('(not applied yet)').waitFor({ state: 'detached', timeout: TIMEOUT })
    expect(requests.length).toBe(before)
    expect(await page.getByRole('checkbox', { name: 'Show square fill' }).count()).toBe(0)

    // Describe a second problem in words: one question to Claude, then another rebuild.
    await page.getByLabel('What is wrong with the result').fill('The ring round the disc should go.')
    await page.getByRole('button', { name: 'Apply corrections' }).click()
    await page.getByText('Remove disc outline').waitFor({ timeout: TIMEOUT })
    expect(requests.slice(before).map((r) => r.step)).toEqual(['feedback'])
    expect(await page.getByLabel('What is wrong with the result').inputValue()).toBe('')
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download SVG' }).click()])
    const svg = readFileSync(await download.path(), 'utf8')
    expect(svg).toContain('disc_fill')
    expect(svg).not.toContain('square_fill')
    expect(svg).not.toContain('disc_outline')

    // Dropping a correction and applying again brings the part back.
    await page.getByRole('button', { name: 'Drop: Remove square fill' }).click()
    await page.getByRole('button', { name: 'Apply corrections' }).click()
    await page.getByRole('checkbox', { name: 'Show square fill' }).waitFor({ timeout: TIMEOUT })
    expect(pageErrors).toEqual([])
  }, TIMEOUT)

  it('uses the Claude Code login when the local server offers it, with no key at all', async () => {
    claudeCode = true
    requests.length = 0
    await page.reload()
    await page.waitForLoadState('networkidle')
    await page.setInputFiles('input[type=file]', join(scratch, 'disc.png'))
    await page.getByText(/Traced in/).waitFor({ timeout: TIMEOUT })
    await page.getByRole('radio', { name: 'AI rebuild' }).click()
    await page.getByText('Using the Claude Code login on this computer.').waitFor()
    // No key field is shown unless asked for.
    expect(await page.getByLabel('Anthropic API key', { exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: 'Rebuild with AI' }).click()
    await page.getByText(/Showing the AI rebuild/).waitFor({ timeout: TIMEOUT })
    expect(localRequests.map((r) => r.step)).toEqual(['scene', 'lines', 'forms', 'review'])
    expect(localRequests.map((r) => r.images)).toEqual([2, 2, 1, 1])
    expect(localRequests.every((r) => r.model === 'claude-opus-5-5' && r.marked)).toBe(true)
    // Nothing went to Anthropic directly, and no price is quoted for a plan-based run.
    expect(requests).toEqual([])
    expect(await page.getByText(/18,000 tokens/).count()).toBe(1)
    expect(await page.getByText(/about \$/).count()).toBe(0)
    expect(await page.getByRole('heading', { name: 'Parts' }).count()).toBe(1)
    expect(pageErrors).toEqual([])
  }, TIMEOUT)
})
