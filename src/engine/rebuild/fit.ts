/**
 * Fits a rebuilt document to the picture it was rebuilt from.
 *
 * Each path is re-drawn many times against the fixed layers above and below it.
 * Anchors and handles move in small steps, and a step is kept only when the drawing
 * gets closer to the picture. Then neighbouring curves are merged where the picture
 * does not need the anchor between them, and expected basic forms (an ellipse, a
 * curve without corners) are tried and kept where the picture agrees.
 *
 * Parts of a path hidden under another element have no effect on the drawing, so
 * they stay where they were.
 */
import type { Point, RasterImage, Segment, Subpath } from '../model/document'
import { elementsOf, rebuildStats, type RebuildDocument, type RebuildElement } from './model'
import { controlBox, ellipsePath, fillMask, strokeMask, type Window } from './raster'

/** The basic form an illustrator would start an element from. */
export type Form = 'ellipse' | 'smooth' | 'cornered'

export interface FitOptions {
  /** Samples per pixel along each axis. Default 2. */
  supersample?: number
  /** How strongly an anchor is held near where it started; cost per squared pixel moved. Default 30. */
  pull?: number
  /** Merge neighbouring curves where the picture allows. Default true. */
  simplify?: boolean
  /** How much the difference may grow, per anchor removed. Default 3000. */
  simplifyTolerance?: number
  /** How far, in pixels, a merged curve may lie from the two it replaces. Default 2.5. */
  maxDrift?: number
  /** Expected form by element id. Elements not named keep their corners. */
  forms?: ReadonlyMap<string, Form>
  /** Elements to draw as ellipses even where the picture fits a free form better. */
  forceEllipse?: ReadonlySet<string>
  /** Called before each path is fitted. */
  onProgress?: (done: number, total: number) => void
}

export interface FitReport {
  /** Mean absolute colour difference per sample (0 to 255), over the areas worked on. */
  differenceBefore: number
  differenceAfter: number
  anchorsBefore: number
  anchorsAfter: number
  /** Ids of elements now drawn as ellipses. */
  ellipses: string[]
  /** Ids expected to be ellipses that the picture did not support. */
  ellipsesRejected: string[]
  cornersSmoothed: number
  /** How many times a path was re-drawn. */
  trials: number
}

type Cubic = Extract<Segment, { t: 'C' }>

interface Layer {
  element: RebuildElement
  rgb: [number, number, number]
  /** Stroke width, or 0 when filled. */
  width: number
  /** Shared between a fill and the outline drawn on its path. */
  subpaths: Subpath[]
}

const MOVES: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
/** Paths with more curves than this are fitted lightly and not simplified. */
const HEAVY_PATH = 250

