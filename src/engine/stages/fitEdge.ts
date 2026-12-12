import type { Point, Segment } from '../model/document'
import type { Params } from '../params'
import { fitCubic, type CubicFit, type Vec } from './fitCurve'

export interface FittedEdge {
  start: Point
  /** Segments from `start` to the edge's end. For a closed edge the last one returns to `start`. */
  segs: Segment[]
  maxError: number
  sumSquares: number
  /** Number of sample points behind `sumSquares`. */
  samples: number
}

/** Samples on each side used to measure the turning angle at a point. */
const CORNER_WINDOW = 3
/** A straight run must be at least this long, in pixels, to be emitted as its own line. */
const MIN_RUN_LENGTH = 24
/** Closed loops with fewer samples than this are emitted as polygons. */
const MIN_LOOP_SAMPLES = 8
/** How far, in samples, a straight run may be shortened to let the neighbouring curve take over. */
const RUN_TRIMS = [0, 4, 8, 12, 16]
const WRAP_SAMPLES = RUN_TRIMS[RUN_TRIMS.length - 1]

/**
 * Fits lines and cubic Béziers to one edge's boundary samples.
 *
 * 1. Sharp corners are found from the turning angle and moved to the intersection of
 *    the straight sides that meet there, when both sides are straight.
 * 2. Between corners, long straight runs become line segments.
 * 3. What remains is curved: each stretch is covered by as few cubics as stay within
 *    tolerance, joined with a shared tangent, then re-spaced evenly if that still fits.
 */
export function fitEdge(
  xs: Float64Array,
  ys: Float64Array,
  closed: boolean,
  params: Params,
  /** Extra distance, in pixels, a corner may be moved to reach the intersection of its sides. */
  cornerSlack = 0,
): FittedEdge {
  const tolerance = params.tolerance
  const lineTolerance = tolerance / 2
  // Renderers quantize anti-aliasing coverage, which leaves about an eighth of a pixel
  // of noise on the samples. A straight run has to be allowed that much.
  const runTolerance = Math.min(lineTolerance, 0.15)
  const cornerLimit = (params.cornerThreshold * Math.PI) / 180

  let n = xs.length
  if (n === 0) throw new Error('Edge has no samples')
  if ((closed && n < MIN_LOOP_SAMPLES) || (!closed && n <= 2)) return polygon(xs, ys, closed)

  let px = Float64Array.from(xs)
  let py = Float64Array.from(ys)

  // 1. Corners.
  const { corners: found, angles } = detectCorners(px, py, closed, cornerLimit)
  const dropped = refineCorners(px, py, closed, found, runTolerance, cornerSlack)
  if (dropped.some((d) => d === 1)) {
    const keep: number[] = []
    for (let i = 0; i < n; i++) if (!dropped[i]) keep.push(i)
    const remap = new Int32Array(n).fill(-1)
    keep.forEach((old, index) => (remap[old] = index))
    px = Float64Array.from(keep, (i) => px[i])
    py = Float64Array.from(keep, (i) => py[i])
    for (let c = 0; c < found.length; c++) found[c] = remap[found[c]]
    n = keep.length
  }

  const out: Segment[] = []
  const stats = newStats()

  if (!closed) {
    const fitter = new SpanFitter(px, py, tolerance, lineTolerance, runTolerance, out, stats)
    const breaks = [0, ...found, n - 1]
    for (let k = 0; k + 1 < breaks.length; k++) fitter.span(breaks[k], breaks[k + 1], null, null)
    return { start: { x: px[0], y: py[0] }, segs: out, ...stats }
  }

  if (found.length > 0) {
    // Unroll the loop so it starts and ends on the first corner.
    const { ux, uy } = unroll(px, py, found[0])
    const fitter = new SpanFitter(ux, uy, tolerance, lineTolerance, runTolerance, out, stats)
    const breaks = found.map((c) => (c - found[0] + n) % n).sort((p, q) => p - q)
    breaks.push(n)
    for (let k = 0; k + 1 < breaks.length; k++) fitter.span(breaks[k], breaks[k + 1], null, null)
    return { start: { x: ux[0], y: uy[0] }, segs: out, ...stats }
  }

  // Smooth loop. Unroll from its most curved point, which cannot lie inside a straight
  // run, to find the runs; then start on a run boundary so that no line or arc is cut.
  let sharpest = 0
  for (let i = 1; i < n; i++) if (angles[i] > angles[sharpest]) sharpest = i
  let { ux, uy } = unroll(px, py, sharpest)
  const probe = new SpanFitter(ux, uy, tolerance, lineTolerance, runTolerance, [], newStats())
  const runs = probe.findRuns(0, n)
  const start = runs.length > 0 ? (sharpest + runs[0][0]) % n : 0

  // Curves only, starting from the rightmost point so that anchors land on the
  // extremes. At least four, as a designer would draw a closed shape.
  let rightmost = 0
  for (let i = 1; i < n; i++) if (px[i] > px[rightmost]) rightmost = i
  const curved = unroll(px, py, rightmost)
  const curvedFitter = new SpanFitter(curved.ux, curved.uy, tolerance, lineTolerance, runTolerance, [], newStats())
  curvedFitter.smoothLoop(n, 4)
  const curvedResult = { start: { x: curved.ux[0], y: curved.uy[0] }, segs: curvedFitter.out, ...curvedFitter.stats }
  if (runs.length === 0) return curvedResult

  // With straight runs as lines. Extra samples past the seam let the last curve run
  // on into the first line.
  ;({ ux, uy } = unroll(px, py, start, WRAP_SAMPLES))
  const fitter = new SpanFitter(ux, uy, tolerance, lineTolerance, runTolerance, out, stats)
  const seam = fitter.runDirection(0, runs[0][1] - runs[0][0])
  const first = fitter.span(0, n, seam, seam, true)
  // A nearly straight stretch of a curve also passes for a run. Lines are only
  // worth having when they do not cost extra segments.
  if (curvedResult.segs.length < out.length) return curvedResult
  return { start: { x: ux[first], y: uy[first] }, segs: out, ...stats }
}

