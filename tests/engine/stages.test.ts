import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, type RasterImage } from '../../src/engine'
import { denoise } from '../../src/engine/stages/denoise'
import { fitCubic } from '../../src/engine/stages/fitCurve'
import { fitEdge } from '../../src/engine/stages/fitEdge'
import { buildPlanarMap } from '../../src/engine/stages/planarMap'
import { segment, type Segmentation } from '../../src/engine/stages/segment'

type Rgba = [number, number, number, number]
const WHITE: Rgba = [255, 255, 255, 255]
const BLACK: Rgba = [0, 0, 0, 255]
const RED: Rgba = [220, 30, 30, 255]

function paint(width: number, height: number, colorAt: (x: number, y: number) => Rgba): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(colorAt(x, y), (y * width + x) * 4)
  return { width, height, data }
}

/** A segmentation written out by hand, one digit per pixel. */
function labelled(rows: string[]): Segmentation {
  const height = rows.length
  const width = rows[0].length
  const labels = Int32Array.from(rows.join(''), Number)
  const count = Math.max(...labels) + 1
  return {
    width,
    height,
    labels,
    regions: Array.from({ length: count }, (_, id) => ({
      id,
      area: labels.filter((l) => l === id).length,
      mean: [0, 0, 0, 1] as [number, number, number, number],
      color: { r: 0, g: 0, b: 0, a: 1 },
      transparent: false,
    })),
  }
}

describe('segment', () => {
  it('finds one region per flat colour', () => {
    const image = paint(40, 40, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 ? BLACK : WHITE))
    const seg = segment(image, DEFAULT_PARAMS)
    expect(seg.regions.map((r) => r.area).sort((a, b) => a - b)).toEqual([400, 1200])
    const black = seg.regions.find((r) => r.area === 400)!
    expect(black.color).toMatchObject({ r: 0, g: 0, b: 0, a: 1 })
  })

  it('gives anti-aliased edge pixels to the side that covers more of them', () => {
    // Column 10 is 75% black and column 11 is 25% black.
    const image = paint(24, 12, (x) => (x < 10 ? BLACK : x === 10 ? [64, 64, 64, 255] : x === 11 ? [191, 191, 191, 255] : WHITE))
    const seg = segment(image, DEFAULT_PARAMS)
    expect(seg.regions).toHaveLength(2)
    const row = Array.from(seg.labels.slice(0, 24))
    expect(row[10]).toBe(row[0])
    expect(row[11]).toBe(row[23])
    // The blend pixels must not tint the region colours.
    expect(seg.regions[row[0]].color.r).toBeCloseTo(0, 5)
    expect(seg.regions[row[23]].color.r).toBeCloseTo(255, 5)
  })

  it('absorbs specks smaller than the detail threshold', () => {
    const image = paint(40, 40, (x, y) => (x >= 20 && x < 22 && y >= 20 && y < 22 ? RED : WHITE))
    expect(segment(image, { ...DEFAULT_PARAMS, detail: 16 }).regions).toHaveLength(1)
    expect(segment(image, { ...DEFAULT_PARAMS, detail: 4 }).regions).toHaveLength(2)
  })

  it('merges adjacent regions closer in colour than the merge threshold', () => {
    const image = paint(40, 20, (x) => (x < 20 ? [100, 100, 100, 255] : [104, 104, 104, 255]))
    expect(segment(image, { ...DEFAULT_PARAMS, regionMerging: 1 }).regions).toHaveLength(2)
    expect(segment(image, { ...DEFAULT_PARAMS, regionMerging: 4 }).regions).toHaveLength(1)
  })

  it('keeps a one-pixel line that has no solid block of its own', () => {
    // A dark vertical hairline, anti-aliased across two columns, on white.
    const image = paint(40, 40, (x, y) => (y < 6 || y >= 34 ? WHITE : x === 20 ? [40, 40, 40, 255] : x === 21 ? [200, 200, 200, 255] : WHITE))
    const seg = segment(image, DEFAULT_PARAMS)
    expect(seg.regions).toHaveLength(2)
    const line = seg.regions.find((r) => r.area < 100)!
    // Its colour comes from its darkest pixels, not from the diluted fringe.
    expect(line.color.r).toBeLessThan(60)
    // The dark column belongs to it; the pale fringe, mostly white, does not.
    expect(seg.labels[20 * 40 + 20]).toBe(line.id)
    expect(seg.labels[20 * 40 + 21]).not.toBe(line.id)
  })

  it('does not mistake anti-aliasing between two regions for a thin feature', () => {
    // A soft edge three pixels wide: every in-between colour is a blend of the two sides.
    const image = paint(40, 20, (x) => {
      const v = x < 18 ? 0 : x > 20 ? 255 : (x - 17) * 64
      return [v, v, v, 255]
    })
    expect(segment(image, DEFAULT_PARAMS).regions).toHaveLength(2)
  })

  it('lets an outline claim its own pixels before its neighbours can', () => {
    // A dark outline two pixels wide between a red and a white area, with noise
    // that leaves it without a clean 2x2 block along most of its length.
    let seed = 11
    const jitter = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return ((seed >>> 24) % 41) - 20
    }
    const image = paint(60, 60, (x, y) => {
      if (x === 29 || x === 30) {
        const v = y >= 26 && y < 34 ? 30 : Math.max(0, 30 + jitter())
        return [v, v, v, 255]
      }
      return x < 29 ? RED : WHITE
    })
    const seg = segment(image, DEFAULT_PARAMS)
    const column = Array.from({ length: 60 }, (_, y) => seg.labels[y * 60 + 29])
    const outline = seg.labels[30 * 60 + 29]
    expect(seg.regions[outline].color.r).toBeLessThan(80)
    // The whole length of the outline is one region, not dashes.
    expect(column.every((label) => label === outline)).toBe(true)
  })

  it('treats transparency as its own region, whatever colour hides under it', () => {
    const image = paint(30, 30, (x, y) => (x >= 8 && x < 22 && y >= 8 && y < 22 ? RED : [x * 8, y * 8, 99, 0]))
    const seg = segment(image, DEFAULT_PARAMS)
    expect(seg.regions).toHaveLength(2)
    expect(seg.regions.filter((r) => r.transparent)).toHaveLength(1)
  })
})

