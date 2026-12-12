import type { RasterImage } from '../model/document'
import type { Params } from '../params'
import type { Segmentation } from './segment'

/** Straight (not premultiplied) sRGB, channels 0 to 255, alpha 0 to 255. */
export type Color4 = [number, number, number, number]

export interface FillStop {
  /** 0 to 1 along the gradient. */
  offset: number
  color: Color4
}

export type FillModel = (
  | { kind: 'flat'; color: Color4 }
  | { kind: 'linear'; x1: number; y1: number; x2: number; y2: number; stops: FillStop[] }
  | { kind: 'radial'; cx: number; cy: number; r: number; stops: FillStop[] }
) & {
  /** Root-mean-square distance, in 8-bit levels over all channels, between the model and the region's interior pixels. */
  residual: number
  /** True when no model fits within the allowed residual and the best available was used anyway. */
  approximated: boolean
}

/** At most this many interior pixels of a region are used to fit its fill. */
const MAX_SAMPLES = 1536
/** The first, coarse pass of each search looks at this many of them. */
const COARSE_SAMPLES = 384
/** Fewer interior pixels than this and a gradient is not attempted. */
const MIN_SAMPLES = 24
/** A region whose colours stay this close (RMS, 8-bit levels) to their mean is flat, whatever a gradient might gain. */
const FLAT_ENOUGH = 1.5
/** A gradient must leave less than this fraction of the flat model's residual to be worth having. */
const WORTHWHILE = 0.6
const PROFILE_BINS = 64

/**
 * Chooses a fill for every region: a flat colour, a linear gradient or a radial
 * gradient, whichever is simplest among those that fit.
 *
 * Fitting uses the region's interior pixels only, since boundary pixels are blends
 * with the neighbours. It is done on gamma-encoded sRGB values, the space in which
 * SVG interpolates between gradient stops, so that what is fitted is what a
 * renderer will draw. Coordinates are pixel centres in document space.
 */
export function fitFills(
  image: RasterImage,
  seg: Segmentation,
  params: Params,
  /** With `only`, fills already known; regions not in `only` keep theirs. */
  previous?: FillModel[],
  only?: Set<number>,
): FillModel[] {
  const { width: w, height: h, labels, regions } = seg
  const { data } = image
  const n = w * h

  // Pixel lists are only gathered for the regions that are going to be fitted.
  const wanted = new Uint8Array(regions.length)
  for (const region of regions) wanted[region.id] = previous && only && !only.has(region.id) ? 0 : 1

  // Interior pixels per region, in one pass.
  const interior: number[][] = regions.map(() => [])
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      // Pixels on the image border are left out too, so every interior pixel has four neighbours.
      if (x === 0 || y === 0 || x + 1 === w || y + 1 === h) continue
      const l = labels[p]
      if (!wanted[l] || labels[p - 1] !== l || labels[p + 1] !== l || labels[p - w] !== l || labels[p + w] !== l) continue
      interior[l].push(p)
    }
  }
  // Extent of each whole region, boundary pixels included, for placing gradient ends.
  const all: number[][] = regions.map(() => [])
  if (params.gradientSensitivity > 0) {
    for (let p = 0; p < n; p++) if (wanted[labels[p]]) all[labels[p]].push(p)
  }

  return regions.map((region) => {
    if (previous && only && !only.has(region.id)) return previous[region.id]
    const flatColor: Color4 = [region.color.r, region.color.g, region.color.b, region.color.a * 255]
    const flat = (residual: number, approximated: boolean): FillModel => ({ kind: 'flat', color: flatColor, residual, approximated })
    const pixels = interior[region.id]
    if (region.transparent || pixels.length < MIN_SAMPLES) return flat(0, false)
    // Residuals are judged against the region's own noise, which no fill can remove.
    const noise = regionNoise(data, w, pixels)
    const allowed = allowedResidual(params, noise)

    // Subsample large regions. A fixed stride through row-ordered pixels lines the
    // samples up in a few columns, which leaves a gradient's direction ambiguous, so
    // step through the list by the golden ratio instead: evenly spread, and the same
    // every run.
    const count = Math.min(pixels.length, MAX_SAMPLES)
    const xs = new Float64Array(count)
    const ys = new Float64Array(count)
    const cs = new Float64Array(count * 4)
    for (let i = 0; i < count; i++) {
      const p = count === pixels.length ? pixels[i] : pixels[Math.floor(((i * 0.6180339887498949) % 1) * pixels.length)]
      xs[i] = (p % w) + 0.5
      ys[i] = Math.floor(p / w) + 0.5
      cs[i * 4] = data[p * 4]
      cs[i * 4 + 1] = data[p * 4 + 1]
      cs[i * 4 + 2] = data[p * 4 + 2]
      cs[i * 4 + 3] = data[p * 4 + 3]
    }

    // Residual of the flat model, measured from the samples' own mean.
    const mean = [0, 0, 0, 0]
    for (let i = 0; i < count * 4; i++) mean[i & 3] += cs[i] / count
    let flatSquares = 0
    for (let i = 0; i < count * 4; i++) flatSquares += (cs[i] - mean[i & 3]) ** 2
    const flatResidual = Math.sqrt(flatSquares / count)
    if (params.gradientSensitivity <= 0 || flatResidual <= FLAT_ENOUGH + noise) return flat(flatResidual, false)

    const maxStops = Math.max(2, Math.round(params.gradientComplexity))
    const extent = all[region.id]
    const linear = fitLinear(xs, ys, cs, extent, w, maxStops, noise)
    // A radial gradient is only preferred when clearly better, and nothing can be
    // clearly better than a fit that is already down at the noise. Skipping the
    // radial search then saves most of the time spent on shaded artwork.
    const atNoiseFloor = linear.residual <= FLAT_ENOUGH + noise * 1.2
    const radial = atNoiseFloor ? linear : fitRadial(xs, ys, cs, extent, w, maxStops, noise)
    const best = radial.residual < linear.residual * 0.8 ? radial : linear
    if (best.residual <= allowed && best.residual < flatResidual * WORTHWHILE) {
      return { ...best, approximated: false }
    }
    // No gradient fits. The flat colour will do if the variation is slight; if not, say so.
    return flat(flatResidual, flatResidual > allowed)
  })
}

