import { describe, expect, it } from 'vitest'
import { compareImages, documentStats, serializeSvg, type Shape, type VectorDocument } from '../../src/engine'
import { renderSvg } from '../harness/render'
import { svgStats } from '../harness/svgStats'

const K = 0.5522847498 // cubic Bézier circle constant

function rectShape(id: string, x: number, y: number, w: number, h: number, fill: Shape['fill']): Shape {
  return {
    id,
    fill,
    subpaths: [rectLoop(x, y, w, h)],
    role: 'artwork',
    visible: true,
    approximated: false,
    fitError: { max: 0, rms: 0 },
  }
}

function rectLoop(x: number, y: number, w: number, h: number) {
  return {
    start: { x, y },
    segs: [
      { t: 'L' as const, x: x + w, y },
      { t: 'L' as const, x: x + w, y: y + h },
      { t: 'L' as const, x, y: y + h },
      { t: 'L' as const, x, y },
    ],
  }
}

function circleLoop(cx: number, cy: number, r: number) {
  const k = K * r
  return {
    start: { x: cx + r, y: cy },
    segs: [
      { t: 'C' as const, x1: cx + r, y1: cy + k, x2: cx + k, y2: cy + r, x: cx, y: cy + r },
      { t: 'C' as const, x1: cx - k, y1: cy + r, x2: cx - r, y2: cy + k, x: cx - r, y: cy },
      { t: 'C' as const, x1: cx - r, y1: cy - k, x2: cx - k, y2: cy - r, x: cx, y: cy - r },
      { t: 'C' as const, x1: cx + k, y1: cy - r, x2: cx + r, y2: cy - k, x: cx + r, y: cy },
    ],
  }
}

const white = { r: 255, g: 255, b: 255, a: 1 }

describe('serializeSvg', () => {
  it('renders the same picture as an equivalent hand-written SVG', () => {
    const doc: VectorDocument = {
      width: 64,
      height: 64,
      gradients: [
        {
          kind: 'linear',
          x1: 0,
          y1: 0,
          x2: 64,
          y2: 0,
          stops: [
            { offset: 0, color: { r: 255, g: 0, b: 0, a: 1 } },
            { offset: 1, color: { r: 0, g: 0, b: 255, a: 1 } },
          ],
        },
      ],
      shapes: [
        rectShape('bg', 0, 0, 64, 64, { kind: 'flat', color: white }),
        rectShape('bar', 8, 8, 48, 16, { kind: 'gradient', ref: 0 }),
        {
          ...rectShape('ring', 0, 0, 0, 0, { kind: 'flat', color: { r: 0, g: 128, b: 0, a: 0.5 } }),
          subpaths: [circleLoop(32, 44, 14), circleLoop(32, 44, 7)],
        },
      ],
    }
    const reference = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
      <defs><linearGradient id="a" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="64" y2="0">
        <stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>
      <rect width="64" height="64" fill="#ffffff"/>
      <rect x="8" y="8" width="48" height="16" fill="url(#a)"/>
      <path fill="#008000" fill-opacity="0.5" fill-rule="evenodd"
        d="M46 44A14 14 0 1 1 18 44A14 14 0 1 1 46 44ZM39 44A7 7 0 1 1 25 44A7 7 0 1 1 39 44Z"/>
    </svg>`

    for (const pretty of [true, false]) {
      const ours = renderSvg(serializeSvg(doc, { pretty }), 256).image
      const theirs = renderSvg(reference, 256).image
      const s = compareImages(ours, theirs)
      expect(s.ssim).toBeGreaterThan(0.999)
      expect(s.fractionOver).toBeLessThan(0.001)
    }
  })

  it('agrees with documentStats about what was written', () => {
    const doc: VectorDocument = {
      width: 10,
      height: 10,
      gradients: [],
      shapes: [
        rectShape('a', 0, 0, 10, 10, { kind: 'flat', color: white }),
        { ...rectShape('b', 0, 0, 0, 0, { kind: 'flat', color: white }), subpaths: [circleLoop(5, 5, 4), circleLoop(5, 5, 2)] },
        { ...rectShape('hidden', 1, 1, 2, 2, { kind: 'flat', color: white }), visible: false },
      ],
    }
    const fromDoc = documentStats(doc)
    const fromSvg = svgStats(serializeSvg(doc))
    expect(fromDoc).toMatchObject({ shapes: 2, subpaths: 3, anchors: 12, gradients: 0, flatColors: 1 })
    expect(fromSvg).toMatchObject({ shapes: 2, subpaths: 3, anchors: 12 })
  })

  it('omits hidden shapes and gradients nothing visible uses', () => {
    const stops = [
      { offset: 0, color: white },
      { offset: 1, color: white },
    ]
    const doc: VectorDocument = {
      width: 10,
      height: 10,
      gradients: [
        { kind: 'radial', cx: 5, cy: 5, r: 5, stops },
        { kind: 'linear', x1: 0, y1: 0, x2: 10, y2: 0, stops },
      ],
      shapes: [
        { ...rectShape('gone', 0, 0, 5, 5, { kind: 'gradient', ref: 0 }), visible: false },
        rectShape('kept', 0, 0, 5, 5, { kind: 'gradient', ref: 1 }),
      ],
    }
    const svg = serializeSvg(doc)
    expect(svg).not.toContain('gone')
    expect(svg).not.toContain('radialGradient')
    expect(svg).toContain('<linearGradient id="g0"')
    expect(svg).toContain('fill="url(#g0)"')
  })

  it('applies the requested precision and drops trailing zeros', () => {
    const doc: VectorDocument = {
      width: 10,
      height: 10,
      gradients: [],
      shapes: [rectShape('a', 1.23456, 2.5, 3, 4, { kind: 'flat', color: white })],
    }
    expect(serializeSvg(doc, { precision: 1 })).toContain('d="M1.2 2.5L4.2 2.5L4.2 6.5L1.2 6.5Z"')
    expect(serializeSvg(doc, { precision: 3 })).toContain('M1.235 2.5L')
  })

  it('refuses ids that are not plain identifiers', () => {
    const doc: VectorDocument = {
      width: 10,
      height: 10,
      gradients: [],
      shapes: [rectShape('a"><script>', 0, 0, 1, 1, { kind: 'flat', color: white })],
    }
    expect(() => serializeSvg(doc)).toThrow(/Invalid shape id/)
  })

  it('refuses non-finite coordinates and dangling gradient references', () => {
    const base: VectorDocument = { width: 10, height: 10, gradients: [], shapes: [] }
    const nan = { ...base, shapes: [rectShape('a', NaN, 0, 1, 1, { kind: 'flat', color: white })] }
    const dangling = { ...base, shapes: [rectShape('a', 0, 0, 1, 1, { kind: 'gradient', ref: 3 })] }
    expect(() => serializeSvg(nan)).toThrow(/non-finite/)
    expect(() => serializeSvg(dangling)).toThrow(/missing gradient/)
  })
})
