import { describe, expect, it } from 'vitest'
import { buildShapeMap, fitToPicture, rebuildStats, serializeRebuild, shapeMapFromIds, splitAtNecks, type RasterImage, type RebuildDocument, type Subpath, type VectorDocument } from '../../src/engine'
import { area, close, components, convexHull, dilate, distance, erode, fillHoles, thin } from '../../src/engine/rebuild/masks'
import { ellipsePath, fillMask, strokeMask } from '../../src/engine/rebuild/raster'

type Rgb = [number, number, number]

function paint(width: number, height: number, colorAt: (x: number, y: number) => Rgb): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...colorAt(x, y), 255], (y * width + x) * 4)
  return { width, height, data }
}

/** A mask written out by hand: `#` is set. */
function mask(rows: string[]): { m: Uint8Array; grid: { width: number; height: number } } {
  return { m: Uint8Array.from(rows.join(''), (c) => (c === '#' ? 1 : 0)), grid: { width: rows[0].length, height: rows.length } }
}

function rect(x0: number, y0: number, x1: number, y1: number): Subpath {
  return { start: { x: x0, y: y0 }, segs: [{ t: 'L', x: x1, y: y0 }, { t: 'L', x: x1, y: y1 }, { t: 'L', x: x0, y: y1 }, { t: 'L', x: x0, y: y0 }] }
}

const RED = { r: 220, g: 30, b: 30, a: 1 }
const BLACK = { r: 0, g: 0, b: 0, a: 1 }

describe('masks', () => {
  const { m, grid } = mask(['.......', '.#####.', '.#####.', '.#####.', '.#####.', '.#####.', '.......'])

  it('measures distance from the edge inwards', () => {
    const d = distance(m, grid)
    expect(d[1 * 7 + 1]).toBe(1)
    expect(d[3 * 7 + 3]).toBe(3)
    expect(d[0]).toBe(0)
  })

  it('erodes and dilates by a radius, and closing restores a solid shape', () => {
    expect(area(erode(m, grid, 1))).toBe(9)
    expect(area(dilate(m, grid, 1))).toBe(49)
    expect(area(close(m, grid, 1))).toBe(25)
  })

  it('finds connected pieces, largest first', () => {
    const two = mask(['##....', '##....', '......', '...###', '...###', '...###'])
    const pieces = components(two.m, two.grid)
    expect(pieces.map(area)).toEqual([9, 4])
    expect(components(two.m, two.grid, 5)).toHaveLength(1)
  })

  it('fills enclosed holes and builds a convex hull', () => {
    const ring = mask(['.....', '.###.', '.#.#.', '.###.', '.....'])
    expect(area(fillHoles(ring.m, ring.grid))).toBe(9)
    const corner = mask(['#....', '#....', '#....', '#....', '#####'])
    // The hull of an L is the triangle under its diagonal.
    expect(area(convexHull(corner.m, corner.grid))).toBe(15)
  })

  it('thins a bar to a line one pixel wide', () => {
    const bar = mask(['..........', '.########.', '.########.', '.########.', '..........'])
    const line = thin(bar.m, bar.grid)
    expect(area(line)).toBeGreaterThanOrEqual(5)
    expect(area(line)).toBeLessThanOrEqual(8)
    for (let x = 0; x < 10; x++) expect(line[1 * 10 + x] + line[2 * 10 + x] + line[3 * 10 + x]).toBeLessThanOrEqual(1)
  })
})

describe('raster', () => {
  it('fills a rectangle exactly and an ellipse to within a few pixels of its area', () => {
    const win = { x: 0, y: 0, width: 40, height: 40, scale: 1 }
    const out = new Uint8Array(1600)
    fillMask([rect(5, 5, 25, 15)], win, out)
    expect(area(out)).toBe(200)
    fillMask([ellipsePath(20, 20, 12, 8, 30)], win, out)
    expect(Math.abs(area(out) - Math.PI * 12 * 8)).toBeLessThan(8)
  })

  it('draws a stroke of the given width with round ends', () => {
    const win = { x: 0, y: 0, width: 60, height: 20, scale: 2 }
    const out = new Uint8Array(1200)
    strokeMask([{ start: { x: 5, y: 5 }, segs: [{ t: 'L', x: 25, y: 5 }], closed: false }], 4, win, out)
    // 20 long, 4 wide, plus two half discs of radius 2; four samples per pixel.
    const expected = (20 * 4 + Math.PI * 4) * 4
    expect(Math.abs(area(out) - expected)).toBeLessThan(expected * 0.05)
  })
})

