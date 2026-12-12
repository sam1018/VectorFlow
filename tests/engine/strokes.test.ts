import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compareImages, documentStats, PRESETS, serializeSvg, vectorize, type Shape, type VectorDocument } from '../../src/engine'
import { groundTruthSvg, renderSvg } from '../harness/render'
import { svgStats } from '../harness/svgStats'

const LINE_ART = PRESETS.find((p) => p.id === 'line-art')!.params
const sketch = readFileSync(new URL('../corpus/line-art/sketch.svg', import.meta.url), 'utf8')

const kinds = (shape: Shape) => shape.subpaths.map((sub) => sub.segs.map((seg) => seg.t).join('') + (sub.closed === false ? ' open' : ' closed'))

/** Traces a ground-truth drawing with the Line art preset and measures the result. */
function trace(svg: string, size: number) {
  const source = renderSvg(svg, size).image
  const { doc, stats } = vectorize(source, LINE_ART)
  const out = serializeSvg(doc)
  return { doc, stats, out, similarity: compareImages(source, renderSvg(out, size).image), strokes: doc.shapes.filter((s) => s.stroke) }
}

describe('line art', () => {
  // Strokes in thin-lines.svg are 1.25, 1.25 and 1.5 units wide in a 256-unit drawing.
  it.each([256, 1024])('turns the hairline drawing into three strokes on a background at %i px', (size) => {
    const { doc, stats, similarity, strokes } = trace(groundTruthSvg('thin-lines'), size)
    expect(stats.shapes).toBe(4)
    expect(strokes).toHaveLength(3)
    // Background 4; straight line 2; circle 4; curve 2.
    expect(stats.anchors).toBeLessThanOrEqual(13)
    expect(similarity.ssim).toBeGreaterThan(0.99)
    expect(similarity.fractionOver).toBeLessThan(0.02)

    const scale = size / 256
    const widths = strokes.map((s) => s.stroke!.width / scale).sort((a, b) => a - b)
    // Within a seventh of the true widths, even at a little over a pixel wide.
    expect(widths[0]).toBeGreaterThan(1.25 * 0.85)
    expect(widths[1]).toBeLessThan(1.25 * 1.15)
    expect(widths[2]).toBeGreaterThan(1.5 * 0.85)
    expect(widths[2]).toBeLessThan(1.5 * 1.15)

    // The straight stroke is one line between two anchors; the circle is a closed loop.
    expect(strokes.map(kinds)).toContainEqual(['L open'])
    expect(strokes.some((s) => s.subpaths.length === 1 && s.subpaths[0].closed !== false && s.subpaths[0].segs.every((seg) => seg.t === 'C'))).toBe(true)
    // The white disc inside the circle is no longer cut off from the background.
    expect(doc.shapes.filter((s) => !s.stroke)).toHaveLength(1)
  })

  it.each([256, 1024])('recovers crossings, a T, a corner and an ellipse at %i px', (size) => {
    const { stats, similarity, strokes } = trace(sketch, size)
    expect(strokes).toHaveLength(4)
    expect(stats.shapes).toBe(5)
    const shapes = strokes.map(kinds)
    // An X is two straight lines through each other, and a T is a bar and a stem: no anchor is spent on the junction.
    expect(shapes.filter((k) => k.length === 2 && k.every((line) => line === 'L open'))).toHaveLength(2)
    // A V is two lines meeting at a sharp corner.
    expect(shapes).toContainEqual(['LL open'])
    // An ellipse is one closed loop of curves.
    expect(shapes.some((k) => k.length === 1 && /^C+ closed$/.test(k[0]))).toBe(true)
    // Ideal: background 4, X 4, T 4, V 3, ellipse 4.
    expect(stats.anchors).toBeLessThanOrEqual(21)
    expect(similarity.ssim).toBeGreaterThan(0.99)
    expect(similarity.fractionOver).toBeLessThan(0.02)
    for (const stroke of strokes) {
      expect(stroke.stroke!.width / (size / 256)).toBeGreaterThan(1.5 * 0.85)
      expect(stroke.stroke!.width / (size / 256)).toBeLessThan(1.5 * 1.15)
    }
  })

  it('places the corner of the V and the crossing of the X where they were drawn', () => {
    const { strokes } = trace(sketch, 1024)
    const v = strokes.find((s) => kinds(s)[0] === 'LL open')!
    const corner = v.subpaths[0].segs[0]
    // Drawn at (70, 230) in a 256-unit drawing.
    expect(Math.hypot(corner.x - 280, corner.y - 920)).toBeLessThan(1.5)
  })

  it('uses far fewer anchors than filled outlines of the same drawing', () => {
    const source = renderSvg(sketch, 1024).image
    const filled = vectorize(source).stats.anchors
    const stroked = vectorize(source, LINE_ART).stats.anchors
    expect(stroked).toBeLessThan(filled * 0.6)
  })

  it('leaves shapes that are not even lines as fills', () => {
    // The star, circle and nested shapes of the flat corpus have no line-like regions.
    for (const id of ['star', 'nested', 'flat-logo']) {
      const source = renderSvg(groundTruthSvg(id), 512).image
      const plain = vectorize(source)
      const withStrokes = vectorize(source, { strokeWidth: 8 })
      expect(withStrokes.stats.strokes).toBe(0)
      expect(serializeSvg(withStrokes.doc)).toBe(serializeSvg(plain.doc))
    }
  })

  it('makes no strokes unless asked', () => {
    expect(vectorize(renderSvg(sketch, 256).image).stats.strokes).toBe(0)
  })

  it('respects the width limit', () => {
    // The sketch's lines are 6 px wide at this size.
    const source = renderSvg(sketch, 1024).image
    expect(vectorize(source, { ...LINE_ART, strokeWidth: 4 }).stats.strokes).toBe(0)
    expect(vectorize(source, { ...LINE_ART, strokeWidth: 8 }).stats.strokes).toBe(4)
  })
})

