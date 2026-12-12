import type { RasterImage } from '../model/document'
import type { Edge } from './planarMap'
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
 * its colour as a blend of the two regions' colours, in premultiplied sRGB, the space
 * renderers blend in.
 *
 * Cracks that run across the local direction of the edge (the risers of a staircase)
 * are skipped: the estimate assumes the edge crosses the pixel column once.
 */
export function sampleEdge(edge: Edge, seg: Segmentation, image: RasterImage): EdgeSamples {
  const { width: w, height: h, labels, regions } = seg
  const { data } = image
  const vw = w + 1
  const verts = edge.verts
  const cracks = edge.closed ? verts.length : verts.length - 1
  const vertex = (i: number): number =>
    edge.closed ? verts[((i % verts.length) + verts.length) % verts.length] : verts[Math.min(verts.length - 1, Math.max(0, i))]
  const vx = (i: number): number => vertex(i) % vw
  const vy = (i: number): number => Math.floor(vertex(i) / vw)

  /** Coverage (0 to 1) of region `to` in pixel (px, py), given the crack separates `from` and `to`. */
  const coverage = (px: number, py: number, from: number, to: number, ideal: number): number => {
    if (px < 0 || py < 0 || px >= w || py >= h) return ideal
    const p = py * w + px
    const label = labels[p]
    if (label !== from && label !== to) return ideal
    const a = regions[from].mean
    const b = regions[to].mean
    const i = p * 4
    const alpha = data[i + 3] / 255
    const c0 = (data[i] / 255) * alpha
    const c1 = (data[i + 1] / 255) * alpha
    const c2 = (data[i + 2] / 255) * alpha
    const d0 = b[0] - a[0]
    const d1 = b[1] - a[1]
    const d2 = b[2] - a[2]
    const d3 = b[3] - a[3]
    const len2 = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3
    if (len2 < 1e-6) return ideal
    const t = ((c0 - a[0]) * d0 + (c1 - a[1]) * d1 + (c2 - a[2]) * d2 + (alpha - a[3]) * d3) / len2
    return t < 0 ? 0 : t > 1 ? 1 : t
  }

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
      if (above >= 0 && below >= 0) {
        let covered = 0
        for (let k = 1; k <= REACH; k++) {
          covered += coverage(px, ay - k, above, below, 0) + coverage(px, ay - 1 + k, above, below, 1)
        }
        my += clampUnit(REACH - covered)
      }
    } else {
      const pyRow = Math.min(ay, by)
      const left = py(labels, w, h, ax - 1, pyRow)
      const right = py(labels, w, h, ax, pyRow)
      if (nearEnd && foreignNearby(ax, pyRow, false, left, right)) continue
      if (left >= 0 && right >= 0) {
        let covered = 0
        for (let k = 1; k <= REACH; k++) {
          covered += coverage(ax - k, pyRow, left, right, 0) + coverage(ax - 1 + k, pyRow, left, right, 1)
        }
        mx += clampUnit(REACH - covered)
      }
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