/**
 * Noise level inside a region: the typical colour distance (over all channels,
 * 8-bit levels) between an interior pixel and the mean of its four neighbours.
 *
 * That difference is zero in a flat area and in a smooth gradient alike, so what
 * is left is noise, such as JPEG compression artefacts. It is measured per region
 * because JPEG noise is uneven: strong around detail, absent in open background.
 * The median keeps a few stray edges from inflating it. Clean rendered artwork
 * measures 0.
 */
export function regionNoise(data: Uint8ClampedArray, w: number, interior: number[]): number {
  const count = Math.min(interior.length, 1024)
  if (count === 0) return 0
  const distances = new Float64Array(count)
  for (let k = 0; k < count; k++) {
    const p = count === interior.length ? interior[k] : interior[Math.floor(((k * 0.6180339887498949) % 1) * interior.length)]
    const i = p * 4
    let squares = 0
    for (let ch = 0; ch < 4; ch++) {
      const around = (data[i - 4 + ch] + data[i + 4 + ch] + data[i - w * 4 + ch] + data[i + w * 4 + ch]) / 4
      squares += (data[i + ch] - around) ** 2
    }
    distances[k] = Math.sqrt(squares)
  }
  distances.sort()
  // For noise spread evenly over the channels, the root mean square is about 1.125 times the median.
  return distances[count >> 1] * 1.125
}

/** The residual a fill may leave: the user's setting plus an allowance for the region's noise. */
export function allowedResidual(params: Params, noise: number): number {
  return params.gradientSensitivity + 1.5 * noise
}

/**
 * Colour of a fill at a point, written to `out` as premultiplied sRGB with
 * channels 0 to 1. A gradient is evaluated outside its region too, which is what
 * is wanted when reading a boundary pixel as a blend of two fills.
 */