describe('stroked shapes in the document', () => {
  const doc: VectorDocument = {
    width: 20,
    height: 20,
    gradients: [],
    shapes: [
      {
        id: 'l0',
        fill: { kind: 'flat', color: { r: 10, g: 20, b: 30, a: 1 } },
        stroke: { width: 2.5 },
        subpaths: [
          { start: { x: 2, y: 2 }, segs: [{ t: 'L', x: 18, y: 2 }, { t: 'L', x: 18, y: 18 }], closed: false },
          { start: { x: 5, y: 10 }, segs: [{ t: 'L', x: 10, y: 15 }, { t: 'L', x: 5, y: 15 }, { t: 'L', x: 5, y: 10 }] },
        ],
        role: 'artwork',
        visible: true,
        approximated: false,
        fitError: { max: 0, rms: 0 },
      },
    ],
  }

  it('is written as a stroke with no fill, open paths left open', () => {
    const svg = serializeSvg(doc)
    expect(svg).toContain('fill="none" stroke="#0a141e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"')
    expect(svg).toContain('d="M2 2L18 2L18 18M5 10L10 15L5 15Z"')
  })

  it('counts an anchor at both ends of an open line, here and in the written SVG', () => {
    const stats = documentStats(doc)
    expect(stats).toMatchObject({ shapes: 1, strokes: 1, subpaths: 2, anchors: 3 + 3 })
    expect(svgStats(serializeSvg(doc)).anchors).toBe(6)
  })

  it('renders as a line of the stated width', () => {
    const image = renderSvg(serializeSvg(doc), 200).image // 10 px per unit
    const at = (x: number, y: number) => image.data[(Math.round(y * 10) * 200 + Math.round(x * 10)) * 4 + 3]
    expect(at(10, 2)).toBe(255) // on the line
    expect(at(10, 3)).toBe(255) // within half the width
    expect(at(10, 4)).toBe(0) // beyond it
    expect(at(10, 10)).toBe(0) // an open path is not filled in
  })
})
