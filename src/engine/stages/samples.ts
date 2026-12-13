import type { RasterImage } from '../model/document'
import type { Edge } from './planarMap'
import { fillColorAt, type FillModel } from './fills'
import type { Segmentation } from './segment'

export interface EdgeSamples {
  closed: boolean
  /** Points on the true boundary. An open edge starts and ends on its junctions. */
  x: Float64Array
  y: Float64Array
}

/** Pixels examined on each side of a crack when estimating where the edge really is. */
const REACH = 2

/**
 * Turns an edge's pixel-crack staircase into points on the underlying boundary.
 *
 * Each crack contributes its midpoint, moved along the crack's normal to where the
 * anti-aliased edge actually lies. That position follows from coverage: if the region
 * on the far side covers a total of c pixels out of the 2 x REACH pixels straddling
 * the crack, the edge sits REACH - c pixels past it. Coverage of a pixel is read from
 * its colour as a blend of the two regions' fills at that pixel, in premultiplied
 * sRGB, the space renderers blend in.
 *
 * Cracks that run across the local direction of the edge (the risers of a staircase)
 * are skipped: the estimate assumes the edge crosses the pixel column once.
 *
 * A region only a pixel or two thick is handled as a whole: see `thinEdge`.
 */
export function sampleEdge(
  edge: Edge,
  seg: Segmentation,
  image: RasterImage,
  fills: FillModel[],
  /** Pixels now hidden under a stroke. Their colours say nothing about the edge beneath. */
  hidden?: Uint8Array,
): EdgeSamples {
  const { width: w, height: h, labels } = seg
  const { data } = image
  const vw = w + 1
  const verts = edge.verts
  const cracks = edge.closed ? verts.length : verts.length - 1
  const vertex = (i: number): number =>
    edge.closed ? verts[((i % verts.length) + verts.length) % verts.length] : verts[Math.min(verts.length - 1, Math.max(0, i))]
  const vx = (i: number): number => vertex(i) % vw
  const vy = (i: number): number => Math.floor(vertex(i) / vw)

  /**
   * Reads pixel p as a blend of the colours of regions `from` and `to`. Returns the
   * share of `to` (0 to 1) and how far the pixel is from being such a blend at all.
   */
  const a = new Float64Array(4)
  const b = new Float64Array(4)
  const mix = (p: number, from: number, to: number): { share: number; residual: number } => {
    // Each region's colour at this pixel, which for a gradient depends on where the pixel is.
    const x = (p % w) + 0.5
    const y = Math.floor(p / w) + 0.5
    fillColorAt(fills[from], x, y, a)
    fillColorAt(fills[to], x, y, b)
    const i = p * 4
    const alpha = data[i + 3] / 255
    const c = [(data[i] / 255) * alpha, (data[i + 1] / 255) * alpha, (data[i + 2] / 255) * alpha, alpha]
    let dot = 0
    let len2 = 0
    for (let k = 0; k < 4; k++) {
      dot += (c[k] - a[k]) * (b[k] - a[k])
      len2 += (b[k] - a[k]) ** 2
    }
    if (len2 < 1e-6) return { share: 0.5, residual: Infinity }
    const share = Math.min(1, Math.max(0, dot / len2))
    let residual = 0
    for (let k = 0; k < 4; k++) residual += (c[k] - (a[k] + share * (b[k] - a[k]))) ** 2
    return { share, residual }
  }

  /**
   * Offset of the true edge from a crack, along the crack's normal, given `at(k)`:
   * the k-th pixel past the crack for k >= 1, or the |k|-th pixel before it for
   * k <= -1 (or -1 when outside the image). `one` and `two` are the regions before
   * and after the crack.
   */
  const edgeOffset = (at: (k: number) => number, one: number, two: number): number => {
    if (one < 0 || two < 0) return 0
    if (hidden && (hidden[at(-1)] || hidden[at(1)])) return 0
    const runLength = (direction: number, label: number): number => {
      let m = 0
      while (m <= REACH) {
        const p = at(direction * (m + 1))
        if (p < 0 || labels[p] !== label) break
        m++
      }
      return m
    }
    const before = runLength(-1, one)
    const after = runLength(1, two)

    // Thin on exactly one side: both edges of the thin region fall inside the pixels
    // read here, so the single-edge estimate below would mix them up. Instead take
    // the thin region's whole cross-section: the coverage it has in each pixel sums
    // to its width, and their centroid is its centre.
    // Thin on both sides, as in fine hatching: every pixel within reach belongs to some
    // other line or gap, so nothing here measures this edge. The pixel boundary, which
    // is within half a pixel of it, is the best estimate available.
    if (after <= REACH && before <= REACH) return 0
    if (after <= REACH && before > REACH) return thinEdge(at, one, two, after)
    if (before <= REACH && after > REACH) return -thinEdge((k) => at(-k), two, one, before)

    let covered = 0
    for (let k = 1; k <= REACH; k++) {
      const p1 = at(-k)
      const p2 = at(k)
      covered += p1 < 0 || (labels[p1] !== one && labels[p1] !== two) ? 0 : mix(p1, one, two).share
      covered += p2 < 0 || (labels[p2] !== one && labels[p2] !== two) ? 1 : mix(p2, one, two).share
    }
    return clampUnit(REACH - covered)
  }

  /**
   * Near edge of a thin region `thin` that starts at the crack and is `run` pixels
   * deep, approached from region `near`. Returns its offset from the crack.
   */
  const thinEdge = (at: (k: number) => number, near: number, thin: number, run: number): number => {
    const farPixel = at(run + 1)
    const far = farPixel < 0 ? -1 : labels[farPixel]
    let width = 0
    let moment = 0
    const add = (k: number, share: number) => {
      width += share
      moment += share * (k > 0 ? k - 0.5 : k + 0.5)
    }
    for (let k = 1; k <= REACH; k++) {
      const p = at(-k)
      if (p < 0 || labels[p] !== near) break
      add(-k, mix(p, near, thin).share)
    }
    for (let k = 1; k <= run; k++) {
      const p = at(k)
      const fromNear = mix(p, near, thin)
      // A pixel inside the thin region is diluted by whichever neighbour it borders.
      const fromFar = far >= 0 && far !== near ? mix(p, far, thin) : fromNear
      add(k, fromFar.residual < fromNear.residual ? fromFar.share : fromNear.share)
    }
    if (far >= 0) {
      for (let k = run + 1; k <= run + REACH; k++) {
        const p = at(k)
        if (p < 0 || labels[p] !== far) break
        add(k, mix(p, far, thin).share)
      }
    }
    if (width < 0.05) return 0
    return Math.max(-1.5, Math.min(1.5, moment / width - width / 2))
  }

  const inside = (x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x)

  const xs: number[] = []
  const ys: number[] = []
  if (!edge.closed) {
    xs.push(vx(0))
    ys.push(vy(0))
  }
  // Next to a junction a third region bleeds into the pixels the estimate reads, so
  // near the ends of an open edge a crack is skipped when another region is close by.
  const skipEnds = !edge.closed && cracks >= 6 ? 1 : 0
  const END_ZONE = 8
  const foreignNearby = (cx: number, cy: number, horizontal: boolean, one: number, two: number): boolean => {
    // (cx, cy) is the pixel just past the crack; scan a band three pixels wide along it.
    for (let along = -1; along <= 1; along++) {
      for (let across = -REACH - 1; across <= REACH; across++) {
        const x = horizontal ? cx + along : cx + across
        const y = horizontal ? cy + across : cy + along
        if (x < 0 || y < 0 || x >= w || y >= h) continue
        const label = labels[y * w + x]
        if (label !== one && label !== two) return true
      }
    }
    return false
  }

  for (let i = skipEnds; i < cracks - skipEnds; i++) {
    const ax = vx(i)
    const ay = vy(i)
    const bx = vx(i + 1)
    const by = vy(i + 1)
    const horizontal = ay === by
    const spanX = Math.abs(vx(i + 3) - vx(i - 2))
    const spanY = Math.abs(vy(i + 3) - vy(i - 2))
    if (horizontal ? spanX < spanY : spanY < spanX) continue

    const nearEnd = !edge.closed && (i < END_ZONE || i >= cracks - END_ZONE)
    let mx = (ax + bx) / 2
    let my = (ay + by) / 2
    if (horizontal) {
      const px = Math.min(ax, bx)
      const above = py(labels, w, h, px, ay - 1)
      const below = py(labels, w, h, px, ay)
      if (nearEnd && foreignNearby(px, ay, true, above, below)) continue
      my += edgeOffset((k) => inside(px, ay + (k > 0 ? k - 1 : k)), above, below)
    } else {
      const pyRow = Math.min(ay, by)
      const left = py(labels, w, h, ax - 1, pyRow)
      const right = py(labels, w, h, ax, pyRow)
      if (nearEnd && foreignNearby(ax, pyRow, false, left, right)) continue
      mx += edgeOffset((k) => inside(ax + (k > 0 ? k - 1 : k), pyRow), left, right)
    }
    xs.push(mx)
    ys.push(my)
  }

  if (!edge.closed) {
    xs.push(vx(cracks))
    ys.push(vy(cracks))
  }
  return { closed: edge.closed, x: Float64Array.from(xs), y: Float64Array.from(ys) }
}

function py(labels: Int32Array, w: number, h: number, x: number, y: number): number {
  return x < 0 || y < 0 || x >= w || y >= h ? -1 : labels[y * w + x]
}

function clampUnit(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : v
}
