/**
 * Which traced shape covers each pixel, and a table describing every shape. This is
 * what a model is shown (as numbered shapes) and what the rebuild works from.
 */
import type { RasterImage, RGBA, VectorDocument } from '../model/document'
import { distance } from './masks'
import { fillMask, strokeMask } from './raster'

export interface ShapeInfo {
  /** Position in `ShapeMap.shapes`; the number a model sees. */
  index: number
  /** Index of the traced shape in the `VectorDocument` this came from. */
  source: number
  /** For a piece cut from another shape, the index of the shape it was cut from. */
  splitFrom?: number
  role: 'artwork' | 'background'
  /** Pixels covered. Zero when the shape is hidden entirely. */
  area: number
  /** Mean colour of the picture over the shape's pixels. */
  color: RGBA
  /** Inclusive pixel bounds: [x0, y0, x1, y1]. */
  bbox: [number, number, number, number]
  /** A pixel deep inside the shape, where a number can be drawn. */
  label: [number, number]
  /** Other shapes sharing an edge, as [index, shared edge length in pixels], longest first. */
  neighbours: [number, number][]
}

export interface ShapeMap {
  width: number
  height: number
  /** Shape index per pixel, row by row; -1 where nothing is drawn. */
  ids: Int32Array
  shapes: ShapeInfo[]
}

/**
 * Rasterises a traced document at one sample per pixel, later shapes over earlier
 * ones, and measures each shape against `image` (the picture that was traced).
 */
export function buildShapeMap(doc: VectorDocument, image: RasterImage): ShapeMap {
  const { width, height } = doc
  if (image.width !== width || image.height !== height) throw new Error('Image and document sizes differ')
  const ids = new Int32Array(width * height).fill(-1)
  const win = { x: 0, y: 0, width, height, scale: 1 }
  const mask = new Uint8Array(width * height)
  doc.shapes.forEach((shape, index) => {
    if (!shape.visible) return
    if (shape.stroke) strokeMask(shape.subpaths, shape.stroke.width, win, mask)
    else fillMask(shape.subpaths, win, mask)
    for (let p = 0; p < mask.length; p++) if (mask[p]) ids[p] = index
  })
  const shapes: ShapeInfo[] = doc.shapes.map((shape, index) => ({
    index,
    source: index,
    role: shape.role,
    area: 0,
    color: { r: 0, g: 0, b: 0, a: 1 },
    bbox: [0, 0, 0, 0],
    label: [0, 0],
    neighbours: [],
  }))
  const map = { width, height, ids, shapes }
  measure(map, image)
  return map
}

/**
 * A shape map from a ready-made grid of shape numbers, measured against `image`.
 * `roles[i]` is the role of shape `i`.
 */
export function shapeMapFromIds(ids: Int32Array, width: number, height: number, roles: ('artwork' | 'background')[], image: RasterImage): ShapeMap {
  if (ids.length !== width * height) throw new Error('The grid does not match the given size')
  const shapes: ShapeInfo[] = roles.map((role, index) => ({ index, source: index, role, area: 0, color: { r: 0, g: 0, b: 0, a: 1 }, bbox: [0, 0, 0, 0], label: [0, 0], neighbours: [] }))
  const map = { width, height, ids, shapes }
  measure(map, image)
  return map
}

export interface SplitOptions {
  /** Shapes smaller than this are left whole. Default 120. */
  minArea?: number
  /** Shapes larger than this are left whole: big fills only shed slivers between lines. Default 3000. */
  maxArea?: number
  /** A piece smaller than this rejoins its neighbour. Default 40. */
  minPiece?: number
}

/**
 * Cuts one-colour shapes where they neck. A trace joins anything of one colour that
 * touches: a pupil and its eyelid line, a toe line and the outline it runs into.
 * Opening each shape by a radius tied to its own thickness separates thick cores from
 * thin or small attachments. The largest piece keeps the shape's number; the others
 * are appended. Returns how many pieces were added.
 */
