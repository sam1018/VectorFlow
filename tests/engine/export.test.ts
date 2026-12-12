import { describe, expect, it } from 'vitest'
import { compareImages, serializeSvg, vectorize, type Shape, type VectorDocument } from '../../src/engine'
import { exportSvg } from '../../src/export/exportSvg'
import { CORPUS } from '../corpus/manifest'
import { groundTruthSvg, renderSvg } from '../harness/render'
import { svgStats } from '../harness/svgStats'

const SIZE = 512

describe('exportSvg', () => {
  // Every export must still be the same picture when drawn by an independent renderer.
  it.each(CORPUS)('minified $id renders the same as the readable export, in fewer bytes', async (c) => {
    const source = renderSvg(groundTruthSvg(c.id), SIZE).image
    const { doc } = vectorize(source)
    const readable = await exportSvg(doc, { format: 'readable', precision: 2 })
    const minified = await exportSvg(doc, { format: 'minified', precision: 2 })

    expect(minified.length).toBeLessThan(readable.length)
    expect(minified).not.toContain('\n')
    const similarity = compareImages(renderSvg(readable, SIZE).image, renderSvg(minified, SIZE).image)
    expect(similarity.ssim).toBeGreaterThan(0.999)
    expect(similarity.fractionOver).toBeLessThan(0.002)

    // Structure survives: same shapes and gradients, ids and the artwork group kept.
    const before = svgStats(readable)
    const after = svgStats(minified)
    expect(after.shapes).toBe(before.shapes)
    expect(after.linearGradients + after.radialGradients).toBe(before.linearGradients + before.radialGradients)
    expect(minified).toContain('id="artwork"')
    expect(minified).toContain('id="s0"')
    // And it is still close to the original it was traced from.
    expect(compareImages(source, renderSvg(minified, SIZE).image).ssim).toBeGreaterThan(0.98)
  })

  it('writes fewer digits at lower precision and stays close', async () => {
    const source = renderSvg(groundTruthSvg('nested'), SIZE).image
    const { doc } = vectorize(source)
    const fine = await exportSvg(doc, { format: 'readable', precision: 3 })
    const coarse = await exportSvg(doc, { format: 'readable', precision: 0 })
    expect(coarse.length).toBeLessThan(fine.length)
    // Coordinates are whole numbers; other values, such as a stroke width, keep their own digits.
    for (const [, d] of coarse.matchAll(/ d="([^"]*)"/g)) expect(d).not.toContain('.')
    expect(compareImages(renderSvg(fine, SIZE).image, renderSvg(coarse, SIZE).image).ssim).toBeGreaterThan(0.99)
  })

  it('never embeds raster data or scripts', async () => {
    const source = renderSvg(groundTruthSvg('flat-logo'), SIZE).image
    const { doc } = vectorize(source)
    for (const format of ['readable', 'minified'] as const) {
      const svg = await exportSvg(doc, { format, precision: 2 })
      expect(svg).not.toMatch(/<image|<script|href=|data:/i)
      expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
      expect(svg).toContain(`viewBox="0 0 ${SIZE} ${SIZE}"`)
    }
  })
})

describe('serializeSvg gradients', () => {
  const stops = [
    { offset: 0, color: { r: 255, g: 0, b: 0, a: 1 } },
    { offset: 1, color: { r: 0, g: 0, b: 255, a: 1 } },
  ]
  const square = (id: string, x: number, ref: number): Shape => ({
    id,
    fill: { kind: 'gradient', ref },
    subpaths: [
      {
        start: { x, y: 0 },
        segs: [
          { t: 'L', x: x + 10, y: 0 },
          { t: 'L', x: x + 10, y: 10 },
          { t: 'L', x, y: 10 },
          { t: 'L', x, y: 0 },
        ],
      },
    ],
    role: 'artwork',
    visible: true,
    approximated: false,
    fitError: { max: 0, rms: 0 },
  })

  it('writes identical gradients once and shares the definition', () => {
    const doc: VectorDocument = {
      width: 40,
      height: 10,
      gradients: [
        { kind: 'linear', x1: 0, y1: 0, x2: 40, y2: 0, stops },
        { kind: 'linear', x1: 0, y1: 0, x2: 40.001, y2: 0, stops }, // the same at two decimals
        { kind: 'linear', x1: 0, y1: 0, x2: 0, y2: 10, stops },
      ],
      shapes: [square('a', 0, 0), square('b', 10, 1), square('c', 20, 2)],
    }
    const svg = serializeSvg(doc)
    expect(svg.match(/<linearGradient/g)).toHaveLength(2)
    expect(svg.match(/fill="url\(#g0\)"/g)).toHaveLength(2)
    expect(svg.match(/fill="url\(#g1\)"/g)).toHaveLength(1)
  })
})
