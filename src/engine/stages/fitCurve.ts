/** Least-squares fitting of one cubic Bézier to a run of points. */

export interface Cubic {
  x0: number
  y0: number
  x1: number
  y1: number
  x2: number
  y2: number
  x3: number
  y3: number
}

export interface Vec {
  x: number
  y: number
}

export interface CubicFit {
  cubic: Cubic
  /** Largest distance from a point to the curve, in pixels. */
  maxError: number
  /** Sum of squared distances, for RMS reporting. */
  sumSquares: number
}

/**
 * Alternating between solving for control points and re-timing the samples converges
 * slowly on long arcs, so allow many rounds and stop when they no longer help.
 */
const MAX_ITERATIONS = 48

/**
 * Fits a cubic through points a..b (inclusive) of the given arrays. The curve starts
 * and ends exactly on the first and last point. `startTangent`, when given, is the
 * unit direction the curve must leave the first point in; `endTangent` is the unit
 * direction of travel at the last point. A null tangent leaves that end free, which
 * is right at a sharp corner.
 *
 * Stops early once the error is within `goodEnough`.
 */
export function fitCubic(
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  a: number,
  b: number,
  startTangent: Vec | null,
  endTangent: Vec | null,
  goodEnough: number,
): CubicFit {
  const count = b - a + 1
  const x0 = px[a]
  const y0 = py[a]
  const x3 = px[b]
  const y3 = py[b]

  // Chord-length parameters.
  const u = new Float64Array(count)
  for (let i = 1; i < count; i++) {
    u[i] = u[i - 1] + Math.hypot(px[a + i] - px[a + i - 1], py[a + i] - py[a + i - 1])
  }
  const length = u[count - 1]
  if (count === 2 || length === 0) {
    return { cubic: straight(x0, y0, x3, y3, startTangent, endTangent), maxError: 0, sumSquares: 0 }
  }
  for (let i = 1; i < count; i++) u[i] /= length

  let best: CubicFit | null = null
  let stalled = 0
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const cubic = solve(px, py, a, count, u, x0, y0, x3, y3, startTangent, endTangent, length)
    let maxSq = 0
    let sum = 0
    for (let i = 1; i < count - 1; i++) {
      const t = u[i]
      const s = 1 - t
      const bx = s * s * s * cubic.x0 + 3 * s * s * t * cubic.x1 + 3 * s * t * t * cubic.x2 + t * t * t * cubic.x3
      const by = s * s * s * cubic.y0 + 3 * s * s * t * cubic.y1 + 3 * s * t * t * cubic.y2 + t * t * t * cubic.y3
      const d = (bx - px[a + i]) ** 2 + (by - py[a + i]) ** 2
      sum += d
      if (d > maxSq) maxSq = d
    }
    const fit = { cubic, maxError: Math.sqrt(maxSq), sumSquares: sum }
    const improved = !best || fit.maxError < best.maxError * 0.99
    if (!best || fit.maxError < best.maxError) best = fit
    if (best.maxError <= goodEnough) break
    stalled = improved ? 0 : stalled + 1
    if (stalled >= 4) break
    reparameterize(cubic, px, py, a, count, u)
  }
  return best!
}

function straight(x0: number, y0: number, x3: number, y3: number, startTangent: Vec | null, endTangent: Vec | null): Cubic {
  const third = Math.hypot(x3 - x0, y3 - y0) / 3
  return {
    x0,
    y0,
    x1: startTangent ? x0 + startTangent.x * third : x0 + (x3 - x0) / 3,
    y1: startTangent ? y0 + startTangent.y * third : y0 + (y3 - y0) / 3,
    x2: endTangent ? x3 - endTangent.x * third : x3 - (x3 - x0) / 3,
    y2: endTangent ? y3 - endTangent.y * third : y3 - (y3 - y0) / 3,
    x3,
    y3,
  }
}

/**
 * Linear least squares for the two inner control points at fixed parameters. A
 * constrained end contributes one unknown (distance along its tangent); a free end
 * contributes two (the control point itself).
 */