describe('buildPlanarMap', () => {
  it('traces a lone region as one closed edge', () => {
    const map = buildPlanarMap(labelled(['000', '000']))
    expect(map.edges).toHaveLength(1)
    expect(map.edges[0].closed).toBe(true)
    expect([map.edges[0].left, map.edges[0].right].sort()).toEqual([-1, 0])
    expect(map.edges[0].verts).toHaveLength(10)
    expect(map.faces[0].outer.area).toBe(6)
    expect(map.faces[0].holes).toHaveLength(0)
  })

  it('shares one edge between a region and the hole it sits in', () => {
    const map = buildPlanarMap(labelled(['0000', '0110', '0110', '0000']))
    expect(map.edges).toHaveLength(2)
    const inner = map.edges.find((e) => e.left >= 0 && e.right >= 0)!
    expect([inner.left, inner.right].sort()).toEqual([0, 1])
    expect(map.faces[0].holes).toHaveLength(1)
    expect(map.faces[0].holes[0].halfEdges[0] >> 1).toBe(inner.id)
    expect(map.faces[1].outer.halfEdges[0] >> 1).toBe(inner.id)
    expect(map.faces[0].outer.area).toBe(16)
    expect(map.faces[1].outer.area).toBe(4)
  })

  it('splits boundaries at junctions where three regions meet', () => {
    // Two halves side by side: junctions at the top and bottom of the dividing line.
    const map = buildPlanarMap(labelled(['0011', '0011']))
    expect(map.edges).toHaveLength(3)
    expect(map.edges.every((e) => !e.closed)).toBe(true)
    const shared = map.edges.filter((e) => e.left >= 0 && e.right >= 0)
    expect(shared).toHaveLength(1)
    expect(shared[0].verts).toHaveLength(3)
    // Each face is closed by the shared edge plus its own stretch of the image border.
    expect(map.faces[0].outer.halfEdges).toHaveLength(2)
    expect(map.faces[1].outer.halfEdges).toHaveLength(2)
    expect(map.faces[0].outer.area + map.faces[1].outer.area).toBe(8)
  })

  it('keeps regions that touch only at a corner separate', () => {
    // The two 1-pixels touch diagonally. With 4-connectivity they are one label but
    // two boundary loops, and the 0 region likewise.
    const map = buildPlanarMap(labelled(['01', '10']))
    // Four spokes from the centre junction to the border, and four border stretches.
    expect(map.edges).toHaveLength(8)
    expect(map.faces[0].outer.area).toBe(1)
    expect(map.faces[0].holes).toHaveLength(1)
    expect(map.faces[1].outer.area).toBe(1)
    expect(map.faces[1].holes).toHaveLength(1)
  })
})

