import type { Segmentation } from './segment'

/**
 * A boundary between exactly two regions, traced along the cracks between pixels.
 * Both regions reference the same edge, so after curve fitting they share geometry.
 */
export interface Edge {
  id: number
  /** A loop with no junction on it. */
  closed: boolean
  /**
   * Grid vertices along the edge, as indices y * (width + 1) + x. An open edge lists
   * both end junctions; a closed edge lists each vertex once and wraps around.
   */
  verts: Int32Array
  /** Region on the left when walking the vertices in order (-1 is outside the image). */
  left: number
  right: number
}

/** A closed boundary of one region: edges walked with the region on the left. */
export interface Loop {
  /** Half-edges, each `edgeId * 2 + (1 if walked backwards)`. */
  halfEdges: number[]
  /** Unsigned area enclosed, in pixels. */
  area: number
}

export interface Face {
  outer: Loop
  holes: Loop[]
}

export interface PlanarMap {
  width: number
  height: number
  edges: Edge[]
  /** Indexed by region id. */
  faces: Face[]
}

// Directions: 0 east, 1 south, 2 west, 3 north (y grows downward).
const DX = [1, 0, -1, 0]
const DY = [0, 1, 0, -1]

export function buildPlanarMap(seg: Segmentation): PlanarMap {
  const { width: w, height: h, labels } = seg
  const vw = w + 1

  const labelAt = (x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? -1 : labels[y * w + x])

  /** Is there a boundary crack leaving vertex (vx, vy) in direction d? */
  const hasCrack = (vx: number, vy: number, d: number): boolean => {
    switch (d) {
      case 0:
        return vx < w && labelAt(vx, vy - 1) !== labelAt(vx, vy)
      case 1:
        return vy < h && labelAt(vx - 1, vy) !== labelAt(vx, vy)
      case 2:
        return vx > 0 && labelAt(vx - 1, vy - 1) !== labelAt(vx - 1, vy)
      default:
        return vy > 0 && labelAt(vx - 1, vy - 1) !== labelAt(vx, vy - 1)
    }
  }
  const degree = (vx: number, vy: number): number =>
    (hasCrack(vx, vy, 0) ? 1 : 0) + (hasCrack(vx, vy, 1) ? 1 : 0) + (hasCrack(vx, vy, 2) ? 1 : 0) + (hasCrack(vx, vy, 3) ? 1 : 0)

  // Visited flags per crack: horizontal cracks keyed by their west vertex, vertical by their north vertex.
  const seenH = new Uint8Array(vw * (h + 1))
  const seenV = new Uint8Array(vw * (h + 1))
  const crackSeen = (vx: number, vy: number, d: number, mark: boolean): boolean => {
    const horizontal = d === 0 || d === 2
    const x = d === 2 ? vx - 1 : vx
    const y = d === 3 ? vy - 1 : vy
    const flags = horizontal ? seenH : seenV
    const was = flags[y * vw + x] === 1
    if (mark) flags[y * vw + x] = 1
    return was
  }

  /** Labels of the pixels to the left and right of the crack leaving (vx, vy) in direction d. */
  const sides = (vx: number, vy: number, d: number): [number, number] => {
    switch (d) {
      case 0:
        return [labelAt(vx, vy - 1), labelAt(vx, vy)]
      case 1:
        return [labelAt(vx, vy), labelAt(vx - 1, vy)]
      case 2:
        return [labelAt(vx - 1, vy), labelAt(vx - 1, vy - 1)]
      default:
        return [labelAt(vx - 1, vy - 1), labelAt(vx, vy - 1)]
    }
  }

  const edges: Edge[] = []
  // For open edges: direction of the first crack, and direction of travel on arriving at the end.
  const startDir: number[] = []
  const endDir: number[] = []
  /** (junction vertex, direction) -> half-edge that leaves the junction that way. */
  const leaving = new Map<number, number>()

  const trace = (sx: number, sy: number, d0: number, fromJunction: boolean) => {
    const verts: number[] = [sy * vw + sx]
    const [left, right] = sides(sx, sy, d0)
    let x = sx
    let y = sy
    let d = d0
    for (;;) {
      crackSeen(x, y, d, true)
      x += DX[d]
      y += DY[d]
      if (fromJunction ? degree(x, y) >= 3 : x === sx && y === sy) break
      verts.push(y * vw + x)
      // Degree-2 vertex: continue along the one crack that is not the way we came.
      const back = (d + 2) % 4
      let next = -1
      for (let nd = 0; nd < 4; nd++) {
        if (nd !== back && hasCrack(x, y, nd)) {
          next = nd
          break
        }
      }
      if (next < 0) throw new Error(`Boundary dead-ends at vertex (${x}, ${y})`)
      d = next
    }
    const id = edges.length
    if (fromJunction) {
      verts.push(y * vw + x)
      leaving.set((sy * vw + sx) * 4 + d0, id * 2)
      leaving.set((y * vw + x) * 4 + ((d + 2) % 4), id * 2 + 1)
    }
    edges.push({ id, closed: !fromJunction, verts: Int32Array.from(verts), left, right })
    startDir.push(d0)
    endDir.push(d)
  }

  // Edges that start at junctions (vertices where three or four cracks meet).
  for (let vy = 0; vy <= h; vy++) {
    for (let vx = 0; vx <= w; vx++) {
      if (degree(vx, vy) < 3) continue
      for (let d = 0; d < 4; d++) {
        if (hasCrack(vx, vy, d) && !crackSeen(vx, vy, d, false)) trace(vx, vy, d, true)
      }
    }
  }
  // Whatever is left are closed loops that touch no junction.
  for (let vy = 0; vy <= h; vy++) {
    for (let vx = 0; vx <= w; vx++) {
      for (const d of [0, 1]) {
        if (hasCrack(vx, vy, d) && !crackSeen(vx, vy, d, false)) trace(vx, vy, d, false)
      }
    }
  }

  // Link half-edges into loops, region by region.
  const halfLeft = (half: number): number => {
    const e = edges[half >> 1]
    return half & 1 ? e.right : e.left
  }
  const nextHalf = (half: number): number => {
    const e = edges[half >> 1]
    if (e.closed) return half
    const backwards = (half & 1) === 1
    const v = backwards ? e.verts[0] : e.verts[e.verts.length - 1]
    const d = backwards ? (startDir[e.id] + 2) % 4 : endDir[e.id]
    const vx = v % vw
    const vy = (v - vx) / vw
    const region = halfLeft(half)
    // Pixels ahead of the arrival, on the left and on the right.
    let aheadLeft: number
    let aheadRight: number
    switch (d) {
      case 0:
        aheadLeft = labelAt(vx, vy - 1)
        aheadRight = labelAt(vx, vy)
        break
      case 1:
        aheadLeft = labelAt(vx, vy)
        aheadRight = labelAt(vx - 1, vy)
        break
      case 2:
        aheadLeft = labelAt(vx - 1, vy)
        aheadRight = labelAt(vx - 1, vy - 1)
        break
      default:
        aheadLeft = labelAt(vx - 1, vy - 1)
        aheadRight = labelAt(vx, vy - 1)
    }
    // Hug the region: turn left if possible, else go straight, else turn right. Turning
    // left first treats diagonal neighbours as unconnected, matching 4-connected regions.
    const nd = aheadLeft !== region ? (d + 3) % 4 : aheadRight !== region ? d : (d + 1) % 4
    const next = leaving.get(v * 4 + nd)
    if (next === undefined || halfLeft(next) !== region) {
      throw new Error(`Broken boundary topology at vertex (${vx}, ${vy})`)
    }
    return next
  }

  const signedArea = (halfEdges: number[]): number => {
    let twice = 0
    for (const half of halfEdges) {
      const e = edges[half >> 1]
      const v = e.verts
      const count = e.closed ? v.length : v.length - 1
      for (let i = 0; i < count; i++) {
        const a = v[i]
        const b = v[(i + 1) % v.length]
        const ax = a % vw
        const bx = b % vw
        const cross = ax * ((b - bx) / vw) - bx * ((a - ax) / vw)
        twice += half & 1 ? -cross : cross
      }
    }
    return twice / 2
  }

  const loopsByRegion: Loop[][] = seg.regions.map(() => [])
  const used = new Uint8Array(edges.length * 2)
  for (let half = 0; half < edges.length * 2; half++) {
    const region = halfLeft(half)
    if (used[half] || region < 0) continue
    const halfEdges: number[] = []
    let cur = half
    do {
      used[cur] = 1
      halfEdges.push(cur)
      cur = nextHalf(cur)
    } while (cur !== half)
    loopsByRegion[region].push({ halfEdges, area: Math.abs(signedArea(halfEdges)) })
  }

  const faces = loopsByRegion.map((loops, region) => {
    if (loops.length === 0) throw new Error(`Region ${region} has no boundary`)
    let outer = loops[0]
    for (const loop of loops) if (loop.area > outer.area) outer = loop
    return { outer, holes: loops.filter((loop) => loop !== outer) }
  })

  return { width: w, height: h, edges, faces }
}