function solve(
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  a: number,
  count: number,
  u: Float64Array,
  x0: number,
  y0: number,
  x3: number,
  y3: number,
  startTangent: Vec | null,
  endTangent: Vec | null,
  length: number,
): Cubic {
  const startUnknowns = startTangent ? 1 : 2
  const unknowns = startUnknowns + (endTangent ? 1 : 2)
  const ata = new Float64Array(unknowns * unknowns)
  const atb = new Float64Array(unknowns)
  const cx = new Float64Array(unknowns)
  const cy = new Float64Array(unknowns)

  for (let i = 1; i < count - 1; i++) {
    const t = u[i]
    const s = 1 - t
    const b0 = s * s * s
    const b1 = 3 * s * s * t
    const b2 = 3 * s * t * t
    const b3 = t * t * t
    cx.fill(0)
    cy.fill(0)
    let knownX = b0 * x0 + b3 * x3
    let knownY = b0 * y0 + b3 * y3
    if (startTangent) {
      cx[0] = b1 * startTangent.x
      cy[0] = b1 * startTangent.y
      knownX += b1 * x0
      knownY += b1 * y0
    } else {
      cx[0] = b1
      cy[1] = b1
    }
    if (endTangent) {
      // The control point lies behind the end point, against the direction of travel.
      cx[startUnknowns] = -b2 * endTangent.x
      cy[startUnknowns] = -b2 * endTangent.y
      knownX += b2 * x3
      knownY += b2 * y3
    } else {
      cx[startUnknowns] = b2
      cy[startUnknowns + 1] = b2
    }
    const rx = px[a + i] - knownX
    const ry = py[a + i] - knownY
    for (let r = 0; r < unknowns; r++) {
      atb[r] += cx[r] * rx + cy[r] * ry
      for (let c = 0; c < unknowns; c++) ata[r * unknowns + c] += cx[r] * cx[c] + cy[r] * cy[c]
    }
  }

  const z = solveLinear(ata, atb, unknowns)
  const fallback = straight(x0, y0, x3, y3, startTangent, endTangent)
  if (!z) return fallback

  let x1: number
  let y1: number
  let x2: number
  let y2: number
  if (startTangent) {
    // A handle that points backwards or runs away means the system was ill-conditioned.
    if (!(z[0] > 1e-6 * length && z[0] < 4 * length)) return fallback
    x1 = x0 + z[0] * startTangent.x
    y1 = y0 + z[0] * startTangent.y
  } else {
    x1 = z[0]
    y1 = z[1]
  }
  if (endTangent) {
    const alpha = z[startUnknowns]
    if (!(alpha > 1e-6 * length && alpha < 4 * length)) return fallback
    x2 = x3 - alpha * endTangent.x
    y2 = y3 - alpha * endTangent.y
  } else {
    x2 = z[startUnknowns]
    y2 = z[startUnknowns + 1]
  }
  const reach = 4 * length
  if (Math.hypot(x1 - x0, y1 - y0) > reach || Math.hypot(x2 - x3, y2 - y3) > reach) return fallback
  return { x0, y0, x1, y1, x2, y2, x3, y3 }
}

/** Gaussian elimination with partial pivoting. Returns null when the system is singular. */
function solveLinear(m: Float64Array, rhs: Float64Array, n: number): Float64Array | null {
  const a = Float64Array.from(m)
  const b = Float64Array.from(rhs)
  let scale = 0
  for (let i = 0; i < n; i++) scale = Math.max(scale, Math.abs(a[i * n + i]))
  if (scale === 0) return null
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r * n + col]) > Math.abs(a[pivot * n + col])) pivot = r
    if (Math.abs(a[pivot * n + col]) < 1e-10 * scale) return null
    if (pivot !== col) {
      for (let c = 0; c < n; c++) {
        const tmp = a[col * n + c]
        a[col * n + c] = a[pivot * n + c]
        a[pivot * n + c] = tmp
      }
      const tmp = b[col]
      b[col] = b[pivot]
      b[pivot] = tmp
    }
    for (let r = col + 1; r < n; r++) {
      const f = a[r * n + col] / a[col * n + col]
      if (f === 0) continue
      for (let c = col; c < n; c++) a[r * n + c] -= f * a[col * n + c]
      b[r] -= f * b[col]
    }
  }
  const z = new Float64Array(n)
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]
    for (let c = r + 1; c < n; c++) s -= a[r * n + c] * z[c]
    z[r] = s / a[r * n + r]
  }
  return z
}

/** One Newton step per point, moving each parameter toward the closest point on the curve. */
function reparameterize(c: Cubic, px: ArrayLike<number>, py: ArrayLike<number>, a: number, count: number, u: Float64Array): void {
  for (let i = 1; i < count - 1; i++) {
    const t = u[i]
    const s = 1 - t
    const bx = s * s * s * c.x0 + 3 * s * s * t * c.x1 + 3 * s * t * t * c.x2 + t * t * t * c.x3
    const by = s * s * s * c.y0 + 3 * s * s * t * c.y1 + 3 * s * t * t * c.y2 + t * t * t * c.y3
    const dx = 3 * (s * s * (c.x1 - c.x0) + 2 * s * t * (c.x2 - c.x1) + t * t * (c.x3 - c.x2))
    const dy = 3 * (s * s * (c.y1 - c.y0) + 2 * s * t * (c.y2 - c.y1) + t * t * (c.y3 - c.y2))
    const ddx = 6 * (s * (c.x2 - 2 * c.x1 + c.x0) + t * (c.x3 - 2 * c.x2 + c.x1))
    const ddy = 6 * (s * (c.y2 - 2 * c.y1 + c.y0) + t * (c.y3 - 2 * c.y2 + c.y1))
    const ex = bx - px[a + i]
    const ey = by - py[a + i]
    const denominator = dx * dx + dy * dy + ex * ddx + ey * ddy
    if (Math.abs(denominator) < 1e-12) continue
    const next = t - (ex * dx + ey * dy) / denominator
    u[i] = next < 0 ? 0 : next > 1 ? 1 : next
  }
}