export function fitToPicture(source: RebuildDocument, image: RasterImage, options: FitOptions = {}): { doc: RebuildDocument; report: FitReport } {
  const scale = options.supersample ?? 2
  const pull = options.pull ?? 30
  const tolerance = options.simplifyTolerance ?? 3000
  const maxDrift = options.maxDrift ?? 2.5
  const doc: RebuildDocument = JSON.parse(JSON.stringify(source))
  const picture = upsample(image, scale)
  const PW = image.width * scale

  // One layer per element; an element that shares another's geometry points at the same subpaths.
  const layers: Layer[] = []
  const byId = new Map<string, Layer>()
  for (const element of elementsOf(doc)) {
    const owner = element.shares ? byId.get(element.shares) : undefined
    const g = element.geometry
    const subpaths = owner ? owner.subpaths : g.kind === 'ellipse' ? [ellipsePath(g.cx, g.cy, g.rx, g.ry, g.rotation)] : g.subpaths.map(toCubics)
    const layer: Layer = { element, rgb: [element.color.r, element.color.g, element.color.b], width: element.stroke?.width ?? 0, subpaths }
    layers.push(layer)
    byId.set(element.id, layer)
  }
  const groups = new Map<Subpath[], number[]>()
  layers.forEach((layer, k) => groups.set(layer.subpaths, [...(groups.get(layer.subpaths) ?? []), k]))

  const report: FitReport = { differenceBefore: 0, differenceAfter: 0, anchorsBefore: rebuildStats(source).anchors, anchorsAfter: 0, ellipses: [], ellipsesRejected: [], cornersSmoothed: 0, trials: 0 }
  const ellipseOf = new Map<Subpath[], { cx: number; cy: number; rx: number; ry: number; rotation: number }>()
  let samples = 0
  let sumBefore = 0
  let sumAfter = 0
  let done = 0

  for (const [subpaths, members] of groups) {
    options.onProgress?.(done++, groups.size)
    if (subpaths.length === 0) continue
    const low = members[0]
    const high = members[members.length - 1]
    const first = layers[low]
    // A group is one filled element, one stroked element, or a fill with a stroke on the same path.
    const fillLayer = members.map((k) => layers[k]).find((l) => l.width === 0)
    const strokeLayer = members.map((k) => layers[k]).find((l) => l.width > 0)
    const reach = (strokeLayer?.width ?? 0) / 2
    const box = controlBox(subpaths)
    const pad = reach + 12
    const win: Window = { x: Math.max(0, Math.floor((box[0] - pad) * scale)), y: Math.max(0, Math.floor((box[1] - pad) * scale)), width: 0, height: 0, scale }
    win.width = Math.min(image.width * scale, Math.ceil((box[2] + pad) * scale)) - win.x
    win.height = Math.min(image.height * scale, Math.ceil((box[3] + pad) * scale)) - win.y
    if (win.width <= 0 || win.height <= 0) continue
    const size = win.width * win.height

    // The fixed layers: the topmost one below the group, between its fill and its stroke, and above it.
    const below = new Int16Array(size).fill(-1)
    const between = new Int16Array(size).fill(-1)
    const above = new Int16Array(size).fill(-1)
    const scratch = new Uint8Array(size)
    layers.forEach((layer, k) => {
      if (layer.subpaths === subpaths || layer.subpaths.length === 0) return
      const b = controlBox(layer.subpaths)
      const r = layer.width / 2 + 1
      if ((b[2] + r) * scale < win.x || (b[0] - r) * scale > win.x + win.width || (b[3] + r) * scale < win.y || (b[1] - r) * scale > win.y + win.height) return
      draw(layer, win, scratch)
      const target = k < low ? below : k > high ? above : between
      for (let p = 0; p < size; p++) if (scratch[p]) target[p] = k
    })

    const fill = new Uint8Array(size)
    const stroke = new Uint8Array(size)
    const fillBackup = new Uint8Array(size)
    const strokeBackup = new Uint8Array(size)
    const redraw = () => {
      if (fillLayer) fillMask(subpaths, win, fill)
      if (strokeLayer) strokeMask(subpaths, strokeLayer.width, win, stroke)
      report.trials++
    }
    const WHITE: [number, number, number] = [255, 255, 255]
    /** Difference from the picture over a rectangle given in pixels. */
    const difference = (x0: number, y0: number, x1: number, y1: number) => {
      const i0 = Math.max(0, Math.floor(x0 * scale) - win.x)
      const i1 = Math.min(win.width - 1, Math.ceil(x1 * scale) - win.x)
      const j0 = Math.max(0, Math.floor(y0 * scale) - win.y)
      const j1 = Math.min(win.height - 1, Math.ceil(y1 * scale) - win.y)
      let sum = 0
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const p = j * win.width + i
          let c: [number, number, number]
          if (above[p] >= 0) c = layers[above[p]].rgb
          else if (strokeLayer && stroke[p]) c = strokeLayer.rgb
          else if (between[p] >= 0) c = layers[between[p]].rgb
          else if (fillLayer && fill[p]) c = fillLayer.rgb
          else c = below[p] >= 0 ? layers[below[p]].rgb : WHITE
          const q = ((win.y + j) * PW + win.x + i) * 3
          sum += Math.abs(c[0] - picture[q]) + Math.abs(c[1] - picture[q + 1]) + Math.abs(c[2] - picture[q + 2])
        }
      }
      return sum
    }
    const whole = () => difference(win.x / scale, win.y / scale, (win.x + win.width) / scale, (win.y + win.height) / scale)

    // Where each anchor started, so it can be held near there.
    const home = subpaths.map((sp) => sp.segs.map((seg) => ({ x: seg.x, y: seg.y })))
    const homeStart = subpaths.map((sp) => ({ ...sp.start }))
    const held = () => {
      let sum = 0
      subpaths.forEach((sp, s) => {
        if (sp.closed === false) sum += (sp.start.x - homeStart[s].x) ** 2 + (sp.start.y - homeStart[s].y) ** 2
        sp.segs.forEach((seg, k) => (sum += (seg.x - home[s][k].x) ** 2 + (seg.y - home[s][k].y) ** 2))
      })
      return pull * sum
    }
    const before = (sp: Subpath, k: number): Point => (k > 0 ? sp.segs[k - 1] : sp.closed === false ? sp.start : sp.segs[sp.segs.length - 1])
    /** The box around the given segments, grown by `grow`. */
    const boxOf = (sp: Subpath, ks: number[], grow: number): [number, number, number, number] => {
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      for (const k of ks) {
        const seg = sp.segs[k] as Cubic | undefined
        if (!seg) continue
        const from = before(sp, k)
        for (const [x, y] of [[from.x, from.y], [seg.x1, seg.y1], [seg.x2, seg.y2], [seg.x, seg.y]]) {
          x0 = Math.min(x0, x)
          x1 = Math.max(x1, x)
          y0 = Math.min(y0, y)
          y1 = Math.max(y1, y)
        }
      }
      return [x0 - grow, y0 - grow, x1 + grow, y1 + grow]
    }
    const margin = reach + 2
    /** Applies a change, re-draws, and keeps it only if the drawing nearby got closer to the picture. */
    const attempt = (sp: Subpath, ks: number[], change: (sign: number) => void, step: number) => {
      const b = boxOf(sp, ks, margin + step)
      const old = difference(b[0], b[1], b[2], b[3]) + held()
      fillBackup.set(fill)
      strokeBackup.set(stroke)
      change(1)
      redraw()
      if (difference(b[0], b[1], b[2], b[3]) + held() < old - 1e-6) return true
      change(-1)
      fill.set(fillBackup)
      stroke.set(strokeBackup)
      return false
    }
    /** Moves anchor `k` with both its handles. `k` of -1 is the start of an open path. */
    const moveAnchor = (sp: Subpath, k: number, dx: number, dy: number) => {
      const n = sp.segs.length
      if (k === -1) {
        sp.start.x += dx
        sp.start.y += dy
        const head = sp.segs[0] as Cubic
        head.x1 += dx
        head.y1 += dy
        return
      }
      const seg = sp.segs[k] as Cubic
      seg.x += dx
      seg.y += dy
      seg.x2 += dx
      seg.y2 += dy
      const next = (k + 1 < n ? sp.segs[k + 1] : sp.closed === false ? undefined : sp.segs[0]) as Cubic | undefined
      if (next) {
        next.x1 += dx
        next.y1 += dy
      }
      if (k === n - 1 && sp.closed !== false) {
        sp.start.x += dx
        sp.start.y += dy
      }
    }
    const polish = (steps: number[]) => {
      for (const step of steps) {
        subpaths.forEach((sp, s) => {
          const n = sp.segs.length
          for (let k = sp.closed === false ? -1 : 0; k < n; k++) {
            const touched = k === -1 ? [0] : [k, (k + 1) % n]
            for (const [mx, my] of MOVES) {
              const dx = mx * step
              const dy = my * step
              const at = k === -1 ? sp.start : sp.segs[k]
              const from = k === -1 ? homeStart[s] : home[s][k]
              if (Math.hypot(at.x + dx - from.x, at.y + dy - from.y) > 10) continue
              attempt(sp, touched, (sign) => moveAnchor(sp, k, sign * dx, sign * dy), step)
            }
          }
          for (let k = 0; k < n; k++) {
            const seg = sp.segs[k] as Cubic
            for (const handle of [1, 2] as const) {
              for (const [mx, my] of MOVES) {
                attempt(sp, [k], (sign) => {
                  if (handle === 1) {
                    seg.x1 += sign * mx * step
                    seg.y1 += sign * my * step
                  } else {
                    seg.x2 += sign * mx * step
                    seg.y2 += sign * my * step
                  }
                }, step)
              }
            }
          }
        })
      }
    }

    redraw()
    const start = whole()
    // A path of hundreds of curves (a whole drawing's outlines as one element) would take
    // minutes to treat like the rest: every trial re-draws all of it. It gets one light pass.
    const curves = subpaths.reduce((sum, sp) => sum + sp.segs.length, 0)
    const heavy = curves > HEAVY_PATH
    if (heavy) {
      polish([1, 0.5])
    } else {
      polish([2, 1, 0.5])
      polish([1, 0.5, 0.25])
    }

    if (options.simplify !== false && !heavy) {
      subpaths.forEach((sp, s) => {
        const open = sp.closed === false
        let k = 0
        for (let guard = 0; guard < 400 && k < sp.segs.length - (open ? 1 : 0) && sp.segs.length > (open ? 1 : 3); guard++) {
          const n = sp.segs.length
          const k2 = (k + 1) % n
          const a = sp.segs[k] as Cubic
          const b = sp.segs[k2] as Cubic
          const from = before(sp, k)
          // One curve from the start of `a` to the end of `b`, handles twice as long as a first guess.
          const merged: Cubic = { t: 'C', x1: from.x + (a.x1 - from.x) * 2, y1: from.y + (a.y1 - from.y) * 2, x2: b.x + (b.x2 - b.x) * 2, y2: b.y + (b.y2 - b.y) * 2, x: b.x, y: b.y }
          // The area compared covers both old curves and the new one; its handles may not leave it.
          const inner = boxOf(sp, [k, k2], 0)
          for (const [x, y] of [[merged.x1, merged.y1], [merged.x2, merged.y2]]) {
            inner[0] = Math.min(inner[0], x)
            inner[2] = Math.max(inner[2], x)
            inner[1] = Math.min(inner[1], y)
            inner[3] = Math.max(inner[3], y)
          }
          const area: [number, number, number, number] = [inner[0] - margin - 4, inner[1] - margin - 4, inner[2] + margin + 4, inner[3] + margin + 4]
          const old = difference(area[0], area[1], area[2], area[3])
          const fill0 = fill.slice()
          const stroke0 = stroke.slice()
          const oldPoints = [...sample(from, a), ...sample(a, b)]
          const kept = { segs: sp.segs.slice(), home: home[s].slice(), start: { ...sp.start }, homeStart: { ...homeStart[s] } }
          // Remove the anchor at the end of segment `k`.
          if (k2 === 0) {
            // The closing anchor goes: the path now starts where its last remaining segment ends.
            sp.segs[0] = merged
            home[s][0] = kept.home[0]
            sp.segs.splice(k, 1)
            home[s].splice(k, 1)
            const last = sp.segs[sp.segs.length - 1]
            sp.start = { x: last.x, y: last.y }
          } else {
            sp.segs.splice(k, 2, merged)
            home[s].splice(k, 2, kept.home[k2])
          }
          redraw()
          let best = difference(area[0], area[1], area[2], area[3])
          for (const step of [3, 1.5, 0.75]) {
            for (let round = 0; round < 2; round++) {
              for (const handle of [1, 2] as const) {
                for (const [mx, my] of MOVES) {
                  const hx = (handle === 1 ? merged.x1 : merged.x2) + mx * step
                  const hy = (handle === 1 ? merged.y1 : merged.y2) + my * step
                  if (hx < inner[0] - 4 || hx > inner[2] + 4 || hy < inner[1] - 4 || hy > inner[3] + 4) continue
                  const undo = handle === 1 ? [merged.x1, merged.y1] : [merged.x2, merged.y2]
                  if (handle === 1) [merged.x1, merged.y1] = [hx, hy]
                  else [merged.x2, merged.y2] = [hx, hy]
                  redraw()
                  const e = difference(area[0], area[1], area[2], area[3])
                  if (e < best) best = e
                  else if (handle === 1) [merged.x1, merged.y1] = undo
                  else [merged.x2, merged.y2] = undo
                }
              }
            }
          }
          redraw()
          // A faint shape can be stretched a long way for little change in the picture, so
          // the new curve must also stay close to the two it replaces.
          if (best <= old + tolerance && apart(oldPoints, sample(from, merged)) <= maxDrift) continue
          sp.segs = kept.segs
          home[s] = kept.home
          sp.start = kept.start
          homeStart[s] = kept.homeStart
          fill.set(fill0)
          stroke.set(stroke0)
          k++
        }
      })
      redraw()
      polish([0.5, 0.25])
    }

    const form = options.forms?.get(first.element.id)
    const forced = options.forceEllipse?.has(first.element.id) ?? false
    if ((form === 'ellipse' || forced) && fillLayer && subpaths.length === 1 && subpaths[0].closed !== false) {
      // Start from the moments of the current shape, then adjust centre, radii and tilt against the picture.
      redraw()
      const free = whole()
      const keep = subpaths[0]
      let n = 0
      let mx = 0
      let my = 0
      for (let p = 0; p < size; p++) {
        if (!fill[p]) continue
        n++
        mx += p % win.width
        my += Math.floor(p / win.width)
      }
      if (n > 0) {
        mx /= n
        my /= n
        let sxx = 0
        let syy = 0
        let sxy = 0
        for (let p = 0; p < size; p++) {
          if (!fill[p]) continue
          const dx = (p % win.width) - mx
          const dy = Math.floor(p / win.width) - my
          sxx += dx * dx
          syy += dy * dy
          sxy += dx * dy
        }
        const spread = Math.hypot((sxx - syy) / 2 / n, sxy / n)
        const mean = (sxx + syy) / 2 / n
        // cx, cy, rx, ry in pixels; tilt in radians.
        const e = [(win.x + mx + 0.5) / scale, (win.y + my + 0.5) / scale, (2 * Math.sqrt(mean + spread)) / scale, (2 * Math.sqrt(Math.max(mean - spread, 0.25))) / scale, 0.5 * Math.atan2(2 * sxy, sxx - syy)]
        const place = () => {
          subpaths[0] = ellipsePath(e[0], e[1], e[2], e[3], (e[4] * 180) / Math.PI)
          redraw()
          return whole()
        }
        let best = place()
        for (const [step, turn] of [[2, 0.14], [1, 0.07], [0.5, 0.035], [0.25, 0.017]]) {
          for (let round = 0; round < 3; round++) {
            for (let k = 0; k < 5; k++) {
              for (const sign of [1, -1]) {
                const d = (k === 4 ? turn : step) * sign
                e[k] += d
                if (e[2] < 1 || e[3] < 1) {
                  e[k] -= d
                  continue
                }
                const now = place()
                if (now < best - 1e-6) best = now
                else e[k] -= d
              }
            }
          }
        }
        place()
        if (forced || best <= free * 1.03 + 2000) {
          ellipseOf.set(subpaths, { cx: e[0], cy: e[1], rx: e[2], ry: e[3], rotation: (e[4] * 180) / Math.PI })
          report.ellipses.push(first.element.id)
        } else {
          subpaths[0] = keep
          redraw()
          report.ellipsesRejected.push(first.element.id)
        }
      }
    } else if (form === 'smooth') {
      // At each anchor, line the two handles up so the curve passes through without a
      // corner; keep the corner where the picture clearly has one.
      for (const sp of subpaths) {
        if (sp.closed === false) continue
        const n = sp.segs.length
        for (let k = 0; k < n; k++) {
          const seg = sp.segs[k] as Cubic
          const next = sp.segs[(k + 1) % n] as Cubic
          const ax = seg.x2 - seg.x
          const ay = seg.y2 - seg.y
          const bx = next.x1 - seg.x
          const by = next.y1 - seg.y
          const la = Math.hypot(ax, ay)
          const lb = Math.hypot(bx, by)
          if (la < 0.5 || lb < 0.5) continue
          // Already straight through.
          if ((-ax * bx - ay * by) / (la * lb) > 0.996) continue
          const b = boxOf(sp, [k, (k + 1) % n], margin + 4)
          const old = difference(b[0], b[1], b[2], b[3])
          const undo = [seg.x2, seg.y2, next.x1, next.y1]
          const fill0 = fill.slice()
          const stroke0 = stroke.slice()
          const through = Math.atan2(by / lb - ay / la, bx / lb - ax / la)
          const aim = (angle: number) => {
            seg.x2 = seg.x - Math.cos(angle) * la
            seg.y2 = seg.y - Math.sin(angle) * la
            next.x1 = seg.x + Math.cos(angle) * lb
            next.y1 = seg.y + Math.sin(angle) * lb
            redraw()
            return difference(b[0], b[1], b[2], b[3])
          }
          let best = Infinity
          let bestAngle = through
          for (const offset of [0, 0.15, -0.15, 0.3, -0.3]) {
            const now = aim(through + offset)
            if (now < best) {
              best = now
              bestAngle = through + offset
            }
          }
          if (best <= old + tolerance) {
            aim(bestAngle)
            report.cornersSmoothed++
          } else {
            ;[seg.x2, seg.y2, next.x1, next.y1] = undo
            fill.set(fill0)
            stroke.set(stroke0)
          }
        }
      }
    }

    redraw()
    sumBefore += start
    sumAfter += whole()
    samples += size * 3
  }

  // Write the fitted geometry back; sharers get their own copy of the path.
  for (const layer of layers) {
    const ellipse = ellipseOf.get(layer.subpaths)
    layer.element.geometry = ellipse ? { kind: 'ellipse', ...ellipse } : { kind: 'path', subpaths: layer.subpaths.map(fromCubics) }
  }
  report.differenceBefore = samples ? sumBefore / samples : 0
  report.differenceAfter = samples ? sumAfter / samples : 0
  report.anchorsAfter = rebuildStats(doc).anchors
  return { doc, report }
}

