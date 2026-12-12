import { srgbToOklab } from '../metrics/oklab'
import type { RasterImage, Subpath } from '../model/document'
import type { Params } from '../params'
import { fillColorAt, type Color4, type FillModel } from './fills'
import { fitEdge } from './fitEdge'
import { regroup } from './regroup'
import type { Segmentation } from './segment'

export interface ExtractedStroke {
  color: Color4
  /** Stroke width in pixels. */
  width: number
  subpaths: Subpath[]
  fitError: { max: number; rms: number }
}

export interface StrokeExtraction {
  strokes: ExtractedStroke[]
  /** Fills for the regions that remain in `seg`. */
  fills: FillModel[]
  /** 1 for every pixel that belonged to a region now drawn as a stroke. */
  covered: Uint8Array
}

/** A region must be at least this many widths long to be a line. */
const MIN_LENGTH_IN_WIDTHS = 3
/** Share of a line's width measurements that must lie within WIDTH_SPREAD of the median. */
const UNIFORM_SHARE = 0.6
const WIDTH_SPREAD = 0.35
/** A centre point is trusted only if the width measured with it is this close to the line's. */
const TRUSTED_SPREAD = 0.2
/** Turning, in radians, across a few widths of skeleton that marks a sharp bend. */
const BEND = (30 * Math.PI) / 180
/** How far, in premultiplied sRGB (0 to 1), a colour may sit from the line between a background and an ink and still count as that ink diluted. */
const DILUTION_DISTANCE = 0.06

/**
 * Turns thin regions of even width into strokes along their centrelines.
 *
 * A filled outline of a line needs anchors down both sides and around both ends. A
 * stroke needs them down the middle only, and its width stays editable as one
 * number. For each flat region narrow enough to be a candidate:
 *
 * 1. The region is thinned to a one-pixel skeleton, which is traced into paths
 *    between its ends and junctions. Short spurs left by thinning are pruned.
 * 2. At each skeleton pixel the line's cross-section is read from the image: the
 *    coverage the line has in each pixel across it sums to its width, and their
 *    centroid is its centre, to a fraction of a pixel.
 * 3. If the widths are even enough and the region is long enough, the centre
 *    points are fitted with lines and curves, exactly as a boundary would be.
 *
 * The pixels of each region that became a stroke are then handed to the
 * neighbouring regions, so that the fills run on underneath the line, and
 * neighbours of the same colour that the line had separated are merged.
 *
 * Mutates `seg`.
 */