describe('fitCubic', () => {
  it('fits a quarter circle to within a thousandth of its radius', () => {
    const r = 100
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i <= 90; i++) {
      xs.push(r * Math.cos((i * Math.PI) / 180))
      ys.push(r * Math.sin((i * Math.PI) / 180))
    }
    const free = fitCubic(xs, ys, 0, 90, null, null, 0)
    expect(free.maxError).toBeLessThan(0.1)
    const constrained = fitCubic(xs, ys, 0, 90, { x: 0, y: 1 }, { x: -1, y: 0 }, 0)
    expect(constrained.maxError).toBeLessThan(0.1)
    // Constrained ends leave and arrive exactly along the given tangents.
    expect(constrained.cubic.x1).toBeCloseTo(r, 9)
    expect(constrained.cubic.y2).toBeCloseTo(r, 9)
    // The handle length of a circular arc is about 0.5523 r.
    expect(constrained.cubic.y1 / r).toBeCloseTo(0.552, 2)
  })

  it('reports a large error when one cubic cannot follow the points', () => {
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i <= 360; i += 2) {
      xs.push(i)
      ys.push(40 * Math.sin((i * Math.PI) / 60))
    }
    expect(fitCubic(xs, ys, 0, xs.length - 1, null, null, 0).maxError).toBeGreaterThan(10)
  })
})