function draw(layer: Layer, win: Window, out: Uint8Array): void {
  if (layer.width > 0) strokeMask(layer.subpaths, layer.width, win, out)
  else fillMask(layer.subpaths, win, out)
}

/** A copy of the subpath with every segment a cubic and, when closed, a final segment back to the start. */
function toCubics(sp: Subpath): Subpath {
  const segs: Segment[] = []
  let x = sp.start.x
  let y = sp.start.y
  const line = (tx: number, ty: number): Cubic => ({ t: 'C', x1: x + (tx - x) / 3, y1: y + (ty - y) / 3, x2: x + (2 * (tx - x)) / 3, y2: y + (2 * (ty - y)) / 3, x: tx, y: ty })
  for (const seg of sp.segs) {
    segs.push(seg.t === 'L' ? line(seg.x, seg.y) : { ...seg })
    x = seg.x
    y = seg.y
  }
  const closed = sp.closed !== false
  if (closed && segs.length && Math.hypot(x - sp.start.x, y - sp.start.y) > 0.02) segs.push(line(sp.start.x, sp.start.y))
  if (closed && segs.length) {
    const last = segs[segs.length - 1]
    last.x = sp.start.x
    last.y = sp.start.y
  }
  return closed ? { start: { ...sp.start }, segs } : { start: { ...sp.start }, segs, closed: false }
}