export function fillColorAt(fill: FillModel, x: number, y: number, out: Float64Array | number[]): void {
  let c: Color4 | number[]
  if (fill.kind === 'flat') {
    c = fill.color
  } else {
    let u: number
    if (fill.kind === 'linear') {
      const dx = fill.x2 - fill.x1
      const dy = fill.y2 - fill.y1
      u = ((x - fill.x1) * dx + (y - fill.y1) * dy) / (dx * dx + dy * dy)
    } else {
      u = Math.hypot(x - fill.cx, y - fill.cy) / fill.r
    }
    c = stopColor(fill.stops, u)
  }
  const alpha = c[3] / 255
  out[0] = (c[0] / 255) * alpha
  out[1] = (c[1] / 255) * alpha
  out[2] = (c[2] / 255) * alpha
  out[3] = alpha
}

function stopColor(stops: FillStop[], u: number): number[] {
  if (u <= stops[0].offset) return stops[0].color
  const last = stops[stops.length - 1]
  if (u >= last.offset) return last.color
  let k = 1
  while (stops[k].offset < u) k++
  const a = stops[k - 1]
  const b = stops[k]
  const t = (u - a.offset) / (b.offset - a.offset)
  return [0, 1, 2, 3].map((ch) => a.color[ch] + t * (b.color[ch] - a.color[ch]))
}

type GradientFit = Extract<FillModel, { kind: 'linear' | 'radial' }>

/**
 * Residual of the best one-dimensional colour profile along parameter `t`: the
 * samples are binned by t and each is compared with its bin's mean colour. This
 * measures how well "colour depends only on t" holds, with no assumption about
 * the shape of the profile, so it works for any number of stops.
 */
function profileSquares(t: Float64Array, cs: Float64Array, count: number, lo: number, hi: number, sums: Float64Array, counts: Int32Array): number {
  const scale = hi > lo ? PROFILE_BINS / (hi - lo) : 0
  sums.fill(0)
  counts.fill(0)
  for (let i = 0; i < count; i++) {
    const b = Math.min(PROFILE_BINS - 1, Math.max(0, Math.floor((t[i] - lo) * scale)))
    counts[b]++
    sums[b * 4] += cs[i * 4]
    sums[b * 4 + 1] += cs[i * 4 + 1]
    sums[b * 4 + 2] += cs[i * 4 + 2]
    sums[b * 4 + 3] += cs[i * 4 + 3]
  }
  let squares = 0
  for (let i = 0; i < count; i++) {
    const b = Math.min(PROFILE_BINS - 1, Math.max(0, Math.floor((t[i] - lo) * scale)))
    for (let ch = 0; ch < 4; ch++) squares += (cs[i * 4 + ch] - sums[b * 4 + ch] / counts[b]) ** 2
  }
  return squares
}

function range(t: Float64Array, count = t.length): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < count; i++) {
    if (t[i] < lo) lo = t[i]
    if (t[i] > hi) hi = t[i]
  }
  return [lo, hi]
}

function fitLinear(xs: Float64Array, ys: Float64Array, cs: Float64Array, extent: number[], w: number, maxStops: number, noise: number): GradientFit {
  const count = xs.length
  const t = new Float64Array(count)
  const sums = new Float64Array(PROFILE_BINS * 4)
  const counts = new Int32Array(PROFILE_BINS)
  // The samples are in scattered order, so the first few hundred are themselves an
  // even sample: enough to find roughly the right direction before using them all.
  const coarse = Math.min(count, COARSE_SAMPLES)
  const cost = (theta: number, use = count): number => {
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    for (let i = 0; i < use; i++) t[i] = xs[i] * cos + ys[i] * sin
    const [lo, hi] = range(t, use)
    return profileSquares(t, cs, use, lo, hi, sums, counts)
  }

  // Scan every direction, then narrow in on the best. A direction and its opposite
  // describe the same gradient, so half a turn covers them all.
  const STEP = Math.PI / 36
  let best = 0
  let bestCost = Infinity
  for (let k = 0; k < 36; k++) {
    const c = cost(k * STEP, coarse)
    if (c < bestCost) {
      bestCost = c
      best = k * STEP
    }
  }
  let lo = best - STEP
  let hi = best + STEP
  for (let iteration = 0; iteration < 24; iteration++) {
    const a = lo + (hi - lo) / 3
    const b = hi - (hi - lo) / 3
    if (cost(a) < cost(b)) hi = b
    else lo = a
  }
  const theta = (lo + hi) / 2
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)

  // The gradient runs across the whole region, boundary pixels included.
  let tMin = Infinity
  let tMax = -Infinity
  for (const p of extent) {
    const v = ((p % w) + 0.5) * cos + (Math.floor(p / w) + 0.5) * sin
    if (v < tMin) tMin = v
    if (v > tMax) tMax = v
  }
  const span = tMax - tMin || 1
  const u = new Float64Array(count)
  for (let i = 0; i < count; i++) u[i] = (xs[i] * cos + ys[i] * sin - tMin) / span
  const { stops, residual } = fitStops(u, cs, maxStops, noise)
  return { kind: 'linear', x1: cos * tMin, y1: sin * tMin, x2: cos * tMax, y2: sin * tMax, stops, residual, approximated: false }
}

