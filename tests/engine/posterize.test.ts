import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { PRESETS, recommend, serializeSvg, vectorize, type RasterImage } from '../../src/engine'
import { posterize } from '../../src/engine/stages/posterize'
import { groundTruthSvg, renderSvg } from '../harness/render'

const INK = PRESETS.find((p) => p.id === 'ink-drawing')!.params

/** Fine hatching as a scanner would see it: dark lines and light gaps a few soft pixels wide, on textured paper. */
async function scannedHatching(lineWidth = 3, gap = 3, blur = 0.9): Promise<RasterImage> {
  const size = 240
  const raw = Buffer.alloc(size * size * 3)
  let seed = 21
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const paper = 236 + ((seed >>> 24) % 13) - 6
      const inBlock = x >= 40 && x < 200 && y >= 40 && y < 200
      const onLine = inBlock && (x - 40) % (lineWidth + gap) < lineWidth
      const v = onLine ? 22 : paper
      raw.set([v, v, v], (y * size + x) * 3)
    }
  }
  const { data, info } = await sharp(raw, { raw: { width: size, height: size, channels: 3 } }).blur(blur).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) }
}

/** Number of separate dark runs along a row of the rendered output. */
function darkRuns(image: RasterImage, y: number): number {
  let runs = 0
  let inside = false
  for (let x = 0; x < image.width; x++) {
    const dark = image.data[(y * image.width + x) * 4] < 128
    if (dark && !inside) runs++
    inside = dark
  }
  return runs
}

describe('solid-colour segmentation', () => {
  it('keeps every line of fine hatching and every gap between them', async () => {
    const source = await scannedHatching()
    const lines = Math.ceil(160 / 6)
    expect(darkRuns(source, 120)).toBe(lines)

    const { doc, stats } = vectorize(source, INK)
    const out = renderSvg(serializeSvg(doc), source.width).image
    expect(darkRuns(out, 120)).toBe(lines)
    expect(darkRuns(out, 60)).toBe(lines)
    // Exactly two colours come out: the ink and the paper.
    expect(stats.flatColors).toBe(2)
    expect(stats.gradients).toBe(0)
  })

  it('finds the ink and the paper themselves, not the greys along their edges', async () => {
    const source = await scannedHatching()
    const { doc } = vectorize(source, INK)
    const levels = doc.shapes.map((shape) => (shape.fill.kind === 'flat' ? shape.fill.color.r : -1)).sort((a, b) => a - b)
    // Ink was drawn at 22 and paper around 236; blur leaves few pixels at either value.
    expect(levels[0]).toBeLessThan(60)
    expect(levels[levels.length - 1]).toBeGreaterThan(215)
  })

  it('keeps hatching so fine and soft that no pixel is pure ink or pure paper', async () => {
    // Two-pixel lines and gaps, blurred: inside the hatching everything is mid-grey.
    const source = await scannedHatching(2, 2, 0.9)
    const lines = 160 / 4
    const out = renderSvg(serializeSvg(vectorize(source, INK).doc), source.width).image
    expect(darkRuns(out, 120)).toBe(lines)
  })

  it('drops paper specks smaller than the detail threshold', async () => {
    const source = await scannedHatching()
    // A three-pixel fleck of dirt on the open paper.
    for (const [x, y] of [[20, 20], [21, 20], [20, 21]]) source.data.set([30, 30, 30, 255], (y * source.width + x) * 4)
    const kept = posterize(source, { ...INK, detail: 2 })
    const dropped = posterize(source, { ...INK, detail: 6 })
    expect(kept.regions.length).toBe(dropped.regions.length + 1)
    expect(dropped.labels[20 * source.width + 20]).toBe(dropped.labels[10 * source.width + 10])
  })

  it('gives each pixel to one of the requested number of colours', () => {
    const source = renderSvg(groundTruthSvg('flat-logo'), 256).image // four flat colours
    for (const colors of [2, 3, 4]) {
      const seg = posterize(source, { ...INK, colors, detail: 1 })
      const distinct = new Set(seg.regions.map((r) => `${Math.round(r.color.r)},${Math.round(r.color.g)},${Math.round(r.color.b)}`))
      expect(distinct.size).toBe(colors)
    }
  })

  it('is only used when gradients are off; with them on, the limit works on regions as before', () => {
    const source = renderSvg(groundTruthSvg('linear-2stop'), 256).image
    expect(vectorize(source, { colors: 2 }).stats.gradients).toBe(1)
    expect(vectorize(source, { colors: 2, gradientSensitivity: 0 }).stats.gradients).toBe(0)
    expect(vectorize(source, { colors: 2, gradientSensitivity: 0 }).stats.flatColors).toBe(2)
  })
})

describe('Auto mode and ink drawings', () => {
  it('recognizes a scanned two-colour drawing', async () => {
    const choice = recommend(await scannedHatching())
    expect(choice.presetId).toBe('ink-drawing')
    expect(choice.params.colors).toBe(2)
    expect(choice.reasons.join(' ')).toMatch(/ink drawing/)
  })

  it('does not mistake crisp two-colour artwork for a scan', () => {
    for (const id of ['star', 'circle', 'thin-lines', 'letter-o']) {
      expect(recommend(renderSvg(groundTruthSvg(id), 512).image).presetId).toBe('flat-logo')
    }
  }, 60_000)

  it('does not mistake a two-colour gradient for one either', () => {
    expect(recommend(renderSvg(groundTruthSvg('linear-2stop'), 512).image).presetId).toBe('smooth-gradient')
  })
})