function newStats() {
  return { maxError: 0, sumSquares: 0, samples: 0 }
}

function polygon(xs: Float64Array, ys: Float64Array, closed: boolean): FittedEdge {
  const segs: Segment[] = []
  for (let i = 1; i < xs.length; i++) segs.push({ t: 'L', x: xs[i], y: ys[i] })
  if (closed) segs.push({ t: 'L', x: xs[0], y: ys[0] })
  return { start: { x: xs[0], y: ys[0] }, segs, maxError: 0, sumSquares: 0, samples: 0 }
}

/**
 * Copies a closed loop starting at `start`, repeating the first point at the end,
 * followed by `extra` more samples from the next lap.
 */
function unroll(px: Float64Array, py: Float64Array, start: number, extra = 0): { ux: Float64Array; uy: Float64Array } {
  const n = px.length
  const ux = new Float64Array(n + 1 + extra)
  const uy = new Float64Array(n + 1 + extra)
  for (let i = 0; i <= n + extra; i++) {
    ux[i] = px[(start + i) % n]
    uy[i] = py[(start + i) % n]
  }
  return { ux, uy }
}

/** Turning angle at every sample, and the samples that are sharp corners. */
function detectCorners(
  px: Float64Array,
  py: Float64Array,
  closed: boolean,
  limit: number,
): { corners: number[]; angles: Float64Array } {
  const n = px.length
  const angles = new Float64Array(n)
  const reach = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const k = closed ? Math.min(CORNER_WINDOW, Math.floor((n - 1) / 2)) : Math.min(CORNER_WINDOW, i, n - 1 - i)
    reach[i] = k
    if (k < 2) continue
    const before = closed ? (i - k + n) % n : i - k
    const after = closed ? (i + k) % n : i + k
    const ax = px[i] - px[before]
    const ay = py[i] - py[before]
    const bx = px[after] - px[i]
    const by = py[after] - py[i]
    angles[i] = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by))
  }
  const corners: number[] = []
  for (let i = 0; i < n; i++) {
    if (angles[i] <= limit) continue
    let isPeak = true
    for (let k = 1; k <= reach[i] && isPeak; k++) {
      const before = closed ? (i - k + n) % n : i - k
      const after = closed ? (i + k) % n : i + k
      // Ties go to the earlier sample.
      if (before >= 0 && angles[before] >= angles[i]) isPeak = false
      if (after < n && angles[after] > angles[i]) isPeak = false
    }
    if (isPeak) corners.push(i)
  }
  return { corners, angles }
}

