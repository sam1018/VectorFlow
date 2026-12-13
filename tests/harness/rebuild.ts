/**
 * Runs the AI-assisted rebuild on one image from the command line, for development:
 *
 *   npx tsx tests/harness/rebuild.ts data/cartoon-boy-arms-crossed.jpg [model] [--fresh] [--no-review]
 *
 * The model is reached through the `claude` command-line tool, so this needs Claude
 * Code installed and signed in. Replies are kept in reports/rebuild/<image>/<model>/,
 * and reused on the next run unless --fresh is given, so the build and fitting steps
 * can be re-run without paying for the questions again.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import sharp from 'sharp'
import { compareImages, rebuild, rebuildStats, recommend, serializeRebuild, serializeSvg, vectorize, type Ask, type RasterImage } from '../../src/engine'

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const [file, model = 'claude-opus-5-5'] = args.filter((a) => !a.startsWith('--'))
if (!file) throw new Error('Usage: tsx tests/harness/rebuild.ts <image> [model] [--fresh] [--no-review]')

const dir = join('reports', 'rebuild', basename(file, extname(file)), model)
mkdirSync(dir, { recursive: true })

async function load(path: string): Promise<RasterImage> {
  const source = extname(path) === '.svg' ? sharp(Buffer.from(new Resvg(readFileSync(path, 'utf8'), { fitTo: { mode: 'width', value: 1024 } }).render().asPng())) : sharp(path)
  const { data, info } = await source.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) }
}

const usage: string[] = []
const ask: Ask = async (question) => {
  const saved = join(dir, `${question.step}.txt`)
  if (existsSync(saved) && !flags.has('--fresh')) return readFileSync(saved, 'utf8')
  const content: unknown[] = []
  for (const [k, picture] of question.pictures.entries()) {
    const png = await sharp(Buffer.from(picture.data), { raw: { width: picture.width, height: picture.height, channels: 4 } }).png().toBuffer()
    writeFileSync(join(dir, `${question.step}-${k}.png`), png)
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } })
  }
  content.push({ type: 'text', text: question.text })
  const run = spawnSync('claude', ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--system-prompt', question.system, '--tools', '', '--strict-mcp-config', '--setting-sources', ''], {
    input: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n',
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
  const last = JSON.parse(run.stdout.trim().split('\n').pop() ?? '{}')
  if (run.status !== 0 || last.is_error || typeof last.result !== 'string') throw new Error(`The model call for "${question.step}" failed: ${run.stderr.slice(0, 300) || JSON.stringify(last).slice(0, 300)}`)
  const u = last.usage ?? {}
  usage.push(`${question.step}: ${(u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)} tokens in, ${u.output_tokens ?? 0} out, ${Math.round((last.duration_ms ?? 0) / 1000)}s, $${Number(last.total_cost_usd ?? 0).toFixed(2)}`)
  writeFileSync(saved, last.result)
  return last.result
}

const image = await load(file)
const traced = vectorize(image, recommend(image).params)
const started = Date.now()
const result = await rebuild(image, traced.doc, ask, { review: !flags.has('--no-review'), onStep: (step) => console.log(`  ${step}...`) })
const svg = serializeRebuild(result.doc)
writeFileSync(join(dir, 'rebuilt.svg'), svg)
writeFileSync(join(dir, 'notes.txt'), [...result.notes, '', ...result.fixes.map((f) => `fix ${f.fix} ${f.element}${f.other ? ' ' + f.other : ''}: ${f.note}`)].join('\n') + '\n')

const render = async (markup: string): Promise<RasterImage> => {
  const png = Buffer.from(new Resvg(markup, { background: '#ffffff', fitTo: { mode: 'width', value: image.width } }).render().asPng())
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) }
}
const flat = await sharp(Buffer.from(image.data), { raw: { width: image.width, height: image.height, channels: 4 } }).flatten({ background: '#ffffff' }).ensureAlpha().raw().toBuffer()
const original: RasterImage = { width: image.width, height: image.height, data: new Uint8ClampedArray(flat) }
const rebuiltPixels = await render(svg)
const tracedPixels = await render(serializeSvg(traced.doc))
const png = (im: RasterImage) => sharp(Buffer.from(im.data), { raw: { width: im.width, height: im.height, channels: 4 } }).png().toBuffer()
await sharp({ create: { width: image.width * 3, height: image.height, channels: 3, background: '#ffffff' } })
  .composite([{ input: await png(original), left: 0, top: 0 }, { input: await png(tracedPixels), left: image.width, top: 0 }, { input: await png(rebuiltPixels), left: image.width * 2, top: 0 }])
  .png()
  .toFile(join(dir, 'comparison.png'))

const stats = rebuildStats(result.doc)
console.log(`${basename(file)} with ${model}, ${Math.round((Date.now() - started) / 1000)}s`)
for (const line of usage) console.log(`  ${line}`)
console.log(`  trace: ${traced.stats.shapes} shapes, ${traced.stats.anchors} anchors, similarity ${compareImages(original, tracedPixels).ssim.toFixed(3)}`)
console.log(`  rebuild: ${stats.elements} elements in ${result.doc.groups.length} groups, ${stats.anchors} anchors, ${stats.strokes} strokes, ${stats.ellipses} ellipses, similarity ${compareImages(original, rebuiltPixels).ssim.toFixed(3)}`)
console.log(`  fixes from review: ${result.fixes.length} (${result.fixes.filter((f) => f.fix === 'cannot_fix').length} could not be applied)`)
console.log(`  written to ${dir}`)