export function extractStrokes(image: RasterImage, seg: Segmentation, fills: FillModel[], params: Params): StrokeExtraction {
  const { width: w, height: h, labels, regions } = seg
  const n = w * h
  const covered = new Uint8Array(n)
  const strokes: ExtractedStroke[] = []
  if (params.strokeWidth <= 0) return { strokes, fills, covered }

  fills = mergeDilutedLines(seg, fills, params)
  const { boundary, x0, y0, x1, y1 } = measureRegions(seg)
  const count = regions.length

  const accepted: number[] = []
  for (const region of regions) {
    const id = region.id
    const fill = fills[id]
    if (region.transparent || fill.kind !== 'flat' || fill.color[3] < 254.5 || region.area < 6 || boundary[id] === 0) continue
    // A line of width t and length L has area tL and about 2L boundary pixels.
    const roughWidth = (2 * region.area) / boundary[id]
    if (roughWidth > params.strokeWidth * 1.25 || region.area > n / 2) continue
    const stroke = traceRegion(image, seg, fills, params, id, x0[id], y0[id], x1[id], y1[id], roughWidth)
    if (!stroke) continue
    strokes.push(stroke)
    accepted.push(id)
  }
  if (accepted.length === 0) return { strokes, fills, covered }

  // Hand each stroke's pixels to the nearest remaining region, layer by layer.
  const isStroke = new Uint8Array(count)
  for (const id of accepted) isStroke[id] = 1
  let frontier: number[] = []
  for (let p = 0; p < n; p++) {
    if (isStroke[labels[p]]) {
      covered[p] = 1
      labels[p] = -1
    }
  }
  const adopt = (p: number, x: number, y: number): number => {
    if (x > 0 && labels[p - 1] >= 0) return labels[p - 1]
    if (x + 1 < w && labels[p + 1] >= 0) return labels[p + 1]
    if (y > 0 && labels[p - w] >= 0) return labels[p - w]
    if (y + 1 < h && labels[p + w] >= 0) return labels[p + w]
    return -1
  }
  for (let p = 0; p < n; p++) if (labels[p] < 0) frontier.push(p)
  while (frontier.length > 0) {
    const decided: number[] = []
    const rest: number[] = []
    for (const p of frontier) {
      const x = p % w
      const label = adopt(p, x, (p - x) / w)
      if (label >= 0) decided.push(p, label)
      else rest.push(p)
    }
    if (decided.length === 0) {
      // Nothing but strokes anywhere: give the remainder to region 0 so the map stays whole.
      for (const p of rest) labels[p] = accepted[0]
      break
    }
    for (let i = 0; i < decided.length; i += 2) labels[decided[i]] = decided[i + 1]
    frontier = rest
  }

  // Regions the line had kept apart may now touch. Merge those of the same flat colour.
  const group = regions.map((_, id) => id)
  const find = (i: number): number => {
    while (group[i] !== i) {
      group[i] = group[group[i]]
      i = group[i]
    }
    return i
  }
  const lab = new Float32Array(6)
  const alike = (a: number, b: number): boolean => {
    const fa = fills[a]
    const fb = fills[b]
    if (fa.kind !== 'flat' || fb.kind !== 'flat' || Math.abs(fa.color[3] - fb.color[3]) > 1) return false
    srgbToOklab(clampByte(fa.color[0]), clampByte(fa.color[1]), clampByte(fa.color[2]), lab, 0)
    srgbToOklab(clampByte(fb.color[0]), clampByte(fb.color[1]), clampByte(fb.color[2]), lab, 3)
    return Math.hypot(lab[0] - lab[3], lab[1] - lab[4], lab[2] - lab[5]) * 100 < params.regionMerging
  }
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      if (!covered[p]) continue
      const l = labels[p]
      for (const q of [x > 0 ? p - 1 : -1, x + 1 < w ? p + 1 : -1, y > 0 ? p - w : -1, y + 1 < h ? p + w : -1]) {
        if (q < 0 || labels[q] === l) continue
        const a = find(l)
        const b = find(labels[q])
        if (a !== b && alike(a, b)) group[b] = a
      }
    }
  }
  return { strokes, fills: regroup(seg, fills, find), covered }
}

/** Boundary length and bounding box of every region, in one pass. */
function measureRegions(seg: Segmentation) {
  const { width: w, height: h, labels, regions } = seg
  const count = regions.length
  const boundary = new Int32Array(count)
  const x0 = new Int32Array(count).fill(w)
  const y0 = new Int32Array(count).fill(h)
  const x1 = new Int32Array(count).fill(-1)
  const y1 = new Int32Array(count).fill(-1)
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const l = labels[p]
      if (x < x0[l]) x0[l] = x
      if (x > x1[l]) x1[l] = x
      if (y < y0[l]) y0[l] = y
      if (y > y1[l]) y1[l] = y
      if ((x > 0 && labels[p - 1] !== l) || (x + 1 < w && labels[p + 1] !== l) || (y > 0 && labels[p - w] !== l) || (y + 1 < h && labels[p + w] !== l)) {
        boundary[l]++
      }
    }
  }
  return { boundary, x0, y0, x1, y1 }
}

/**
 * Joins pieces of one thin line that segmentation told apart by colour.
 *
 * A line a pixel or two wide has few pixels it covers completely, so the colour
 * found for it is its ink diluted by the background, and by a different amount
 * wherever its position against the pixel grid changes: darker along a stretch
 * that lines up with the grid, paler along a diagonal. Segmentation sees those as
 * different colours and cuts the line into pieces.
 *
 * Two thin regions that touch are joined when the paler colour lies on the line
 * between their shared background and the darker colour, which is what dilution
 * means. The joined region takes the darker colour, the one nearer the ink.
 */