describe('fitEdge', () => {
  const kinds = (segs: { t: string }[]) => segs.map((s) => s.t).join('')

  it('turns a square outline into four lines with exact corners', () => {
    const xs: number[] = []
    const ys: number[] = []
    // Crack midpoints of a 60x60 square whose corner is at (10, 10).
    for (let i = 0; i < 60; i++) (xs.push(10.5 + i), ys.push(10))
    for (let i = 0; i < 60; i++) (xs.push(70), ys.push(10.5 + i))
    for (let i = 0; i < 60; i++) (xs.push(69.5 - i), ys.push(70))
    for (let i = 0; i < 60; i++) (xs.push(10), ys.push(69.5 - i))
    const fitted = fitEdge(Float64Array.from(xs), Float64Array.from(ys), true, DEFAULT_PARAMS)
    expect(kinds(fitted.segs)).toBe('LLLL')
    const corners = [fitted.start, ...fitted.segs.slice(0, 3)].map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort()
    expect(corners).toEqual(['10.000,10.000', '10.000,70.000', '70.000,10.000', '70.000,70.000'])
  })

  it('turns a circle into four curves that stay within tolerance', () => {
    const xs: number[] = []
    const ys: number[] = []
    const r = 120
    const count = Math.round(2 * Math.PI * r)
    for (let i = 0; i < count; i++) {
      xs.push(200 + r * Math.cos((2 * Math.PI * i) / count))
      ys.push(200 + r * Math.sin((2 * Math.PI * i) / count))
    }
    const fitted = fitEdge(Float64Array.from(xs), Float64Array.from(ys), true, DEFAULT_PARAMS)
    expect(kinds(fitted.segs)).toBe('CCCC')
    expect(fitted.maxError).toBeLessThanOrEqual(DEFAULT_PARAMS.tolerance)
    // Starts at the rightmost point and comes back to it.
    expect(fitted.start.x).toBeCloseTo(320, 1)
    expect(fitted.segs[3]).toMatchObject({ x: fitted.start.x, y: fitted.start.y })
  })

  it('uses more curves when the tolerance is tighter', () => {
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i <= 400; i++) {
      xs.push(i)
      ys.push(30 * Math.sin(i / 40) + 10 * Math.sin(i / 11))
    }
    const loose = fitEdge(Float64Array.from(xs), Float64Array.from(ys), false, { ...DEFAULT_PARAMS, tolerance: 2 })
    const tight = fitEdge(Float64Array.from(xs), Float64Array.from(ys), false, { ...DEFAULT_PARAMS, tolerance: 0.1 })
    expect(tight.segs.length).toBeGreaterThan(loose.segs.length)
    expect(tight.maxError).toBeLessThanOrEqual(0.1)
    expect(loose.maxError).toBeLessThanOrEqual(2)
  })

  it('keeps a kink between two curves sharp only when it exceeds the corner threshold', () => {
    // Two arcs of radius 150 that meet with a 30 degree change of direction.
    const xs: number[] = []
    const ys: number[] = []
    const arc = (cx: number, cy: number, from: number, to: number) => {
      const steps = Math.round((Math.abs(to - from) * 150))
      for (let i = xs.length === 0 ? 0 : 1; i <= steps; i++) {
        const a = from + ((to - from) * i) / steps
        xs.push(cx + 150 * Math.cos(a))
        ys.push(cy + 150 * Math.sin(a))
      }
    }
    arc(0, 0, -Math.PI / 2, -Math.PI / 6)
    const kinkX = xs[xs.length - 1]
    const kinkY = ys[ys.length - 1]
    // The second arc leaves the kink heading 30 degrees further round than the first arrived.
    const heading = -Math.PI / 6 + Math.PI / 2 + Math.PI / 6
    const cx = kinkX - 150 * Math.cos(heading - Math.PI / 2)
    const cy = kinkY - 150 * Math.sin(heading - Math.PI / 2)
    arc(cx, cy, heading - Math.PI / 2, heading - Math.PI / 2 + Math.PI / 3)

    /** Largest change of direction, in degrees, at any anchor between two segments. */
    const sharpestJoin = (fitted: ReturnType<typeof fitEdge>): number => {
      let worst = 0
      let px = fitted.start.x
      let py = fitted.start.y
      let arriving: [number, number] | null = null
      for (const seg of fitted.segs) {
        const leaving: [number, number] = seg.t === 'C' ? [seg.x1 - px, seg.y1 - py] : [seg.x - px, seg.y - py]
        if (arriving) {
          const cross = arriving[0] * leaving[1] - arriving[1] * leaving[0]
          const dot = arriving[0] * leaving[0] + arriving[1] * leaving[1]
          worst = Math.max(worst, Math.abs((Math.atan2(cross, dot) * 180) / Math.PI))
        }
        arriving = seg.t === 'C' ? [seg.x - seg.x2, seg.y - seg.y2] : [seg.x - px, seg.y - py]
        px = seg.x
        py = seg.y
      }
      return worst
    }

    const points = [Float64Array.from(xs), Float64Array.from(ys)] as const
    const sharp = fitEdge(points[0], points[1], false, { ...DEFAULT_PARAMS, cornerThreshold: 20 })
    expect(sharpestJoin(sharp)).toBeGreaterThan(25)
    expect(sharp.segs.some((seg) => Math.hypot(seg.x - kinkX, seg.y - kinkY) < 0.5)).toBe(true)

    const smooth = fitEdge(points[0], points[1], false, { ...DEFAULT_PARAMS, cornerThreshold: 45 })
    expect(sharpestJoin(smooth)).toBeLessThan(1)
  })
})

describe('denoise', () => {
  it('returns the image untouched at strength zero', () => {
    const image = paint(8, 8, () => RED)
    expect(denoise(image, 0)).toBe(image)
  })

  it('evens out noise in a flat area while keeping a hard edge hard', () => {
    let seed = 3
    const noise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return (seed >>> 24) % 9 - 4
    }
    const image = paint(40, 20, (x) => {
      const base = x < 20 ? 60 : 200
      const v = base + noise()
      return [v, v, v, 255]
    })
    const out = denoise(image, 16)
    const deviation = (img: RasterImage, x0: number, x1: number) => {
      const values: number[] = []
      for (let y = 3; y < 17; y++) for (let x = x0; x < x1; x++) values.push(img.data[(y * 40 + x) * 4])
      const mean = values.reduce((sum, v) => sum + v, 0) / values.length
      return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length)
    }
    expect(deviation(out, 3, 17)).toBeLessThan(deviation(image, 3, 17) / 2.5)
    // Pixels either side of the edge stay near their own level.
    expect(out.data[(10 * 40 + 19) * 4]).toBeLessThan(70)
    expect(out.data[(10 * 40 + 20) * 4]).toBeGreaterThan(190)
  })
})