/**
 * Where two straight sides meet at a corner, moves the corner to their intersection
 * and marks the samples next to it for removal.
 *
 * Each side's line is fitted to the whole stretch up to the next corner, not just to
 * the samples beside this one: coverage quantization makes short stretches of a
 * shallow edge look like steps, and only a long fit sees through that.
 *
 * Samples near a corner are unreliable, because the coverage estimate assumes one
 * edge per pixel column and close to a corner the other side enters the picture. The
 * sharper the corner, the further that reaches, so more samples are set aside.
 */
function refineCorners(px: Float64Array, py: Float64Array, closed: boolean, corners: number[], straight: number, slack: number): Uint8Array {
  const n = px.length
  const dropped = new Uint8Array(n)
  const m = corners.length
  if (m === 0) return dropped
  const MARGIN = 8

  // Stretches between consecutive breakpoints. An open edge also has a stretch before
  // its first corner and after its last, bounded by its end junctions.
  const breaks = closed ? corners : [0, ...corners, n - 1]
  const stretchCount = closed ? m : breaks.length - 1
  const stretches: { interior: number; line: ReturnType<typeof fitLine> | null }[] = []
  for (let k = 0; k < stretchCount; k++) {
    const from = breaks[k]
    const to = closed ? breaks[(k + 1) % m] : breaks[k + 1]
    const interior = closed ? ((to - from + n) % n || n) - 1 : to - from - 1
    const margin = Math.min(MARGIN, Math.floor(interior / 4))
    const pts: number[] = []
    for (let i = 1 + margin; i <= interior - margin; i++) pts.push((from + i) % n)
    const line = pts.length >= 3 ? fitLine(px, py, pts) : null
    stretches.push({ interior, line: line && line.maxDeviation <= straight ? line : null })
  }

  const moved: { index: number; x: number; y: number }[] = []
  corners.forEach((c, k) => {
    const before = closed ? stretches[(k - 1 + m) % m] : stretches[k]
    const after = closed ? stretches[k] : stretches[k + 1]
    const p = before.line
    const q = after.line
    if (!p || !q) return
    const cross = p.dx * q.dy - p.dy * q.dx
    if (Math.abs(cross) < Math.sin((10 * Math.PI) / 180)) return
    const t = ((q.x - p.x) * q.dy - (q.y - p.y) * q.dx) / cross
    const x = p.x + t * p.dx
    const y = p.y + t * p.dy
    const between = Math.acos(Math.min(1, Math.abs(p.dx * q.dx + p.dy * q.dy)))
    const angle = Math.max(Math.min(between, Math.PI - between), 0.05)
    // The sharper the tip, the more of it rasterization cuts off.
    if (Math.hypot(x - px[c], y - py[c]) > Math.min(8, 1 + 0.75 / Math.tan(angle / 2)) + slack) return
    moved.push({ index: c, x, y })
    const skip = Math.min(10, Math.ceil(1 + 3 / Math.tan(angle)))
    for (let i = 1; i <= Math.min(skip, Math.floor(before.interior / 3)); i++) dropped[(c - i + n) % n] = 1
    for (let i = 1; i <= Math.min(skip, Math.floor(after.interior / 3)); i++) dropped[(c + i) % n] = 1
  })
  for (const mv of moved) {
    px[mv.index] = mv.x
    py[mv.index] = mv.y
  }
  return dropped
}