function mergeDilutedLines(seg: Segmentation, fills: FillModel[], params: Params): FillModel[] {
  const { width: w, height: h, labels, regions } = seg
  const { boundary } = measureRegions(seg)
  const thin = regions.map((region) => {
    const fill = fills[region.id]
    return !region.transparent && fill.kind === 'flat' && boundary[region.id] > 0 && (2 * region.area) / boundary[region.id] <= params.strokeWidth * 1.25
  })
  // Who touches whom.
  const neighbours: Set<number>[] = regions.map(() => new Set())
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const l = labels[p]
      if (x + 1 < w && labels[p + 1] !== l) {
        neighbours[l].add(labels[p + 1])
        neighbours[labels[p + 1]].add(l)
      }
      if (y + 1 < h && labels[p + w] !== l) {
        neighbours[l].add(labels[p + w])
        neighbours[labels[p + w]].add(l)
      }
    }
  }
  const premultiplied = (id: number): number[] => {
    const c = (fills[id] as Extract<FillModel, { kind: 'flat' }>).color
    const alpha = c[3] / 255
    return [(c[0] / 255) * alpha, (c[1] / 255) * alpha, (c[2] / 255) * alpha, alpha]
  }
  const group = regions.map((_, id) => id)
  const find = (i: number): number => {
    while (group[i] !== i) {
      group[i] = group[group[i]]
      i = group[i]
    }
    return i
  }
  // The colour each group will take: that of its member furthest from the background.
  const ink = regions.map((region) => region.id)
  let merged = false
  for (const region of regions) {
    const a = region.id
    if (!thin[a]) continue
    for (const b of neighbours[a]) {
      if (b <= a || !thin[b] || find(a) === find(b)) continue
      // A background both pieces lie against: the largest region that touches both and is not itself thin.
      let background = -1
      for (const c of neighbours[a]) {
        if (!thin[c] && fills[c].kind === 'flat' && neighbours[b].has(c) && (background < 0 || regions[c].area > regions[background].area)) background = c
      }
      if (background < 0) continue
      const ground = premultiplied(background)
      const ca = premultiplied(ink[find(a)])
      const cb = premultiplied(ink[find(b)])
      const far = (c: number[]) => Math.hypot(...c.map((v, k) => v - ground[k]))
      const [dark, pale, darkId] = far(ca) >= far(cb) ? [ca, cb, ink[find(a)]] : [cb, ca, ink[find(b)]]
      // Distance of the paler colour from the segment between background and the darker.
      let dot = 0
      let len2 = 0
      for (let k = 0; k < 4; k++) {
        dot += (pale[k] - ground[k]) * (dark[k] - ground[k])
        len2 += (dark[k] - ground[k]) ** 2
      }
      if (len2 < 1e-6) continue
      const t = Math.min(1, Math.max(0, dot / len2))
      const off = Math.hypot(...pale.map((v, k) => v - (ground[k] + t * (dark[k] - ground[k]))))
      // It must be a real dilution of that ink, not merely a colour near the background.
      if (off > DILUTION_DISTANCE || t < 0.25) continue
      const root = find(a)
      group[find(b)] = root
      ink[root] = darkId
      merged = true
    }
  }
  if (!merged) return fills
  return regroup(seg, fills, find, (root) => {
    const from = ink[root]
    if (from === root) return null
    return { fill: fills[from], record: { ...regions[root], color: regions[from].color, mean: regions[from].mean } }
  })
}

function clampByte(v: number): number {
  return Math.min(255, Math.max(0, Math.round(v)))
}

interface Polyline {
  /** Pixel coordinates (integers) of each point; node points may be fractional. */
  xs: number[]
  ys: number[]
  closed: boolean
  /** Ids of the nodes at each end, or -1. */
  a: number
  b: number
  /** Whether each end is a free end of the line, as opposed to a junction shared with other lines. */
  freeA: boolean
  freeB: boolean
}