/** A copy with cubics that are really straight lines written as lines again. */
function fromCubics(sp: Subpath): Subpath {
  let x = sp.start.x
  let y = sp.start.y
  const segs: Segment[] = sp.segs.map((seg) => {
    const from = { x, y }
    x = seg.x
    y = seg.y
    if (seg.t === 'L') return { ...seg }
    const straight =
      Math.hypot(seg.x1 - (from.x + (seg.x - from.x) / 3), seg.y1 - (from.y + (seg.y - from.y) / 3)) < 0.01 &&
      Math.hypot(seg.x2 - (from.x + (2 * (seg.x - from.x)) / 3), seg.y2 - (from.y + (2 * (seg.y - from.y)) / 3)) < 0.01
    return straight ? { t: 'L', x: seg.x, y: seg.y } : { ...seg }
  })
  return sp.closed === false ? { start: { ...sp.start }, segs, closed: false } : { start: { ...sp.start }, segs }
}

/** Points along one cubic from `from`. */
function sample(from: Point, seg: Cubic): Point[] {
  const out: Point[] = []
  for (let k = 0; k <= 12; k++) {
    const t = k / 12
    const u = 1 - t
    out.push({
      x: u * u * u * from.x + 3 * u * u * t * seg.x1 + 3 * u * t * t * seg.x2 + t * t * t * seg.x,
      y: u * u * u * from.y + 3 * u * u * t * seg.y1 + 3 * u * t * t * seg.y2 + t * t * t * seg.y,
    })
  }
  return out
}