describe('shape map', () => {
  const shape = (id: string, subpaths: Subpath[], role: 'artwork' | 'background' = 'artwork') => ({ id, fill: { kind: 'flat' as const, color: RED }, subpaths, role, visible: true, approximated: false, fitError: { max: 0, rms: 0 } })

  it('gives each pixel its topmost shape and lists neighbours by shared edge', () => {
    const doc: VectorDocument = { width: 20, height: 10, gradients: [], shapes: [shape('bg', [rect(0, 0, 20, 10)], 'background'), shape('a', [rect(2, 2, 10, 8)]), shape('b', [rect(10, 2, 16, 8)])] }
    const image = paint(20, 10, (x) => (x < 10 ? [200, 0, 0] : [0, 0, 200]))
    const map = buildShapeMap(doc, image)
    expect(map.ids[5 * 20 + 5]).toBe(1)
    expect(map.ids[5 * 20 + 12]).toBe(2)
    expect(map.ids[0]).toBe(0)
    expect(map.shapes[1].area).toBe(48)
    expect(map.shapes[1].color.r).toBe(200)
    expect(map.shapes[1].neighbours.find(([j]) => j === 2)?.[1]).toBe(6)
    const [lx, ly] = map.shapes[2].label
    expect(map.ids[ly * 20 + lx]).toBe(2)
  })

  it('cuts a blob from the thin tail attached to it and leaves a plain line whole', () => {
    // A 20 by 20 block with a tail 3 wide and 30 long, and a separate thin line.
    const blob: Subpath = { start: { x: 5, y: 5 }, segs: [{ t: 'L', x: 25, y: 5 }, { t: 'L', x: 25, y: 13 }, { t: 'L', x: 55, y: 13 }, { t: 'L', x: 55, y: 16 }, { t: 'L', x: 25, y: 16 }, { t: 'L', x: 25, y: 25 }, { t: 'L', x: 5, y: 25 }, { t: 'L', x: 5, y: 5 }] }
    const doc: VectorDocument = { width: 60, height: 40, gradients: [], shapes: [shape('bg', [rect(0, 0, 60, 40)], 'background'), shape('blob', [blob]), shape('line', [rect(5, 32, 55, 35)])] }
    const image = paint(60, 40, () => [0, 0, 0])
    const map = buildShapeMap(doc, image)
    expect(splitAtNecks(map, image)).toBe(1)
    const tail = map.shapes[3]
    expect(tail.splitFrom).toBe(1)
    expect(tail.area).toBeGreaterThan(70)
    expect(tail.area).toBeLessThanOrEqual(90)
    expect(map.shapes[1].area + tail.area).toBe(400 + 90)
    expect(map.shapes[2].area).toBe(150)
  })
})