/** Returns the stroke for one region, or null if the region is not an even line. */
function traceRegion(
  image: RasterImage,
  seg: Segmentation,
  fills: FillModel[],
  params: Params,
  id: number,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  roughWidth: number,
): ExtractedStroke | null {
  const { width: w, labels } = seg
  // Local mask with a one-pixel empty border.
  const W = bx1 - bx0 + 3
  const H = by1 - by0 + 3
  const mask = new Uint8Array(W * H)
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      if (labels[y * w + x] === id) mask[(y - by0 + 1) * W + (x - bx0 + 1)] = 1
    }
  }
  thin(mask, W, H)
  const polylines = tracePolylines(mask, W, H, Math.max(3, roughWidth * 1.5))
  if (polylines.length === 0) return null

  // Read centre and width at each skeleton pixel away from the ends.
  const skip = Math.ceil(roughWidth) + 1
  const widths: number[] = []
  let length = 0
  // Per line: its points, the width measured at each (NaN where not measured), and its end nodes.
  const refined: { xs: number[]; ys: number[]; ws: number[]; closed: boolean; a: number; b: number; freeA: boolean; freeB: boolean }[] = []
  for (const line of polylines) {
    const count = line.xs.length
    const xs: number[] = []
    const ys: number[] = []
    const ws: number[] = []
    // Around a sharp bend both arms of the line fall inside one cross-section, for
    // a distance that grows with the line's width. Find the bends on the skeleton,
    // keep the bend point itself so the fit can place a corner there, and leave
    // out the points on either side of it.
    const span = Math.ceil(1.5 * roughWidth) + 2
    const nearBend = new Uint8Array(count)
    const turning = new Float64Array(count)
    for (let i = span; i + span < count; i++) {
      const ax = line.xs[i] - line.xs[i - span]
      const ay = line.ys[i] - line.ys[i - span]
      const bx = line.xs[i + span] - line.xs[i]
      const by = line.ys[i + span] - line.ys[i]
      turning[i] = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by))
    }
    for (let i = span; i + span < count; i++) {
      if (turning[i] < BEND) continue
      let peak = true
      for (let k = 1; k <= span && peak; k++) if (turning[i - k] > turning[i] || turning[i + k] >= turning[i]) peak = false
      if (!peak) continue
      for (let k = 1; k <= span; k++) nearBend[i - k] = nearBend[i + k] = 1
      nearBend[i] = 2
    }
    for (let i = 0; i < count; i++) {
      const gx = line.xs[i] + bx0 - 1
      const gy = line.ys[i] + by0 - 1
      if (i > 0) length += Math.hypot(line.xs[i] - line.xs[i - 1], line.ys[i] - line.ys[i - 1])
      const atEnd = !line.closed && (i === 0 || i === count - 1)
      const nearEnd = !line.closed && (i < skip || i >= count - skip)
      if (atEnd) {
        xs.push(gx + 0.5)
        ys.push(gy + 0.5)
        ws.push(NaN)
        continue
      }
      if (nearBend[i] === 1) continue
      if (nearBend[i] === 2) {
        xs.push(gx + 0.5)
        ys.push(gy + 0.5)
        ws.push(NaN)
        continue
      }
      // Too near an end or a junction, the cross-section is not the line's alone.
      // Keep such points only when the line is too short to have any others.
      if (nearEnd && count > 2 * skip + 2) continue
      const prev = line.closed ? (i - 2 + count) % count : Math.max(0, i - 2)
      const next = line.closed ? (i + 2) % count : Math.min(count - 1, i + 2)
      let dx = line.xs[next] - line.xs[prev]
      let dy = line.ys[next] - line.ys[prev]
      const norm = Math.hypot(dx, dy) || 1
      dx /= norm
      dy /= norm
      const measured = nearEnd || !Number.isInteger(gx) || !Number.isInteger(gy) ? null : crossSection(image, seg, fills, id, gx, gy, dx, dy, params.strokeWidth)
      if (measured) {
        widths.push(measured.width)
        xs.push(measured.x)
        ys.push(measured.y)
        ws.push(measured.width)
      } else {
        xs.push(gx + 0.5)
        ys.push(gy + 0.5)
        ws.push(NaN)
      }
    }
    if (line.closed) length += Math.hypot(line.xs[0] - line.xs[count - 1], line.ys[0] - line.ys[count - 1])
    refined.push({ xs, ys, ws, closed: line.closed, a: line.a, b: line.b, freeA: line.freeA, freeB: line.freeB })
  }
  if (widths.length < 3) return null
  widths.sort((p, q) => p - q)
  const width = widths[widths.length >> 1]
  const even = widths.filter((v) => Math.abs(v - width) <= WIDTH_SPREAD * width).length / widths.length
  if (width > params.strokeWidth || width < 0.3 || even < UNIFORM_SHARE || length < MIN_LENGTH_IN_WIDTHS * width) return null

  // Where the measured width is far from the line's own, the cross-section caught
  // something else as well: the other arm at a corner, or a line crossing. Those
  // centre points are wrong too, so they are dropped and the fit bridges the gap.
  for (const line of refined) {
    const keep = line.ws.map((v, i) => i === 0 || i === line.ws.length - 1 || Number.isNaN(v) || Math.abs(v - width) <= TRUSTED_SPREAD * width)
    if (keep.filter(Boolean).length >= 2) {
      line.xs = line.xs.filter((_, i) => keep[i])
      line.ys = line.ys.filter((_, i) => keep[i])
    }
  }

  // Junctions come from the skeleton, to the nearest pixel or so. Move each to the
  // point nearest the lines that meet there, taken from their well-measured points.
  const nodes = new Map<number, { a00: number; a01: number; a11: number; b0: number; b1: number; x: number; y: number; ends: { line: number; atStart: boolean; dx: number; dy: number }[] }>()
  refined.forEach((line, index) => {
    if (line.closed || line.xs.length < 4) return
    const m = line.xs.length
    for (const atStart of [true, false]) {
      if (atStart ? line.freeA : line.freeB) continue
      const node = atStart ? line.a : line.b
      if (node < 0) continue
      const near = atStart ? 1 : m - 2
      const far = atStart ? Math.min(5, m - 2) : Math.max(m - 6, 1)
      const dx = line.xs[near] - line.xs[far]
      const dy = line.ys[near] - line.ys[far]
      const norm = Math.hypot(dx, dy)
      if (norm < 1e-6) continue
      const ux = dx / norm
      const uy = dy / norm
      const end = atStart ? 0 : m - 1
      let entry = nodes.get(node)
      if (!entry) nodes.set(node, (entry = { a00: 0, a01: 0, a11: 0, b0: 0, b1: 0, x: line.xs[end], y: line.ys[end], ends: [] }))
      // Projector onto the normal of this line: I - u u^T.
      const p00 = 1 - ux * ux
      const p01 = -ux * uy
      const p11 = 1 - uy * uy
      entry.a00 += p00
      entry.a01 += p01
      entry.a11 += p11
      entry.b0 += p00 * line.xs[near] + p01 * line.ys[near]
      entry.b1 += p01 * line.xs[near] + p11 * line.ys[near]
      entry.ends.push({ line: index, atStart, dx: ux, dy: uy })
    }
  })
  for (const entry of nodes.values()) {
    const det = entry.a00 * entry.a11 - entry.a01 * entry.a01
    if (entry.ends.length >= 2 && det > 0.05) {
      const x = (entry.a11 * entry.b0 - entry.a01 * entry.b1) / det
      const y = (entry.a00 * entry.b1 - entry.a01 * entry.b0) / det
      if (Math.hypot(x - entry.x, y - entry.y) <= 2.5 + width) {
        entry.x = x
        entry.y = y
      }
    }
    for (const end of entry.ends) {
      const line = refined[end.line]
      const i = end.atStart ? 0 : line.xs.length - 1
      line.xs[i] = entry.x
      line.ys[i] = entry.y
    }
  }

  // Two lines that run straight through a junction are one line as drawn: the bar
  // of a T, each stroke of an X. Join them, so the junction costs no anchors.
  const gone = new Set<number>()
  for (const entry of nodes.values()) {
    const free = entry.ends.filter((end) => !gone.has(end.line))
    while (free.length >= 2) {
      let best: [number, number] | null = null
      let bestDot = -Math.cos((15 * Math.PI) / 180) // arriving directions must be nearly opposite
      for (let i = 0; i < free.length; i++) {
        for (let j = i + 1; j < free.length; j++) {
          if (free[i].line === free[j].line) continue
          const dot = free[i].dx * free[j].dx + free[i].dy * free[j].dy
          if (dot < bestDot) {
            bestDot = dot
            best = [i, j]
          }
        }
      }
      if (!best) break
      const first = free[best[0]]
      const second = free[best[1]]
      free.splice(best[1], 1)
      free.splice(best[0], 1)
      const head = orient(refined[first.line], !first.atStart) // ends at the junction
      const tail = orient(refined[second.line], second.atStart) // starts at the junction
      const merged = {
        xs: [...head.xs, ...tail.xs.slice(1)],
        ys: [...head.ys, ...tail.ys.slice(1)],
        ws: [],
        closed: false,
        a: head.a,
        b: tail.b,
        freeA: head.freeA,
        freeB: tail.freeB,
      }
      gone.add(first.line)
      gone.add(second.line)
      const index = refined.push(merged) - 1
      // The far ends of the joined line may sit on other junctions: point those at it.
      for (const other of nodes.values()) {
        for (const end of other.ends) {
          if (end.line === first.line && other !== entry) Object.assign(end, { line: index, atStart: true })
          if (end.line === second.line && other !== entry) Object.assign(end, { line: index, atStart: false })
        }
      }
    }
  }

  // A free end is known only to the nearest pixel, while the points beside it are
  // known far better. Put the end where the line through those points says it is,
  // at the distance the skeleton gave.
  for (const line of refined) {
    const { xs, ys } = line
    const m = xs.length
    if (line.closed || m < 4) continue
    const reach = Math.min(5, m - 2)
    const extend = (end: number, first: number, further: number) => {
      const dirX = xs[first] - xs[further]
      const dirY = ys[first] - ys[further]
      const norm = Math.hypot(dirX, dirY)
      if (norm < 1e-6) return
      const distance = Math.hypot(xs[end] - xs[first], ys[end] - ys[first])
      xs[end] = xs[first] + (dirX / norm) * distance
      ys[end] = ys[first] + (dirY / norm) * distance
    }
    if (line.freeA) extend(0, 1, reach)
    if (line.freeB) extend(m - 1, m - 2, m - 1 - reach)
  }

  const subpaths: Subpath[] = []
  let max = 0
  let sumSquares = 0
  let samples = 0
  for (const [index, line] of refined.entries()) {
    if (gone.has(index) || line.xs.length < 2) continue
    // Thinning rounds the inside of a bend, leaving the skeleton's corner short of the
    // true one by an amount that grows with the width, so corners may move that far.
    const fitted = fitEdge(Float64Array.from(line.xs), Float64Array.from(line.ys), line.closed, params, width * 1.5)
    if (fitted.segs.length === 0) continue
    subpaths.push({ start: fitted.start, segs: fitted.segs, closed: line.closed })
    max = Math.max(max, fitted.maxError)
    sumSquares += fitted.sumSquares
    samples += fitted.samples
  }
  if (subpaths.length === 0) return null
  const fill = fills[id] as Extract<FillModel, { kind: 'flat' }>
  return { color: fill.color, width, subpaths, fitError: { max, rms: samples > 0 ? Math.sqrt(sumSquares / samples) : 0 } }
}