function fitRadial(xs: Float64Array, ys: Float64Array, cs: Float64Array, extent: number[], w: number, maxStops: number, noise: number): GradientFit {
  const count = xs.length
  const t = new Float64Array(count)
  const sums = new Float64Array(PROFILE_BINS * 4)
  const counts = new Int32Array(PROFILE_BINS)
  const cost = (cx: number, cy: number, use: number): number => {
    let hi = 0
    for (let i = 0; i < use; i++) {
      t[i] = Math.hypot(xs[i] - cx, ys[i] - cy)
      if (t[i] > hi) hi = t[i]
    }
    return profileSquares(t, cs, use, 0, hi, sums, counts)
  }

  // Start from the middle of the region and walk downhill, halving the step when stuck.
  const [x0, x1] = range(xs)
  const [y0, y1] = range(ys)
  let cx = (x0 + x1) / 2
  let cy = (y0 + y1) / 2
  // Large steps on a few hundred samples, then the last pixel or two on all of them.
  let use = Math.min(count, COARSE_SAMPLES)
  let current = cost(cx, cy, use)
  let step = Math.max(x1 - x0, y1 - y0) / 8
  while (step > 0.1) {
    if (use < count && step <= 2) {
      use = count
      current = cost(cx, cy, use)
    }
    let moved = false
    for (const [dx, dy] of [
      [step, 0],
      [-step, 0],
      [0, step],
      [0, -step],
    ]) {
      const c = cost(cx + dx, cy + dy, use)
      if (c < current) {
        current = c
        cx += dx
        cy += dy
        moved = true
      }
    }
    if (!moved) step /= 2
  }

  let r = 0
  for (const p of extent) r = Math.max(r, Math.hypot((p % w) + 0.5 - cx, Math.floor(p / w) + 0.5 - cy))
  r = r || 1
  const u = new Float64Array(count)
  for (let i = 0; i < count; i++) u[i] = Math.hypot(xs[i] - cx, ys[i] - cy) / r
  const { stops, residual } = fitStops(u, cs, maxStops, noise)
  return { kind: 'radial', cx, cy, r, stops, residual, approximated: false }
}

/**
 * Fits gradient stops to samples at positions u (0 to 1). Stop positions come from
 * simplifying the binned colour profile down to its corners. Stop colours are
 * then solved by least squares against every sample, which also extends the
 * profile correctly to the two ends, where there are no interior samples.
 */