describe('a web of lines with solid areas on it', () => {
  it('has its solid areas cut out as shapes of their own, and a plain solid shape is left alone', () => {
    // Black outlines 6 wide round a 200 by 150 box, with a solid black block 80 by 70 in one corner:
    // what a trace returns when outlines and a fill share a colour.
    const W = 260
    const H = 200
    const inWeb = (x: number, y: number) => {
      const inBox = x >= 30 && x < 230 && y >= 25 && y < 175
      const onLine = inBox && (x < 36 || x >= 224 || y < 31 || y >= 169 || (x >= 127 && x < 133))
      return onLine || (x >= 36 && x < 116 && y >= 99 && y < 169)
    }
    const ids = new Int32Array(W * H)
    const data = new Uint8ClampedArray(W * H * 4).fill(255)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        // 0 background, 1 the black web, 2 a plain solid square elsewhere.
        const id = inWeb(x, y) ? 1 : x >= 140 && x < 215 && y >= 40 && y < 160 ? 2 : 0
        ids[y * W + x] = id
        if (id) data.set(id === 1 ? [0, 0, 0] : [200, 40, 40], (y * W + x) * 4)
      }
    }
    const image: RasterImage = { width: W, height: H, data }
    const map = shapeMapFromIds(ids, W, H, ['background', 'artwork', 'artwork'], image)
    const before = map.shapes[1].area
    expect(splitAtNecks(map, image)).toBe(1)
    const block = map.shapes[3]
    expect(block.splitFrom).toBe(1)
    // The block is 80 by 70, and takes with it the stretch of line along its two outer sides.
    expect(block.area).toBeGreaterThanOrEqual(80 * 70)
    expect(block.area).toBeLessThanOrEqual(86 * 76 + 100)
    expect(map.shapes[1].area + block.area).toBe(before)
    // The web keeps its number and is now lines only; the solid square was not touched.
    expect(map.shapes[2].area).toBe(75 * 120)
    expect(map.ids[(134 * W + 70)]).toBe(3)
    expect(map.ids[(27 * W + 100)]).toBe(1)
  })
})

describe('fit to picture', () => {
  // A red disc of radius 20 at (50, 45) with a black outline 4 wide, on white.
  const image = paint(100, 90, (x, y) => {
    const r = Math.hypot(x + 0.5 - 50, y + 0.5 - 45)
    return r <= 18 ? [220, 30, 30] : r <= 22 ? [0, 0, 0] : [255, 255, 255]
  })
  const disc = (cx: number, cy: number, r: number): RebuildDocument => {
    const path = { kind: 'path' as const, subpaths: [ellipsePath(cx, cy, r, r, 0)] }
    return {
      width: 100,
      height: 90,
      groups: [{ id: 'g', elements: [
        { id: 'disc_fill', role: 'fill', of: null, color: RED, geometry: path },
        { id: 'disc_outline', role: 'outline', of: 'disc_fill', color: BLACK, stroke: { width: 4 }, geometry: path, shares: 'disc_fill' },
      ] }],
    }
  }
  const centre = (sp: Subpath) => ({ x: sp.segs.reduce((a, s) => a + s.x, 0) / sp.segs.length, y: sp.segs.reduce((a, s) => a + s.y, 0) / sp.segs.length })

  it('moves a misplaced path onto the picture, keeping a fill and its outline on one path', () => {
    const { doc, report } = fitToPicture(disc(54, 42, 18), image, { simplify: false })
    expect(report.differenceAfter).toBeLessThan(report.differenceBefore * 0.4)
    const [fill, outline] = doc.groups[0].elements
    if (fill.geometry.kind !== 'path' || outline.geometry.kind !== 'path') throw new Error('expected paths')
    expect(outline.geometry.subpaths).toEqual(fill.geometry.subpaths)
    const c = centre(fill.geometry.subpaths[0])
    expect(Math.hypot(c.x - 50, c.y - 45)).toBeLessThan(1.5)
  })

  it('drops anchors the picture does not need', () => {
    // The same circle drawn with eight anchors instead of four.
    const eight: Subpath = { start: { x: 70, y: 45 }, segs: [] }
    for (let k = 1; k <= 8; k++) {
      const a0 = ((k - 1) * Math.PI) / 4
      const a1 = (k * Math.PI) / 4
      const h = (4 / 3) * Math.tan(Math.PI / 16) * 20
      eight.segs.push({ t: 'C', x1: 50 + 20 * Math.cos(a0) - h * Math.sin(a0), y1: 45 + 20 * Math.sin(a0) + h * Math.cos(a0), x2: 50 + 20 * Math.cos(a1) + h * Math.sin(a1), y2: 45 + 20 * Math.sin(a1) - h * Math.cos(a1), x: 50 + 20 * Math.cos(a1), y: 45 + 20 * Math.sin(a1) })
    }
    const source = disc(50, 45, 20)
    for (const element of source.groups[0].elements) element.geometry = { kind: 'path', subpaths: [eight] }
    const { doc, report } = fitToPicture(source, image)
    expect(report.anchorsBefore).toBe(8)
    expect(report.anchorsAfter).toBeLessThan(8)
    expect(report.anchorsAfter).toBeGreaterThanOrEqual(4)
    expect(report.differenceAfter).toBeLessThan(report.differenceBefore * 1.2 + 1)
    expect(rebuildStats(doc).anchors).toBe(report.anchorsAfter)
  })

  it('draws an expected ellipse as an ellipse, on both the fill and its outline', () => {
    const { doc, report } = fitToPicture(disc(53, 44, 17), image, { forms: new Map([['disc_fill', 'ellipse']]) })
    expect(report.ellipses).toEqual(['disc_fill'])
    const [fill, outline] = doc.groups[0].elements
    if (fill.geometry.kind !== 'ellipse') throw new Error('expected an ellipse')
    expect(outline.geometry).toEqual(fill.geometry)
    expect(Math.hypot(fill.geometry.cx - 50, fill.geometry.cy - 45)).toBeLessThan(1)
    expect(Math.abs(fill.geometry.rx - 20)).toBeLessThan(1.5)
    expect(Math.abs(fill.geometry.ry - 20)).toBeLessThan(1.5)
  })

  it('refuses an ellipse where the picture is not one', () => {
    const square = paint(100, 90, (x, y) => (x >= 20 && x < 80 && y >= 30 && y < 60 ? [220, 30, 30] : [255, 255, 255]))
    const source: RebuildDocument = { width: 100, height: 90, groups: [{ id: 'g', elements: [{ id: 'bar_fill', role: 'fill', of: null, color: RED, geometry: { kind: 'path', subpaths: [rect(20, 30, 80, 60)] } }] }] }
    const { doc, report } = fitToPicture(source, square, { forms: new Map([['bar_fill', 'ellipse']]) })
    expect(report.ellipsesRejected).toEqual(['bar_fill'])
    expect(doc.groups[0].elements[0].geometry.kind).toBe('path')
  })

  it('leaves the source document untouched', () => {
    const source = disc(54, 42, 18)
    const copy = JSON.stringify(source)
    fitToPicture(source, image, { simplify: false })
    expect(JSON.stringify(source)).toBe(copy)
  })
})

