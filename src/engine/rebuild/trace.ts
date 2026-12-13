/**
 * From masks to curves: the smooth outline of a filled mask, and the centre lines
 * of a mask that holds drawn lines.
 */
import type { Subpath } from '../model/document'
import { DEFAULT_PARAMS } from '../params'
import { fitEdge } from '../stages/fitEdge'
import { components, thin, type Grid } from './masks'

/** A mask's place in the picture: its grid, and the picture coordinates of its top-left pixel. */
export interface Frame extends Grid {
  x: number
  y: number
}

/** How much the mask is enlarged before its edge is followed. */
const ENLARGE = 4

/**
 * The outline of the mask's largest piece as one smooth closed path. The mask is
 * enlarged and softened first, so the path does not follow pixel steps.
 */
export function smoothOutline(mask: Uint8Array, frame: Frame, tolerance: number): Subpath | null {
  const { width: w, height: h } = frame
  const bw = w * ENLARGE
  const bh = h * ENLARGE
  let big: Float32Array = new Float32Array(bw * bh)
  for (let j = 0; j < bh; j++) {
    const fy = Math.min(h - 1, Math.max(0, (j + 0.5) / ENLARGE - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(h - 1, y0 + 1)
    const ty = fy - y0
    for (let i = 0; i < bw; i++) {
      const fx = Math.min(w - 1, Math.max(0, (i + 0.5) / ENLARGE - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(w - 1, x0 + 1)
      const tx = fx - x0
      big[j * bw + i] = (mask[y0 * w + x0] * (1 - tx) + mask[y0 * w + x1] * tx) * (1 - ty) + (mask[y1 * w + x0] * (1 - tx) + mask[y1 * w + x1] * tx) * ty
    }
  }
  // Three box blurs stand in for a Gaussian of about 3.5 enlarged pixels.
  for (let pass = 0; pass < 3; pass++) big = boxBlur(big, bw, bh, 3)
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < bw && y < bh && big[y * bw + x] >= 0.5

  // The largest piece, and its first pixel in reading order.
  const seen = new Uint8Array(bw * bh)
  let start = -1
  let largest = 0
  for (let s = 0; s < bw * bh; s++) {
    if (big[s] < 0.5 || seen[s]) continue
    const queue = [s]
    seen[s] = 1
    let size = 0
    while (queue.length) {
      const p = queue.pop()!
      size++
      const x = p % bw
      for (const q of [x + 1 < bw ? p + 1 : -1, x > 0 ? p - 1 : -1, p + bw, p - bw]) {
        if (q < 0 || q >= bw * bh || seen[q] || big[q] < 0.5) continue
        seen[q] = 1
        queue.push(q)
      }
    }
    if (size > largest) {
      largest = size
      start = s
    }
  }
  if (largest < 40) return null

  // Follow the edge with the shape on the right: east, south, west, north.
  const DX = [1, 0, -1, 0]
  const DY = [0, 1, 0, -1]
  const RIGHT = [[0, 0], [-1, 0], [-1, -1], [0, -1]]
  const LEFT = [[0, -1], [0, 0], [-1, 0], [-1, -1]]
  const sx = start % bw
  const sy = (start - sx) / bw
  let vx = sx
  let vy = sy
  let dir = 0
  const px: number[] = []
  const py: number[] = []
  for (let guard = 0; guard < 4 * bw * bh; guard++) {
    px.push(vx / ENLARGE + frame.x)
    py.push(vy / ENLARGE + frame.y)
    vx += DX[dir]
    vy += DY[dir]
    const right = on(vx + RIGHT[dir][0], vy + RIGHT[dir][1])
    const left = on(vx + LEFT[dir][0], vy + LEFT[dir][1])
    if (!right) dir = (dir + 1) % 4
    else if (left) dir = (dir + 3) % 4
    if (vx === sx && vy === sy && dir === 0) break
  }
  // One sample per picture pixel of travel, lightly averaged.
  const n = px.length
  const xs: number[] = []
  const ys: number[] = []
  for (let k = 0; k < n; k += ENLARGE) {
    let ax = 0
    let ay = 0
    for (let j = -ENLARGE; j <= ENLARGE; j++) {
      ax += px[(k + j + n) % n]
      ay += py[(k + j + n) % n]
    }
    xs.push(ax / (2 * ENLARGE + 1))
    ys.push(ay / (2 * ENLARGE + 1))
  }
  if (xs.length < 8) return null
  const fit = fitEdge(Float64Array.from(xs), Float64Array.from(ys), true, { ...DEFAULT_PARAMS, tolerance, cornerThreshold: 55 })
  return fit.segs.length ? { start: fit.start, segs: fit.segs } : null
}

function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const span = 2 * radius + 1
  for (let y = 0; y < h; y++) {
    let sum = 0
    for (let x = -radius; x <= radius; x++) sum += src[y * w + Math.min(w - 1, Math.max(0, x))]
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / span
      sum += src[y * w + Math.min(w - 1, x + radius + 1)] - src[y * w + Math.max(0, x - radius)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / span
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x]
    }
  }
  return out
}

export interface Stroke {
  path: Subpath
  /** Length of the line in pixels. */
  length: number
}

const neighbours = (p: number, grid: Grid): number[] => {
  const x = p % grid.width
  const y = (p - x) / grid.width
  const out: number[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue
      const nx = x + dx
      const ny = y + dy
      if (nx >= 0 && ny >= 0 && nx < grid.width && ny < grid.height) out.push(ny * grid.width + nx)
    }
  }
  return out
}

/** The longest run through a thinned mask, starting the search from `seed`. */
function longestRun(thinned: Uint8Array, grid: Grid, seed: number): number[] {
  const search = (from: number) => {
    const dist = new Map<number, number>([[from, 0]])
    const prev = new Map<number, number>()
    const queue = [from]
    let far = from
    for (let k = 0; k < queue.length; k++) {
      const p = queue[k]
      if (dist.get(p)! > dist.get(far)!) far = p
      for (const q of neighbours(p, grid)) {
        if (!thinned[q] || dist.has(q)) continue
        dist.set(q, dist.get(p)! + 1)
        prev.set(q, p)
        queue.push(q)
      }
    }
    return { far, prev }
  }
  const a = search(seed).far
  const { far: b, prev } = search(a)
  const run: number[] = []
  for (let p: number | undefined = b; p !== undefined; p = prev.get(p)) run.push(p)
  return run
}

/** An open path fitted through a run of pixels. */
function fitRun(run: number[], frame: Frame, tolerance: number): Stroke | null {
  if (run.length < 4) return null
  const smooth = (v: number[]) =>
    v.map((value, k) => {
      if (k === 0 || k === v.length - 1) return value
      let sum = 0
      let count = 0
      for (let j = -2; j <= 2; j++) {
        if (k + j < 0 || k + j >= v.length) continue
        sum += v[k + j]
        count++
      }
      return sum / count
    })
  const xs = smooth(run.map((p) => (p % frame.width) + frame.x + 0.5))
  const ys = smooth(run.map((p) => Math.floor(p / frame.width) + frame.y + 0.5))
  const fit = fitEdge(Float64Array.from(xs), Float64Array.from(ys), false, { ...DEFAULT_PARAMS, tolerance, cornerThreshold: 60 })
  return fit.segs.length ? { path: { start: fit.start, segs: fit.segs, closed: false }, length: run.length } : null
}

/** The centre line of each piece of a mask holding drawn lines, longest first. */
export function centreLines(mask: Uint8Array, frame: Frame, tolerance: number, minArea = 6): Stroke[] {
  const out: Stroke[] = []
  for (const piece of components(mask, frame, minArea)) {
    const thinned = thin(piece, frame)
    const seed = thinned.indexOf(1)
    if (seed < 0) continue
    const stroke = fitRun(longestRun(thinned, frame, seed), frame, tolerance)
    if (stroke) out.push(stroke)
  }
  return out.sort((a, b) => b.length - a.length)
}

/**
 * Strokes that end free inside a part: the lines between toes or fingers. `depth` is
 * each pixel's distance from the part's edge. A mask of such lines often also holds a
 * line running along the part's edge; the branches ending deepest inside are the
 * separations (`main`), and what is left is the edge line (`rest`).
 */
export function separations(mask: Uint8Array, frame: Frame, count: number, depth: Float32Array): { main: Stroke[]; rest: Stroke[] } {
  const thinned = thin(mask, frame)
  const degree = (p: number) => neighbours(p, frame).reduce((sum, q) => sum + thinned[q], 0)
  const spurs: { run: number[]; depth: number }[] = []
  for (let end = 0; end < thinned.length; end++) {
    if (!thinned[end] || degree(end) !== 1) continue
    // Walk from the free end until the line branches.
    const run = [end]
    const seen = new Set([end])
    for (let at = end; ; ) {
      const next = neighbours(at, frame).filter((q) => thinned[q] && !seen.has(q))
      if (!next.length) break
      at = next[0]
      run.push(at)
      seen.add(at)
      if (degree(at) >= 3 && run.length > 3) break
    }
    if (run.length >= 5) spurs.push({ run, depth: depth[end] })
  }
  spurs.sort((a, b) => b.depth - a.depth)
  const main: Stroke[] = []
  const used = new Set<number>()
  for (const spur of spurs) {
    if (main.length >= count) break
    if (used.has(spur.run[0])) continue
    const stroke = fitRun(spur.run, frame, 2)
    if (!stroke) continue
    main.push(stroke)
    for (const p of spur.run.slice(0, -1)) used.add(p)
  }
  const left = thinned.slice()
  for (const p of used) left[p] = 0
  const rest: Stroke[] = []
  for (const piece of components(left, frame, 10)) {
    const stroke = fitRun(longestRun(piece, frame, piece.indexOf(1)), frame, 2)
    if (stroke) rest.push(stroke)
  }
  return { main, rest }
}