/** The greatest distance from a point of either set to the nearest point of the other. */
function apart(a: Point[], b: Point[]): number {
  const oneWay = (from: Point[], to: Point[]) => Math.max(...from.map((p) => Math.min(...to.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))))
  return Math.max(oneWay(a, b), oneWay(b, a))
}

/** The picture as RGB at `scale` samples per pixel, bilinear, with transparency shown over white. */
function upsample(image: RasterImage, scale: number): Uint8Array {
  const { width: w, height: h, data } = image
  const W = w * scale
  const H = h * scale
  const out = new Uint8Array(W * H * 3)
  const channel = (x: number, y: number, c: number) => {
    const p = (y * w + x) * 4
    const alpha = data[p + 3] / 255
    return data[p + c] * alpha + 255 * (1 - alpha)
  }
  for (let j = 0; j < H; j++) {
    const fy = Math.min(h - 1, Math.max(0, (j + 0.5) / scale - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(h - 1, y0 + 1)
    const ty = fy - y0
    for (let i = 0; i < W; i++) {
      const fx = Math.min(w - 1, Math.max(0, (i + 0.5) / scale - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(w - 1, x0 + 1)
      const tx = fx - x0
      for (let c = 0; c < 3; c++) {
        const top = channel(x0, y0, c) * (1 - tx) + channel(x1, y0, c) * tx
        const bottom = channel(x0, y1, c) * (1 - tx) + channel(x1, y1, c) * tx
        out[(j * W + i) * 3 + c] = Math.round(top * (1 - ty) + bottom * ty)
      }
    }
  }
  return out
}