/** The line's points in order, reversed if asked. */
function orient<T extends { xs: number[]; ys: number[]; a: number; b: number; freeA: boolean; freeB: boolean }>(line: T, forward: boolean): T {
  if (forward) return line
  return { ...line, xs: [...line.xs].reverse(), ys: [...line.ys].reverse(), a: line.b, b: line.a, freeA: line.freeB, freeB: line.freeA }
}

/**
 * Centre and width of the line through pixel (px, py), whose direction there is
 * (dx, dy). The line is cut along whichever axis crosses it more squarely; each
 * pixel on the cut is read as a blend of the line's colour and the colour of the
 * region beyond it on that side.
 */
function crossSection(
  image: RasterImage,
  seg: Segmentation,
  fills: FillModel[],
  id: number,
  px: number,
  py: number,
  dx: number,
  dy: number,
  limit: number,
): { x: number; y: number; width: number } | null {
  const { width: w, height: h, labels } = seg
  const { data } = image
  const horizontal = Math.abs(dy) >= Math.abs(dx) // cut along x when the line runs more vertically
  const reach = Math.ceil(limit) + 2
  const at = (k: number): number => {
    const x = horizontal ? px + k : px
    const y = horizontal ? py : py + k
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x
  }
  // The region on each side: the first pixel outward that is not the line.
  const sideLabel = (step: number): number => {
    for (let k = 1; k <= reach; k++) {
      const p = at(step * k)
      if (p < 0) return -1
      if (labels[p] !== id) return labels[p]
    }
    return -1
  }
  const before = sideLabel(-1)
  const after = sideLabel(1)
  if (before < 0 || after < 0) return null

  const line = new Float64Array(4)
  const ground = new Float64Array(4)
  const share = (p: number, background: number): number => {
    const x = (p % w) + 0.5
    const y = Math.floor(p / w) + 0.5
    fillColorAt(fills[id], x, y, line)
    fillColorAt(fills[background], x, y, ground)
    const alpha = data[p * 4 + 3] / 255
    const c = [(data[p * 4] / 255) * alpha, (data[p * 4 + 1] / 255) * alpha, (data[p * 4 + 2] / 255) * alpha, alpha]
    let dot = 0
    let len2 = 0
    for (let k = 0; k < 4; k++) {
      dot += (c[k] - ground[k]) * (line[k] - ground[k])
      len2 += (line[k] - ground[k]) ** 2
    }
    return len2 < 1e-6 ? 0 : Math.min(1, Math.max(0, dot / len2))
  }

  let total = 0
  let moment = 0
  const walk = (step: number, background: number) => {
    for (let k = step > 0 ? 0 : -1; Math.abs(k) <= reach; k += step) {
      const p = at(k)
      if (p < 0) return
      const label = labels[p]
      if (label !== id && label !== background) return
      const s = share(p, background)
      total += s
      moment += s * k
      // Past the line and into clean background: nothing more to add.
      if (label !== id && s < 0.03) return
    }
  }
  walk(1, after)
  walk(-1, before)
  if (total < 0.2) return null
  const centre = moment / total + 0.5 // pixel k spans k to k + 1
  // The cut is not square to the line, so the cut's length overstates the width.
  const width = total * (horizontal ? Math.abs(dy) : Math.abs(dx))
  return horizontal ? { x: px + centre, y: py + 0.5, width } : { x: px + 0.5, y: py + centre, width }
}

