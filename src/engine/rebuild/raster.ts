/**
 * A small rasteriser for rebuilt geometry: closed paths filled by scanline
 * (even-odd), strokes as round stamps along the path. It exists so one path can be
 * re-drawn thousands of times while fitting, and so the engine can tell which shape
 * covers each pixel without a browser or an SVG renderer.
 */
import type { Segment, Subpath } from '../model/document'

/** A rectangle of sample points. `scale` samples per document unit; `x` and `y` are sample indices. */
export interface Window {
  x: number
  y: number
  width: number
  height: number
  scale: number
}

/** Points per cubic when a curve is flattened. */
const STEPS = 8

/** The subpath as a polyline: x0, y0, x1, y1, ... */
export function flatten(sp: Subpath): number[] {
  const out = [sp.start.x, sp.start.y]
  let x = sp.start.x
  let y = sp.start.y
  for (const seg of sp.segs) {
    if (seg.t === 'L') {
      out.push(seg.x, seg.y)
    } else {
      for (let k = 1; k <= STEPS; k++) {
        const t = k / STEPS
        const u = 1 - t
        out.push(
          u * u * u * x + 3 * u * u * t * seg.x1 + 3 * u * t * t * seg.x2 + t * t * t * seg.x,
          u * u * u * y + 3 * u * u * t * seg.y1 + 3 * u * t * t * seg.y2 + t * t * t * seg.y,
        )
      }
    }
    x = seg.x
    y = seg.y
  }
  return out
}

/** Sets `out` to the interior of the subpaths (even-odd), sampled at the window's points. */
export function fillMask(subpaths: Subpath[], win: Window, out: Uint8Array): void {
  out.fill(0)
  const polygons = subpaths.map(flatten)
  const crossings: number[] = []
  for (let j = 0; j < win.height; j++) {
    const y = (win.y + j + 0.5) / win.scale
    crossings.length = 0
    for (const p of polygons) {
      const n = p.length / 2
      for (let k = 0; k < n; k++) {
        const x1 = p[2 * k]
        const y1 = p[2 * k + 1]
        const next = (k + 1) % n
        const x2 = p[2 * next]
        const y2 = p[2 * next + 1]
        if (y1 <= y !== y2 <= y) crossings.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1))
      }
    }
    if (crossings.length < 2) continue
    crossings.sort((a, b) => a - b)
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil(crossings[k] * win.scale - 0.5 - win.x))
      const to = Math.min(win.width - 1, Math.floor(crossings[k + 1] * win.scale - 0.5 - win.x))
      for (let i = from; i <= to; i++) out[j * win.width + i] = 1
    }
  }
}

/** Sets `out` to the area a round-ended stroke of `width` along the subpaths covers. */
export function strokeMask(subpaths: Subpath[], width: number, win: Window, out: Uint8Array): void {
  out.fill(0)
  const r = (width / 2) * win.scale
  const r2 = r * r
  const stamp = (cx: number, cy: number) => {
    const sx = cx * win.scale - win.x - 0.5
    const sy = cy * win.scale - win.y - 0.5
    const j0 = Math.max(0, Math.ceil(sy - r))
    const j1 = Math.min(win.height - 1, Math.floor(sy + r))
    const i0 = Math.max(0, Math.ceil(sx - r))
    const i1 = Math.min(win.width - 1, Math.floor(sx + r))
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        if ((i - sx) * (i - sx) + (j - sy) * (j - sy) <= r2) out[j * win.width + i] = 1
      }
    }
  }
  for (const sp of subpaths) {
    const p = flatten(sp)
    const n = p.length / 2
    if (n === 1) stamp(p[0], p[1])
    for (let k = 0; k + 1 < n; k++) {
      const x1 = p[2 * k]
      const y1 = p[2 * k + 1]
      const x2 = p[2 * k + 2]
      const y2 = p[2 * k + 3]
      const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.5))
      for (let q = 0; q <= steps; q++) stamp(x1 + ((x2 - x1) * q) / steps, y1 + ((y2 - y1) * q) / steps)
    }
  }
}

/** Ratio of a cubic's handle length to the radius for a quarter circle. */
const KAPPA = 0.5522847498

/** An ellipse as a closed path of four cubics. `rotation` is in degrees. */
export function ellipsePath(cx: number, cy: number, rx: number, ry: number, rotation: number): Subpath {
  const angle = (rotation * Math.PI) / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const at = (x: number, y: number) => ({ x: cx + c * x * rx - s * y * ry, y: cy + s * x * rx + c * y * ry })
  const quarters = [
    [1, KAPPA, KAPPA, 1, 0, 1],
    [-KAPPA, 1, -1, KAPPA, -1, 0],
    [-1, -KAPPA, -KAPPA, -1, 0, -1],
    [KAPPA, -1, 1, -KAPPA, 1, 0],
  ]
  const segs: Segment[] = quarters.map((q) => {
    const a = at(q[0], q[1])
    const b = at(q[2], q[3])
    const e = at(q[4], q[5])
    return { t: 'C', x1: a.x, y1: a.y, x2: b.x, y2: b.y, x: e.x, y: e.y }
  })
  return { start: at(1, 0), segs }
}

/** The box around every anchor and handle: [x0, y0, x1, y1]. Curves stay inside it. */
export function controlBox(subpaths: Subpath[]): [number, number, number, number] {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x)
    x1 = Math.max(x1, x)
    y0 = Math.min(y0, y)
    y1 = Math.max(y1, y)
  }
  for (const sp of subpaths) {
    add(sp.start.x, sp.start.y)
    for (const seg of sp.segs) {
      if (seg.t === 'C') {
        add(seg.x1, seg.y1)
        add(seg.x2, seg.y2)
      }
      add(seg.x, seg.y)
    }
  }
  return [x0, y0, x1, y1]
}
