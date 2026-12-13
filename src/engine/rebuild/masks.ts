/**
 * Binary masks on a pixel grid, and the few morphological operations the rebuild
 * needs. A mask is a `Uint8Array` of `width * height` zeros and ones, row by row.
 */

export interface Grid {
  width: number
  height: number
}

export function area(mask: Uint8Array): number {
  let n = 0
  for (let p = 0; p < mask.length; p++) n += mask[p]
  return n
}

export function union(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length)
  for (let p = 0; p < a.length; p++) out[p] = a[p] | b[p]
  return out
}

/**
 * Chamfer distance from each set pixel to the nearest unset one; a set pixel beside
 * an unset one is 1. Unset pixels are 0. `edgeIsOutside` says whether the grid's
 * border counts as unset.
 */
export function distance(mask: Uint8Array, grid: Grid, edgeIsOutside = true): Float32Array {
  const { width: w, height: h } = grid
  const d = new Float32Array(w * h)
  const beyond = edgeIsOutside ? 1 : 1e9
  const at = (x: number, y: number, step: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return beyond
    return mask[y * w + x] ? d[y * w + x] + step : 1
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      if (mask[p]) d[p] = Math.min(1e9, at(x - 1, y, 1), at(x, y - 1, 1), at(x - 1, y - 1, 1.41), at(x + 1, y - 1, 1.41))
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x
      if (mask[p]) d[p] = Math.min(d[p], at(x + 1, y, 1), at(x, y + 1, 1), at(x + 1, y + 1, 1.41), at(x - 1, y + 1, 1.41))
    }
  }
  return d
}

/** Grows the mask by `radius` pixels. */
export function dilate(mask: Uint8Array, grid: Grid, radius: number): Uint8Array {
  const inverse = new Uint8Array(mask.length)
  for (let p = 0; p < mask.length; p++) inverse[p] = mask[p] ? 0 : 1
  const d = distance(inverse, grid, false)
  const out = new Uint8Array(mask.length)
  for (let p = 0; p < mask.length; p++) out[p] = mask[p] || d[p] <= radius ? 1 : 0
  return out
}

/** Shrinks the mask by `radius` pixels. The grid's border counts as outside. */
export function erode(mask: Uint8Array, grid: Grid, radius: number): Uint8Array {
  const d = distance(mask, grid)
  const out = new Uint8Array(mask.length)
  for (let p = 0; p < mask.length; p++) out[p] = mask[p] && d[p] - 0.5 >= radius ? 1 : 0
  return out
}

/** Fills notches and gaps up to about `2 * radius` wide. */
export function close(mask: Uint8Array, grid: Grid, radius: number): Uint8Array {
  return erode(dilate(mask, grid, radius), grid, radius)
}

/** Connected pieces of the mask (8-connected) with at least `minArea` pixels, largest first. */
export function components(mask: Uint8Array, grid: Grid, minArea = 1): Uint8Array[] {
  const { width: w, height: h } = grid
  const seen = new Uint8Array(mask.length)
  const found: { mask: Uint8Array; size: number }[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue
    const piece = new Uint8Array(mask.length)
    const queue = [start]
    seen[start] = 1
    let size = 0
    while (queue.length) {
      const p = queue.pop()!
      piece[p] = 1
      size++
      const x = p % w
      const y = (p - x) / w
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const q = ny * w + nx
          if (mask[q] && !seen[q]) {
            seen[q] = 1
            queue.push(q)
          }
        }
      }
    }
    if (size >= minArea) found.push({ mask: piece, size })
  }
  return found.sort((a, b) => b.size - a.size).map((f) => f.mask)
}

/** The mask plus every unset pixel that cannot be reached from the grid's border. */
export function fillHoles(mask: Uint8Array, grid: Grid): Uint8Array {
  const { width: w, height: h } = grid
  const outside = new Uint8Array(mask.length)
  const queue: number[] = []
  for (let x = 0; x < w; x++) queue.push(x, (h - 1) * w + x)
  for (let y = 0; y < h; y++) queue.push(y * w, y * w + w - 1)
  while (queue.length) {
    const p = queue.pop()!
    if (outside[p] || mask[p]) continue
    outside[p] = 1
    const x = p % w
    if (x > 0) queue.push(p - 1)
    if (x < w - 1) queue.push(p + 1)
    if (p >= w) queue.push(p - w)
    if (p < mask.length - w) queue.push(p + w)
  }
  const out = new Uint8Array(mask.length)
  for (let p = 0; p < mask.length; p++) out[p] = outside[p] ? 0 : 1
  return out
}

/** The filled convex hull of the mask's pixels. */
export function convexHull(mask: Uint8Array, grid: Grid): Uint8Array {
  const { width: w, height: h } = grid
  const points: [number, number][] = []
  for (let y = 0; y < h; y++) {
    let first = -1
    let last = -1
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue
      if (first < 0) first = x
      last = x
    }
    if (first < 0) continue
    points.push([first, y])
    if (last !== first) points.push([last, y])
  }
  if (points.length < 3) return mask.slice()
  points.sort((p, q) => p[0] - q[0] || p[1] - q[1])
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = []
  for (const p of points) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper: [number, number][] = []
  for (let k = points.length - 1; k >= 0; k--) {
    const p = points[k]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  const polygon = lower.slice(0, -1).concat(upper.slice(0, -1))
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let inside = true
      for (let k = 0; k < polygon.length && inside; k++) {
        if (cross(polygon[k], polygon[(k + 1) % polygon.length], [x, y]) < -1e-9) inside = false
      }
      if (inside) out[y * w + x] = 1
    }
  }
  return out
}

/** Thins the mask to lines one pixel wide (Zhang-Suen), keeping its connections. */
export function thin(mask: Uint8Array, grid: Grid): Uint8Array {
  const { width: w, height: h } = grid
  const t = mask.slice()
  const ring = (p: number) => {
    const x = p % w
    const y = (p - x) / w
    const get = (dx: number, dy: number) => (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h ? 0 : t[(y + dy) * w + x + dx])
    return [get(0, -1), get(1, -1), get(1, 0), get(1, 1), get(0, 1), get(-1, 1), get(-1, 0), get(-1, -1)]
  }
  for (let changed = true; changed; ) {
    changed = false
    for (const step of [0, 1]) {
      const remove: number[] = []
      for (let p = 0; p < t.length; p++) {
        if (!t[p]) continue
        const n = ring(p)
        const set = n[0] + n[1] + n[2] + n[3] + n[4] + n[5] + n[6] + n[7]
        if (set < 2 || set > 6) continue
        let transitions = 0
        for (let k = 0; k < 8; k++) if (!n[k] && n[(k + 1) % 8]) transitions++
        if (transitions !== 1) continue
        const ok = step === 0 ? n[0] * n[2] * n[4] === 0 && n[2] * n[4] * n[6] === 0 : n[0] * n[2] * n[6] === 0 && n[0] * n[4] * n[6] === 0
        if (ok) remove.push(p)
      }
      for (const p of remove) t[p] = 0
      if (remove.length) changed = true
    }
  }
  return t
}