/** Zhang-Suen thinning, in place: reduces the mask to a skeleton one pixel wide. */
function thin(mask: Uint8Array, W: number, H: number): void {
  const offsets = [-W, -W + 1, 1, W + 1, W, W - 1, -1, -W - 1] // N, NE, E, SE, S, SW, W, NW
  let changed = true
  while (changed) {
    changed = false
    for (const pass of [0, 1]) {
      const remove: number[] = []
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const p = y * W + x
          if (!mask[p]) continue
          let neighbours = 0
          let transitions = 0
          for (let k = 0; k < 8; k++) {
            const here = mask[p + offsets[k]]
            neighbours += here
            if (!here && mask[p + offsets[(k + 1) % 8]]) transitions++
          }
          if (neighbours < 2 || neighbours > 6 || transitions !== 1) continue
          const north = mask[p - W]
          const east = mask[p + 1]
          const south = mask[p + W]
          const west = mask[p - 1]
          if (pass === 0 ? north * east * south === 0 && east * south * west === 0 : north * east * west === 0 && north * south * west === 0) {
            remove.push(p)
          }
        }
      }
      for (const p of remove) mask[p] = 0
      if (remove.length > 0) changed = true
    }
  }
  // Thinning leaves staircase corners three pixels thick at the bend. Removing the
  // corner pixel keeps the skeleton connected diagonally and makes every pixel's
  // neighbour count mean what it should: 1 at an end, 2 along a line, 3 or more at a junction.
  const corners: [number, number, number, number, number][] = [
    [-W, 1, W, -1, W - 1], // N and E set; S, W and SW must be clear
    [1, W, -1, -W, -W - 1],
    [W, -1, -W, 1, -W + 1],
    [-1, -W, 1, W, W + 1],
  ]
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x
      if (!mask[p]) continue
      for (const [a, b, c, d, e] of corners) {
        if (mask[p + a] && mask[p + b] && !mask[p + c] && !mask[p + d] && !mask[p + e]) {
          mask[p] = 0
          break
        }
      }
    }
  }
}