export function splitAtNecks(map: ShapeMap, image: RasterImage, options: SplitOptions = {}): number {
  const minArea = options.minArea ?? 120
  const maxArea = options.maxArea ?? 3000
  const minPiece = options.minPiece ?? 40
  const W = map.width
  let added = 0
  for (const shape of map.shapes.slice()) {
    if (shape.role !== 'artwork' || shape.area < minArea || shape.area > maxArea) continue
    // Work in the shape's own box, with a one-pixel margin.
    const [bx0, by0, bx1, by1] = shape.bbox
    const w = bx1 - bx0 + 3
    const h = by1 - by0 + 3
    const grid = { width: w, height: h }
    const m = new Uint8Array(w * h)
    for (let y = by0; y <= by1; y++) {
      for (let x = bx0; x <= bx1; x++) if (map.ids[y * W + x] === shape.index) m[(y - by0 + 1) * w + x - bx0 + 1] = 1
    }
    const depth = distance(m, grid)
    let deepest = 0
    for (let p = 0; p < m.length; p++) deepest = Math.max(deepest, depth[p])
    const radius = Math.min(4.5, Math.max(2.5, 0.45 * deepest))
    // Thin everywhere: a line. Left whole.
    if (deepest <= radius + 0.5) continue
    const core = new Uint8Array(m.length)
    const notCore = new Uint8Array(m.length)
    for (let p = 0; p < m.length; p++) {
      core[p] = m[p] && depth[p] > radius ? 1 : 0
      notCore[p] = core[p] ? 0 : 1
    }
    const fromCore = distance(notCore, grid, false)
    const opened = new Uint8Array(m.length)
    for (let p = 0; p < m.length; p++) opened[p] = m[p] && fromCore[p] <= radius + 0.5 ? 1 : 0

    // Pieces: connected parts of the opened shape, then connected parts of what opening removed.
    const piece = new Int32Array(m.length).fill(-1)
    const sizes: number[] = []
    for (const inOpened of [true, false]) {
      for (let start = 0; start < m.length; start++) {
        if (!m[start] || piece[start] >= 0 || Boolean(opened[start]) !== inOpened) continue
        const id = sizes.length
        const queue = [start]
        piece[start] = id
        let size = 0
        while (queue.length) {
          const p = queue.pop()!
          size++
          const x = p % w
          for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
            if (q < 0 || q >= m.length || piece[q] >= 0 || !m[q] || Boolean(opened[q]) !== inOpened) continue
            piece[q] = id
            queue.push(q)
          }
        }
        sizes.push(size)
      }
    }
    const big = sizes.map((size) => size >= minPiece)
    if (big.filter(Boolean).length < 2) continue
    // Small pieces rejoin the large piece they share most edge with.
    for (let pass = 0; pass < 3; pass++) {
      for (let id = 0; id < sizes.length; id++) {
        if (big[id] || sizes[id] === 0) continue
        const shared = new Map<number, number>()
        for (let p = 0; p < m.length; p++) {
          if (piece[p] !== id) continue
          const x = p % w
          for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
            if (q >= 0 && q < m.length && piece[q] >= 0 && piece[q] !== id && big[piece[q]]) shared.set(piece[q], (shared.get(piece[q]) ?? 0) + 1)
          }
        }
        const best = [...shared].sort((a, b) => b[1] - a[1])[0]
        if (!best) continue
        for (let p = 0; p < m.length; p++) if (piece[p] === id) piece[p] = best[0]
        sizes[best[0]] += sizes[id]
        sizes[id] = 0
      }
    }
    const kept = sizes.map((size, id) => (size > 0 && big[id] ? id : -1)).filter((id) => id >= 0)
    kept.sort((a, b) => sizes[b] - sizes[a])
    for (const id of kept.slice(1)) {
      const index = map.shapes.length
      map.shapes.push({ ...shape, index, splitFrom: shape.index, neighbours: [] })
      added++
      for (let p = 0; p < m.length; p++) {
        if (piece[p] !== id) continue
        const x = p % w
        map.ids[(by0 + (p - x) / w - 1) * W + bx0 + x - 1] = index
      }
    }
  }
  added += splitNetworks(map, maxArea, minPiece)
  if (added) measure(map, image)
  return added
}

/**
 * Cuts the solid areas out of a large shape that is mostly lines. Where a drawing's
 * outlines are the same colour as some of its fills (black outlines, black trousers),
 * the trace returns them as one shape: a web of lines with solid areas hanging off
 * it. Opening the shape by a radius well under its thickest part removes the lines;
 * if that is a real share of the shape, each solid area left becomes a shape of its
 * own and the web of lines keeps the original number.
 */
