import type { PlanarMap } from './planarMap'
import type { EdgeSamples } from './samples'

/** Open edges with at most this many cracks between two junctions are collapsed to a point. */
const MAX_COLLAPSED_CRACKS = 4
/** Samples this close to an edge's end are too contaminated to estimate its direction from. */
const END_SKIP = 2
const END_WINDOW = 6
/** A refined junction may not move further than this from where the pixels put it. */
const MAX_SHIFT = 2.5

export interface JunctionResult {
  /** Per edge: true when the edge has been collapsed and emits no geometry. */
  collapsed: boolean[]
}

/**
 * Places junctions, the points where three or more regions meet, and writes them
 * into the ends of each open edge's samples.
 *
 * On the pixel grid a junction sits on a pixel corner, up to a pixel away from where
 * the boundaries really cross. And where four regions meet at a point, the grid
 * usually shows two three-way junctions joined by an edge a few pixels long. So:
 *
 * 1. Very short edges between two junctions are collapsed, merging their ends.
 * 2. Each junction moves to the point closest to the lines of the edges arriving at
 *    it, each line taken from that edge's samples a little way back from the end.
 *
 * Junctions on the image border stay on the border.
 */
export function placeJunctions(map: PlanarMap, samples: EdgeSamples[]): JunctionResult {
  const { width: w, height: h, edges } = map
  const vw = w + 1

  // Group junction vertices joined by collapsed edges.
  const group = new Map<number, number>()
  const find = (v: number): number => {
    let root = v
    while (group.get(root) !== root) root = group.get(root)!
    group.set(v, root)
    return root
  }
  const collapsed = edges.map(() => false)
  for (const edge of edges) {
    if (edge.closed) continue
    const a = edge.verts[0]
    const b = edge.verts[edge.verts.length - 1]
    if (!group.has(a)) group.set(a, a)
    if (!group.has(b)) group.set(b, b)
    if (a !== b && edge.verts.length - 1 <= MAX_COLLAPSED_CRACKS) {
      collapsed[edge.id] = true
      group.set(find(a), find(b))
    }
  }

  // Start each group at the centroid of its vertices, remembering border constraints.
  interface Junction {
    x: number
    y: number
    count: number
    fixedX: number | null
    fixedY: number | null
    // Normal equations for the point nearest to a set of lines.
    a00: number
    a01: number
    a11: number
    b0: number
    b1: number
    lines: number
  }
  const junctions = new Map<number, Junction>()
  for (const v of group.keys()) {
    const root = find(v)
    let j = junctions.get(root)
    if (!j) {
      j = { x: 0, y: 0, count: 0, fixedX: null, fixedY: null, a00: 0, a01: 0, a11: 0, b0: 0, b1: 0, lines: 0 }
      junctions.set(root, j)
    }
    const x = v % vw
    const y = (v - x) / vw
    j.x += x
    j.y += y
    j.count++
    if (x === 0 || x === w) j.fixedX = x
    if (y === 0 || y === h) j.fixedY = y
  }
  for (const j of junctions.values()) {
    j.x /= j.count
    j.y /= j.count
  }

  // Each surviving edge end contributes the line its samples follow near that end.
  for (const edge of edges) {
    if (edge.closed || collapsed[edge.id]) continue
    const s = samples[edge.id]
    const n = s.x.length
    if (n < 2 * (END_SKIP + END_WINDOW) + 2) continue
    for (const atStart of [true, false]) {
      const j = junctions.get(find(atStart ? edge.verts[0] : edge.verts[edge.verts.length - 1]))!
      let mx = 0
      let my = 0
      for (let k = 0; k < END_WINDOW; k++) {
        const i = atStart ? 1 + END_SKIP + k : n - 2 - END_SKIP - k
        mx += s.x[i]
        my += s.y[i]
      }
      mx /= END_WINDOW
      my /= END_WINDOW
      let sxx = 0
      let sxy = 0
      let syy = 0
      for (let k = 0; k < END_WINDOW; k++) {
        const i = atStart ? 1 + END_SKIP + k : n - 2 - END_SKIP - k
        sxx += (s.x[i] - mx) ** 2
        sxy += (s.x[i] - mx) * (s.y[i] - my)
        syy += (s.y[i] - my) ** 2
      }
      const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
      const dx = Math.cos(theta)
      const dy = Math.sin(theta)
      // Projector onto the line's normal: I - d d^T.
      const p00 = 1 - dx * dx
      const p01 = -dx * dy
      const p11 = 1 - dy * dy
      j.a00 += p00
      j.a01 += p01
      j.a11 += p11
      j.b0 += p00 * mx + p01 * my
      j.b1 += p01 * mx + p11 * my
      j.lines++
    }
  }

  for (const j of junctions.values()) {
    const det = j.a00 * j.a11 - j.a01 * j.a01
    // Needs at least two lines that are not nearly parallel.
    if (j.lines >= 2 && det > 0.05) {
      const x = (j.a11 * j.b0 - j.a01 * j.b1) / det
      const y = (j.a00 * j.b1 - j.a01 * j.b0) / det
      if (Math.hypot(x - j.x, y - j.y) <= MAX_SHIFT) {
        j.x = x
        j.y = y
      }
    }
    if (j.fixedX !== null) j.x = j.fixedX
    if (j.fixedY !== null) j.y = j.fixedY
  }

  for (const edge of edges) {
    if (edge.closed) continue
    const s = samples[edge.id]
    const start = junctions.get(find(edge.verts[0]))!
    const end = junctions.get(find(edge.verts[edge.verts.length - 1]))!
    s.x[0] = start.x
    s.y[0] = start.y
    s.x[s.x.length - 1] = end.x
    s.y[s.y.length - 1] = end.y
  }
  return { collapsed }
}