function fitStops(u: Float64Array, cs: Float64Array, maxStops: number, noise: number): { stops: FillStop[]; residual: number } {
  const count = u.length
  // How far the profile may stray from the stops, in 8-bit levels. Noise makes the
  // profile itself wobble, and a stop should not be spent on a wobble.
  const TOLERANCE = 2 + noise / 2

  const sums = new Float64Array(PROFILE_BINS * 4)
  const counts = new Int32Array(PROFILE_BINS)
  const uSum = new Float64Array(PROFILE_BINS)
  for (let i = 0; i < count; i++) {
    const b = Math.min(PROFILE_BINS - 1, Math.max(0, Math.floor(u[i] * PROFILE_BINS)))
    counts[b]++
    uSum[b] += u[i]
    for (let ch = 0; ch < 4; ch++) sums[b * 4 + ch] += cs[i * 4 + ch]
  }
  const profile: { u: number; c: number[] }[] = []
  for (let b = 0; b < PROFILE_BINS; b++) {
    if (counts[b] > 0) profile.push({ u: uSum[b] / counts[b], c: [0, 1, 2, 3].map((ch) => sums[b * 4 + ch] / counts[b]) })
  }

  // Simplify the profile as a polyline: keep its two ends, then repeatedly keep the
  // point that lies furthest from the straight line between its kept neighbours.
  const kept = [0, profile.length - 1]
  while (kept.length < maxStops) {
    let worst = -1
    let worstDistance = TOLERANCE
    for (let s = 0; s + 1 < kept.length; s++) {
      const a = profile[kept[s]]
      const b = profile[kept[s + 1]]
      for (let k = kept[s] + 1; k < kept[s + 1]; k++) {
        const t = (profile[k].u - a.u) / (b.u - a.u)
        const d = Math.hypot(...profile[k].c.map((v, ch) => v - (a.c[ch] + t * (b.c[ch] - a.c[ch]))))
        if (d > worstDistance) {
          worstDistance = d
          worst = k
        }
      }
    }
    if (worst < 0) break
    kept.push(worst)
    kept.sort((p, q) => p - q)
  }
  // The end stops sit at the ends of the gradient, a little beyond the outermost samples.
  const knots = kept.map((k, index) => (index === 0 ? 0 : index === kept.length - 1 ? 1 : profile[k].u))
  return solveStops(u, cs, knots)
}

/** Least-squares stop colours at fixed positions, and the residual they leave. */
function solveStops(u: Float64Array, cs: Float64Array, knots: number[]): { stops: FillStop[]; residual: number } {
  const count = u.length
  const m = knots.length
  const ata = new Float64Array(m * m)
  const atb = new Float64Array(m * 4)
  const weights = (v: number): [number, number] => {
    // Index of the segment containing v, and the weight of its right-hand knot.
    let k = 0
    while (k < m - 2 && knots[k + 1] < v) k++
    const t = Math.min(1, Math.max(0, (v - knots[k]) / (knots[k + 1] - knots[k])))
    return [k, t]
  }
  for (let i = 0; i < count; i++) {
    const [k, t] = weights(u[i])
    const a = 1 - t
    ata[k * m + k] += a * a
    ata[k * m + k + 1] += a * t
    ata[(k + 1) * m + k] += a * t
    ata[(k + 1) * m + k + 1] += t * t
    for (let ch = 0; ch < 4; ch++) {
      atb[k * 4 + ch] += a * cs[i * 4 + ch]
      atb[(k + 1) * 4 + ch] += t * cs[i * 4 + ch]
    }
  }
  // A little regularization keeps a stop with almost no samples near it from running away.
  for (let k = 0; k < m; k++) ata[k * m + k] += 1e-6 * count

  const colors: number[][] = knots.map(() => [0, 0, 0, 0])
  for (let ch = 0; ch < 4; ch++) {
    const a = Float64Array.from(ata)
    const b = new Float64Array(m)
    for (let k = 0; k < m; k++) b[k] = atb[k * 4 + ch]
    // The matrix is symmetric, positive definite and tridiagonal: plain elimination is stable.
    for (let k = 0; k + 1 < m; k++) {
      const f = a[(k + 1) * m + k] / a[k * m + k]
      a[(k + 1) * m + k + 1] -= f * a[k * m + k + 1]
      b[k + 1] -= f * b[k]
    }
    for (let k = m - 1; k >= 0; k--) {
      const next = k + 1 < m ? a[k * m + k + 1] * colors[k + 1][ch] : 0
      colors[k][ch] = (b[k] - next) / a[k * m + k]
    }
  }
  const stops: FillStop[] = knots.map((offset, k) => ({
    offset,
    color: colors[k].map((v) => Math.min(255, Math.max(0, v))) as Color4,
  }))

  let squares = 0
  for (let i = 0; i < count; i++) {
    const model = stopColor(stops, u[i])
    for (let ch = 0; ch < 4; ch++) squares += (cs[i * 4 + ch] - model[ch]) ** 2
  }
  return { stops, residual: Math.sqrt(squares / count) }
}
