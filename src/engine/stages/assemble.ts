import type { Segment, Shape, Subpath, VectorDocument } from '../model/document'
import type { FittedEdge } from './fitEdge'
import type { Loop, PlanarMap } from './planarMap'
import type { Segmentation } from './segment'

/**
 * Builds the document: one shape per visible region, drawn back to front.
 *
 * A hole is dropped when everything inside it is opaque. The outer shape is then
 * painted underneath its contents, which avoids the hairline seams renderers draw
 * between abutting anti-aliased shapes, and saves the hole's anchors. A hole that
 * shows transparency, fully or partly, is kept.
 */
export function assemble(seg: Segmentation, map: PlanarMap, fitted: FittedEdge[]): VectorDocument {
  const { regions } = seg

  // Region adjacency, from the shared edges.
  const neighbours: Set<number>[] = regions.map(() => new Set())
  for (const edge of map.edges) {
    if (edge.left >= 0 && edge.right >= 0) {
      neighbours[edge.left].add(edge.right)
      neighbours[edge.right].add(edge.left)
    }
  }
  const acrossFrom = (half: number): number => {
    const edge = map.edges[half >> 1]
    return half & 1 ? edge.left : edge.right
  }
  const isOpaque = (region: number): boolean => regions[region].color.a >= 0.999

  /** True when every region enclosed by this hole of `owner` is opaque. */
  const holeIsCovered = (owner: number, hole: Loop): boolean => {
    const seen = new Set<number>()
    const stack: number[] = []
    for (const half of hole.halfEdges) {
      const inside = acrossFrom(half)
      if (inside >= 0 && !seen.has(inside)) {
        seen.add(inside)
        stack.push(inside)
      }
    }
    while (stack.length > 0) {
      const region = stack.pop()!
      if (!isOpaque(region)) return false
      for (const next of neighbours[region]) {
        if (next !== owner && !seen.has(next)) {
          seen.add(next)
          stack.push(next)
        }
      }
    }
    return true
  }

  const subpath = (loop: Loop): Subpath => {
    const segs: Segment[] = []
    let start = { x: 0, y: 0 }
    loop.halfEdges.forEach((half, index) => {
      const edge = fitted[half >> 1]
      const backwards = (half & 1) === 1
      if (index === 0) start = backwards ? endPoint(edge) : edge.start
      if (!backwards) segs.push(...edge.segs)
      else segs.push(...reversed(edge))
    })
    return { start, segs }
  }

  const order = regions
    .filter((region) => !region.transparent)
    .sort((a, b) => map.faces[b.id].outer.area - map.faces[a.id].outer.area)

  const shapes: Shape[] = order.map((region, index) => {
    const face = map.faces[region.id]
    const keptHoles = isOpaque(region.id) ? face.holes.filter((hole) => !holeIsCovered(region.id, hole)) : face.holes
    const loops = [face.outer, ...keptHoles]
    let max = 0
    let sumSquares = 0
    let samples = 0
    for (const loop of loops) {
      for (const half of loop.halfEdges) {
        const edge = fitted[half >> 1]
        max = Math.max(max, edge.maxError)
        sumSquares += edge.sumSquares
        samples += edge.samples
      }
    }
    return {
      id: `s${index}`,
      fill: { kind: 'flat', color: region.color },
      subpaths: loops.map(subpath),
      role: 'artwork',
      visible: true,
      approximated: false,
      fitError: { max, rms: samples > 0 ? Math.sqrt(sumSquares / samples) : 0 },
    }
  })

  return { width: seg.width, height: seg.height, gradients: [], shapes }
}

function endPoint(edge: FittedEdge) {
  if (edge.segs.length === 0) return edge.start
  const last = edge.segs[edge.segs.length - 1]
  return { x: last.x, y: last.y }
}

/** The edge's segments walked from its end back to its start. */
function reversed(edge: FittedEdge): Segment[] {
  const out: Segment[] = []
  for (let i = edge.segs.length - 1; i >= 0; i--) {
    const seg = edge.segs[i]
    const to = i === 0 ? edge.start : { x: edge.segs[i - 1].x, y: edge.segs[i - 1].y }
    if (seg.t === 'L') out.push({ t: 'L', x: to.x, y: to.y })
    else out.push({ t: 'C', x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1, x: to.x, y: to.y })
  }
  return out
}