function splitNetworks(map: ShapeMap, minArea: number, minPiece: number): number {
  const W = map.width
  let added = 0
  for (const shape of map.shapes.slice()) {
    if (shape.role !== 'artwork' || shape.area <= minArea) continue
    const [bx0, by0, bx1, by1] = shape.bbox
    const w = bx1 - bx0 + 3
    const h = by1 - by0 + 3
    const grid = { width: w, height: h }
    const m = new Uint8Array(w * h)
    for (let y = by0; y <= by1; y++) {
      for (let x = bx0; x <= bx1; x++) if (map.ids[y * W + x] === shape.index) m[(y - by0 + 1) * w + x - bx0 + 1] = 1
    }
    const depth = distance(m, grid)
    let deepest = 0
    for (let p = 0; p < m.length; p++) deepest = Math.max(deepest, depth[p])
    // Open by a radius well under the thickest part. A solid fill loses little; a web of
    // lines with areas on it loses the lines.
    const radius = Math.min(Math.max(8, 0.012 * Math.hypot(map.width, map.height)), Math.max(2.5, 0.12 * deepest))
    const core = new Uint8Array(m.length)
    const notCore = new Uint8Array(m.length)
    for (let p = 0; p < m.length; p++) {
      core[p] = m[p] && depth[p] > radius ? 1 : 0
      notCore[p] = core[p] ? 0 : 1
    }
    const fromCore = distance(notCore, grid, false)
    // Each solid area, grown back to its edge, becomes a shape of its own.
    const piece = new Int32Array(m.length).fill(-1)
    const sizes: number[] = []
    for (let start = 0; start < m.length; start++) {
      if (!m[start] || piece[start] >= 0 || fromCore[start] > radius + 0.5) continue
      const id = sizes.length
      const queue = [start]
      piece[start] = id
      let size = 0
      while (queue.length) {
        const p = queue.pop()!
        size++
        const x = p % w
        for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
          if (q < 0 || q >= m.length || piece[q] >= 0 || !m[q] || fromCore[q] > radius + 0.5) continue
          piece[q] = id
          queue.push(q)
        }
      }
      sizes.push(size)
    }
    let opened = 0
    for (let p = 0; p < m.length; p++) if (piece[p] >= 0) opened++
    const lines = 1 - opened / shape.area
    // Only a shape that is lines to a real extent, and not lines alone, is a web with areas on it.
    if (lines < 0.15 || opened === 0) continue
    // Small thickenings (a corner, a line end) are not areas.
    const least = Math.max(minPiece * 4, Math.PI * radius * radius * 3)
    for (let id = 0; id < sizes.length; id++) {
      if (sizes[id] < least) continue
      const index = map.shapes.length
      map.shapes.push({ ...shape, index, splitFrom: shape.index, neighbours: [] })
      added++
      for (let p = 0; p < m.length; p++) {
        if (piece[p] !== id) continue
        const x = p % w
        map.ids[(by0 + (p - x) / w - 1) * W + bx0 + x - 1] = index
      }
    }
  }
  return added
}

/** Recomputes area, colour, bounds, label point and neighbours of every shape from the id map. */
function measure(map: ShapeMap, image: RasterImage): void {
  const { width: W, height: H, ids, shapes } = map
  const sums = shapes.map(() => ({ area: 0, r: 0, g: 0, b: 0, x0: W, y0: H, x1: 0, y1: 0, depth: 0, lx: 0, ly: 0, edges: new Map<number, number>() }))
  // Distance to the nearest pixel of another shape, for the label point.
  const d = new Float32Array(W * H)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x
      const i = ids[p]
      if (x === 0 || y === 0 || ids[p - 1] !== i || ids[p - W] !== i) d[p] = 1
      else d[p] = Math.min(d[p - 1] + 1, d[p - W] + 1, d[p - W - 1] + 1.4, x + 1 < W ? d[p - W + 1] + 1.4 : 1e9)
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const p = y * W + x
      const i = ids[p]
      if (x === W - 1 || y === H - 1 || ids[p + 1] !== i || ids[p + W] !== i) d[p] = 1
      else d[p] = Math.min(d[p], d[p + 1] + 1, d[p + W] + 1, d[p + W + 1] + 1.4, x > 0 ? d[p + W - 1] + 1.4 : 1e9)
      if (i < 0) continue
      const s = sums[i]
      s.area++
      s.r += image.data[p * 4]
      s.g += image.data[p * 4 + 1]
      s.b += image.data[p * 4 + 2]
      s.x0 = Math.min(s.x0, x)
      s.x1 = Math.max(s.x1, x)
      s.y0 = Math.min(s.y0, y)
      s.y1 = Math.max(s.y1, y)
      if (d[p] > s.depth) {
        s.depth = d[p]
        s.lx = x
        s.ly = y
      }
      for (const q of [x + 1 < W ? p + 1 : -1, y + 1 < H ? p + W : -1]) {
        if (q < 0) continue
        const j = ids[q]
        if (j < 0 || j === i) continue
        s.edges.set(j, (s.edges.get(j) ?? 0) + 1)
        sums[j].edges.set(i, (sums[j].edges.get(i) ?? 0) + 1)
      }
    }
  }
  shapes.forEach((shape, i) => {
    const s = sums[i]
    shape.area = s.area
    if (s.area) {
      shape.color = { r: s.r / s.area, g: s.g / s.area, b: s.b / s.area, a: 1 }
      shape.bbox = [s.x0, s.y0, s.x1, s.y1]
      shape.label = [s.lx, s.ly]
    }
    shape.neighbours = [...s.edges].sort((a, b) => b[1] - a[1])
  })
}