describe('serialize', () => {
  it('writes groups, named paths and ellipses, with strokes unfilled', () => {
    const doc: RebuildDocument = {
      width: 100,
      height: 80,
      groups: [{ id: 'head', elements: [
        { id: 'face_fill', role: 'fill', of: null, color: RED, geometry: { kind: 'path', subpaths: [rect(10, 10, 50, 40)] } },
        { id: 'pupil left', role: 'fill', of: null, color: BLACK, geometry: { kind: 'ellipse', cx: 30, cy: 25, rx: 5, ry: 4, rotation: 15 } },
        { id: 'mouth', role: 'line', of: 'face_fill', color: BLACK, stroke: { width: 3 }, geometry: { kind: 'path', subpaths: [{ start: { x: 20, y: 35 }, segs: [{ t: 'L', x: 40, y: 35 }], closed: false }] } },
      ] }],
    }
    const svg = serializeRebuild(doc)
    expect(svg).toContain('<g id="head">')
    expect(svg).toContain('<path id="face_fill" fill="#dc1e1e" d="M10 10L50 10L50 40L10 40Z"/>')
    expect(svg).toContain('<ellipse id="pupil_left" fill="#000000" cx="30" cy="25" rx="5" ry="4" transform="rotate(15 30 25)"/>')
    expect(svg).toContain('<path id="mouth" fill="none" stroke="#000000" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M20 35L40 35"/>')
    expect(rebuildStats(doc)).toEqual({ elements: 3, anchors: 4 + 4 + 2, strokes: 1, ellipses: 1 })
  })
})