/** Total least-squares line through the listed points. */
function fitLine(px: Float64Array, py: Float64Array, indices: number[]) {
  let mx = 0
  let my = 0
  for (const i of indices) {
    mx += px[i]
    my += py[i]
  }
  mx /= indices.length
  my /= indices.length
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (const i of indices) {
    const dx = px[i] - mx
    const dy = py[i] - my
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const dx = Math.cos(theta)
  const dy = Math.sin(theta)
  let maxDeviation = 0
  for (const i of indices) {
    const d = Math.abs((px[i] - mx) * dy - (py[i] - my) * dx)
    if (d > maxDeviation) maxDeviation = d
  }
  return { x: mx, y: my, dx, dy, maxDeviation }
}

class SpanFitter {
  constructor(
    private px: Float64Array,
    private py: Float64Array,
    private tolerance: number,
    private lineTolerance: number,
    private runTolerance: number,
    public out: Segment[],
    public stats: { maxError: number; sumSquares: number; samples: number },
  ) {}

  /**
   * Fits points a..b. A null tangent means that end is a corner or a junction and is
   * left free; otherwise it is the unit direction of travel there.
   *
   * With `wrap`, a..b is a closed loop that starts on a straight run, and the curve
   * before the seam may run on past b into that first run. Returns the index of the
   * point the output starts from, which is `a` unless the first run was shortened.
   */
  span(a: number, b: number, startTangent: Vec | null, endTangent: Vec | null, wrap = false): number {
    if (b <= a) return a
    // A span between two corners that is straight within tolerance is one line.
    if (!startTangent && !endTangent) {
      const whole = this.deviation(a, b)
      if (whole.max <= this.lineTolerance) {
        this.line(b, whole)
        return a
      }
    }
    const runs = this.findRuns(a, b)
    if (runs.length === 0) {
      this.emit(this.plan(a, b, startTangent, endTangent, 1, false))
      return a
    }
    // A nearly straight stretch of a curve also passes for a run. Lines are only
    // worth having when they do not cost extra segments, so price the span as curves alone.
    const curvesOnly = wrap ? null : this.plan(a, b, startTangent, endTangent, 1, false)

    const starts = runs.map((run) => run[0])
    const ends = runs.map((run) => run[1])
    const directions = runs.map((run) => this.runDirection(run[0], run[1]))
    const wrapping = wrap && starts[0] === a
    const last = runs.length - 1

    // The curved gaps: before the first run, between runs, and after the last.
    //
    // A run found by "straight within tolerance" overshoots a little into the curve
    // on either side, where the curve has already begun to turn. A curve forced to
    // start there, heading in the line's direction, fits badly. So each gap tries
    // taking back a few samples from its neighbouring runs and keeps whichever
    // choice needs the fewest curves.
    const plans: (CurvePlan | null)[] = []
    for (let gap = 0; gap <= runs.length; gap++) {
      const before = gap - 1
      const after = gap <= last ? gap : wrapping ? 0 : -1
      const lo = before >= 0 ? ends[before] : a
      const hi = gap <= last ? starts[gap] : b
      if (hi <= lo) {
        plans.push(null)
        continue
      }
      const tangentIn = before >= 0 ? directions[before] : startTangent
      const tangentOut = after >= 0 ? directions[after] : endTangent
      let best: { plan: CurvePlan; trimBefore: number; trimAfter: number } | null = null
      for (const trim of RUN_TRIMS) {
        const trimBefore = before >= 0 ? Math.min(trim, (runs[before][1] - runs[before][0]) >> 2) : 0
        const trimAfter = after >= 0 ? Math.min(trim, (runs[after][1] - runs[after][0]) >> 2) : 0
        if (best && trimBefore === best.trimBefore && trimAfter === best.trimAfter) continue
        const plan = this.plan(lo - trimBefore, hi + trimAfter, tangentIn, tangentOut, 1, false)
        if (!best || plan.fits.length < best.plan.fits.length) best = { plan, trimBefore, trimAfter }
        if (best.plan.fits.length === 1) break
      }
      if (before >= 0) ends[before] -= best!.trimBefore
      if (after >= 0) starts[after] += best!.trimAfter
      plans.push(best!.plan)
    }

    const withLines = runs.length + plans.reduce((sum, plan) => sum + (plan ? plan.fits.length : 0), 0)
    if (curvesOnly && curvesOnly.fits.length < withLines) {
      this.emit(curvesOnly)
      return a
    }
    for (let k = 0; k <= last; k++) {
      if (plans[k]) this.emit(plans[k]!)
      this.line(ends[k], this.deviation(starts[k], ends[k]))
    }
    if (plans[runs.length]) this.emit(plans[runs.length]!)
    return wrapping ? starts[0] : a
  }

  /** Maximal straight runs within a..b that are long enough to stand as lines. */
  findRuns(a: number, b: number): [number, number][] {
    const runs: [number, number][] = []
    let i = a
    while (i < b) {
      // Gallop to bracket the furthest j with points i..j collinear, then bisect.
      let good = i + 1
      let step = 2
      let bad = -1
      while (good < b) {
        const probe = Math.min(b, i + step)
        if (this.deviation(i, probe).max <= this.runTolerance) {
          good = probe
          step *= 2
        } else {
          bad = probe
          break
        }
      }
      while (bad > good + 1) {
        const mid = (good + bad) >> 1
        if (this.deviation(i, mid).max <= this.runTolerance) good = mid
        else bad = mid
      }
      if (Math.hypot(this.px[good] - this.px[i], this.py[good] - this.py[i]) >= MIN_RUN_LENGTH && !this.bows(i, good)) {
        runs.push([i, good])
        i = good
      } else {
        i++
      }
    }
    return runs
  }

  /**
   * True when points i..j bow away from their chord like an arc. Any gentle arc is
   * straight within tolerance over a short enough chord, and the longest such chord
   * bows by about the tolerance. A real line does not bow at all, so comparing the
   * middle of the run with its ends tells the two apart.
   */
  private bows(i: number, j: number): boolean {
    const ax = this.px[i]
    const ay = this.py[i]
    const dx = this.px[j] - ax
    const dy = this.py[j] - ay
    const length2 = dx * dx + dy * dy
    const length = Math.sqrt(length2)
    let middle = 0
    let middleCount = 0
    let outer = 0
    let outerCount = 0
    for (let k = i + 1; k < j; k++) {
      const ex = this.px[k] - ax
      const ey = this.py[k] - ay
      const along = (ex * dx + ey * dy) / length2
      const signed = (ex * dy - ey * dx) / length
      if (along > 0.25 && along < 0.75) {
        middle += signed
        middleCount++
      } else {
        outer += signed
        outerCount++
      }
    }
    if (middleCount === 0 || outerCount === 0) return false
    // For a parabolic bow of height s, the middle half averages s/2 more than the outer quarters.
    const sagitta = 2 * (middle / middleCount - outer / outerCount)
    return Math.abs(sagitta) > this.runTolerance / 2
  }

  runDirection(i: number, j: number): Vec {
    return unit(this.px[j] - this.px[i], this.py[j] - this.py[i])
  }

  /** Fits an unrolled smooth loop of n samples (index 0 equals index n) with curves only. */
  smoothLoop(n: number, minPieces: number): void {
    this.emit(this.plan(0, n, null, null, minPieces, true))
  }

  /** Distance of points a..b from the chord a-b. */
  private deviation(a: number, b: number): { max: number; sumSquares: number } {
    const ax = this.px[a]
    const ay = this.py[a]
    const dx = this.px[b] - ax
    const dy = this.py[b] - ay
    const length = Math.hypot(dx, dy)
    let max = 0
    let sumSquares = 0
    for (let i = a + 1; i < b; i++) {
      const ex = this.px[i] - ax
      const ey = this.py[i] - ay
      const d = length === 0 ? Math.hypot(ex, ey) : Math.abs(ex * dy - ey * dx) / length
      sumSquares += d * d
      if (d > max) max = d
    }
    return { max, sumSquares }
  }

  private line(to: number, deviation: { max: number; sumSquares: number }): void {
    this.out.push({ t: 'L', x: this.px[to], y: this.py[to] })
    this.record(deviation.max, deviation.sumSquares, 0)
  }

  private record(max: number, sumSquares: number, samples: number): void {
    if (max > this.stats.maxError) this.stats.maxError = max
    this.stats.sumSquares += sumSquares
    this.stats.samples += samples
  }

  /**
   * Covers a..b with as few cubics as stay within tolerance.
   *
   * Tangents where two cubics join are not estimated from the samples, whose noise
   * would tilt them. Each cubic is fitted with a free far end, and the next one is
   * made to leave in the direction the previous one arrived. With `seamless`, a..b is
   * a closed loop: the first cubic also starts free, and the last is made to arrive
   * in the direction the first one left.
   */
  private plan(a: number, b: number, startTangent: Vec | null, endTangent: Vec | null, minPieces: number, seamless: boolean): CurvePlan {
    const { px, py, tolerance } = this

    /** Fits the given cut points in order. Returns null as soon as a piece misses tolerance. */
    const fitAll = (cuts: number[]): CubicFit[] | null => {
      const fits: CubicFit[] = []
      let tangent = startTangent
      let closing = endTangent
      for (let k = 0; k + 1 < cuts.length; k++) {
        const last = k + 2 === cuts.length
        const result = fitCubic(px, py, cuts[k], cuts[k + 1], tangent, last ? closing : null, tolerance)
        if (result.maxError > tolerance) return null
        fits.push(result)
        const c = result.cubic
        tangent = unit(c.x3 - c.x2, c.y3 - c.y2)
        if (k === 0 && seamless) closing = unit(c.x1 - c.x0, c.y1 - c.y0)
      }
      return fits
    }

    // Greedy: from each start, take the longest stretch that one cubic can cover.
    const cuts = [a]
    let fits: CubicFit[] = []
    let tangent = startTangent
    let closing = endTangent
    let s = a
    while (s < b) {
      let result = fitCubic(px, py, s, b, tangent, closing, tolerance)
      let e = b
      // A loop cannot be closed by a single cubic that also has to match its own start.
      if (result.maxError > tolerance || (seamless && s === a)) {
        let good = s + 1
        let goodFit = fitCubic(px, py, s, good, tangent, null, tolerance)
        let bad = b
        while (bad > good + 1) {
          const mid = (good + bad) >> 1
          const trial = fitCubic(px, py, s, mid, tangent, null, tolerance)
          if (trial.maxError <= tolerance) {
            good = mid
            goodFit = trial
          } else {
            bad = mid
          }
        }
        e = good
        result = goodFit
      }
      cuts.push(e)
      fits.push(result)
      const c = result.cubic
      tangent = unit(c.x3 - c.x2, c.y3 - c.y2)
      if (s === a && seamless) closing = unit(c.x1 - c.x0, c.y1 - c.y0)
      s = e
    }

    // The greedy cut leaves a short last piece, and is sometimes one piece more than
    // needed. Evenly spaced cuts look better, so use the fewest that fit.
    const greedy = cuts.length - 1
    const floor = Math.max(1, Math.min(minPieces, b - a))
    const arc = new Float64Array(b - a + 1)
    for (let i = a + 1; i <= b; i++) arc[i - a] = arc[i - a - 1] + Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1])
    for (let pieces = Math.max(floor, greedy - 2, seamless ? 2 : 1); pieces <= Math.max(greedy, floor); pieces++) {
      const even = [a]
      let i = a
      for (let k = 1; k < pieces; k++) {
        const target = (arc[b - a] * k) / pieces
        while (i < b && arc[i - a] < target) i++
        even.push(Math.max(i, even[even.length - 1] + 1))
      }
      even.push(b)
      if (!even.every((cut, index) => index === 0 || (cut > even[index - 1] && cut <= b))) continue
      const evenFits = fitAll(even)
      if (evenFits) {
        cuts.length = 0
        cuts.push(...even)
        fits = evenFits
        break
      }
    }

    return { cuts, fits }
  }

  private emit(plan: CurvePlan): void {
    for (let k = 0; k < plan.fits.length; k++) {
      const c = plan.fits[k].cubic
      this.out.push({ t: 'C', x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, x: c.x3, y: c.y3 })
      this.record(plan.fits[k].maxError, plan.fits[k].sumSquares, Math.max(0, plan.cuts[k + 1] - plan.cuts[k] - 1))
    }
  }
}

/** Cut points along a curved stretch and the cubic fitted between each pair. */
interface CurvePlan {
  cuts: number[]
  fits: CubicFit[]
}

function unit(x: number, y: number): Vec {
  const length = Math.hypot(x, y)
  return length === 0 ? { x: 1, y: 0 } : { x: x / length, y: y / length }
}