/**
 * Traces a skeleton into polylines that run between ends and junctions, or around
 * closed loops. Spurs shorter than `spurLimit` pixels are dropped, and where that
 * leaves a junction with only two lines through it, the two are joined.
 */
function tracePolylines(mask: Uint8Array, W: number, H: number, spurLimit: number): Polyline[] {
  const around = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1]
  const degree = (p: number): number => {
    let d = 0
    for (const o of around) d += mask[p + o]
    return d
  }
  // Nodes: each end is one; touching junction pixels form one together.
  const nodeOf = new Int32Array(W * H).fill(-1)
  const nodeX: number[] = []
  const nodeY: number[] = []
  const nodeIsEnd: boolean[] = []
  for (let p = W + 1; p < W * H - W - 1; p++) {
    if (!mask[p] || nodeOf[p] >= 0) continue
    const d = degree(p)
    if (d === 2) continue
    if (d < 3) {
      nodeOf[p] = nodeX.length
      nodeX.push(p % W)
      nodeY.push(Math.floor(p / W))
      nodeIsEnd.push(true)
      continue
    }
    const cluster = [p]
    nodeOf[p] = nodeX.length
    for (let head = 0; head < cluster.length; head++) {
      for (const o of around) {
        const q = cluster[head] + o
        if (mask[q] && nodeOf[q] < 0 && degree(q) >= 3) {
          nodeOf[q] = nodeX.length
          cluster.push(q)
        }
      }
    }
    nodeX.push(cluster.reduce((sum, q) => sum + (q % W), 0) / cluster.length)
    nodeY.push(cluster.reduce((sum, q) => sum + Math.floor(q / W), 0) / cluster.length)
    nodeIsEnd.push(false)
  }

  const visited = new Uint8Array(W * H)
  const lines: Polyline[] = []
  const linked = new Set<string>()
  const follow = (startNode: number, first: number, fromPixel: number): void => {
    const xs = [nodeX[startNode]]
    const ys = [nodeY[startNode]]
    let previous = fromPixel
    let current = first
    for (;;) {
      visited[current] = 1
      xs.push(current % W)
      ys.push(Math.floor(current / W))
      let next = -1
      let endNode = -1
      for (const o of around) {
        const q = current + o
        if (!mask[q] || q === previous) continue
        if (nodeOf[q] >= 0) {
          // Do not step straight back into the node this line just left.
          if (nodeOf[q] !== startNode || xs.length > 3) endNode = nodeOf[q]
        } else if (!visited[q]) {
          next = q
        }
      }
      if (next >= 0) {
        previous = current
        current = next
        continue
      }
      if (endNode >= 0) {
        xs.push(nodeX[endNode])
        ys.push(nodeY[endNode])
      }
      lines.push({ xs, ys, closed: false, a: startNode, b: endNode, freeA: nodeIsEnd[startNode], freeB: endNode < 0 || nodeIsEnd[endNode] })
      return
    }
  }
  for (let p = W + 1; p < W * H - W - 1; p++) {
    const node = nodeOf[p]
    if (node < 0) continue
    for (const o of around) {
      const q = p + o
      if (!mask[q]) continue
      const other = nodeOf[q]
      if (other === node) continue
      if (other >= 0) {
        // Two nodes side by side: a line with no pixels of its own between them.
        const key = node < other ? `${node}:${other}` : `${other}:${node}`
        if (!linked.has(key)) {
          linked.add(key)
          lines.push({ xs: [nodeX[node], nodeX[other]], ys: [nodeY[node], nodeY[other]], closed: false, a: node, b: other, freeA: nodeIsEnd[node], freeB: nodeIsEnd[other] })
        }
      } else if (!visited[q]) {
        follow(node, q, p)
      }
    }
  }
  // What is left has no ends and no junctions: closed loops.
  for (let p = W + 1; p < W * H - W - 1; p++) {
    if (!mask[p] || visited[p] || nodeOf[p] >= 0) continue
    const xs: number[] = []
    const ys: number[] = []
    let current = p
    for (;;) {
      visited[current] = 1
      xs.push(current % W)
      ys.push(Math.floor(current / W))
      let next = -1
      for (const o of around) {
        const q = current + o
        if (mask[q] && !visited[q] && nodeOf[q] < 0) {
          next = q
          break
        }
      }
      if (next < 0) break
      current = next
    }
    if (xs.length >= 8) lines.push({ xs, ys, closed: true, a: -1, b: -1, freeA: false, freeB: false })
  }

  // Prune spurs: short lines from a junction to a free end.
  const lengthOf = (line: Polyline): number => {
    let total = 0
    for (let i = 1; i < line.xs.length; i++) total += Math.hypot(line.xs[i] - line.xs[i - 1], line.ys[i] - line.ys[i - 1])
    return total
  }
  let kept = lines.filter((line) => {
    if (line.closed || line.b < 0) return true
    const spur = nodeIsEnd[line.a] !== nodeIsEnd[line.b]
    return !(spur && lengthOf(line) < spurLimit)
  })

  // Join the two lines through any junction that now has exactly two.
  for (;;) {
    const through = new Map<number, number[]>()
    kept.forEach((line, index) => {
      if (line.closed) return
      for (const node of [line.a, line.b]) {
        if (node < 0 || nodeIsEnd[node]) continue
        through.set(node, [...(through.get(node) ?? []), index])
      }
    })
    let joined = false
    for (const [node, indices] of through) {
      if (indices.length !== 2 || indices[0] === indices[1]) continue
      const first = kept[indices[0]]
      const second = kept[indices[1]]
      // Orient the first to end at the node and the second to start there.
      const head = first.b === node ? first : reverse(first)
      const tail = second.a === node ? second : reverse(second)
      const merged: Polyline = {
        xs: [...head.xs, ...tail.xs.slice(1)],
        ys: [...head.ys, ...tail.ys.slice(1)],
        closed: false,
        a: head.a,
        b: tail.b,
        freeA: head.freeA,
        freeB: tail.freeB,
      }
      kept = kept.filter((_, index) => index !== indices[0] && index !== indices[1])
      kept.push(merged)
      joined = true
      break
    }
    if (!joined) break
  }
  return kept
}

function reverse(line: Polyline): Polyline {
  return { xs: [...line.xs].reverse(), ys: [...line.ys].reverse(), closed: line.closed, a: line.b, b: line.a, freeA: line.freeB, freeB: line.freeA }
}
