import type { Gradient, GradientStop, Segment, Shape, Subpath, VectorDocument } from '../model/document'
import type { FillModel, FillStop } from './fills'
import type { ExtractedStroke } from './strokes'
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
export function assemble(
  seg: Segmentation,
  map: PlanarMap,
  fitted: FittedEdge[],
  fills: FillModel[],
  /** Lines to draw as strokes, on top of everything else. */
  strokes: ExtractedStroke[] = [],
): VectorDocument {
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
  const isOpaque = (region: number): boolean => fillIsOpaque(fills[region])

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

  // The background, if there is one: the region that lines most of the image border.
  const { width: w, height: h, labels } = seg
  const onBorder = new Int32Array(regions.length)
  for (let x = 0; x < w; x++) {
    onBorder[labels[x]]++
    onBorder[labels[(h - 1) * w + x]]++
  }
  for (let y = 0; y < h; y++) {
    onBorder[labels[y * w]]++
    onBorder[labels[y * w + w - 1]]++
  }
  let background = -1
  for (const region of regions) {
    if (!region.transparent && onBorder[region.id] > w + h && (background < 0 || onBorder[region.id] > onBorder[background])) {
      background = region.id
    }
  }

  const paintIndex = new Map<number, number>()
  order.forEach((region, index) => paintIndex.set(region.id, index))

  const gradients: Gradient[] = []
  const shapes: Shape[] = order.map((region, index) => {
    const fill = fills[region.id]
    let shapeFill: Shape['fill']
    if (fill.kind === 'flat') {
      shapeFill = { kind: 'flat', color: toRgba(fill.color) }
    } else {
      const stops = fill.stops.map(toStop)
      gradients.push(
        fill.kind === 'linear'
          ? { kind: 'linear', x1: fill.x1, y1: fill.y1, x2: fill.x2, y2: fill.y2, stops }
          : { kind: 'radial', cx: fill.cx, cy: fill.cy, r: fill.r, stops },
      )
      shapeFill = { kind: 'gradient', ref: gradients.length - 1 }
    }
    const face = map.faces[region.id]
    const keptHoles = isOpaque(region.id) ? face.holes.filter((hole) => !holeIsCovered(region.id, hole)) : face.holes
    const loops = [face.outer, ...keptHoles]
    let max = 0
    let sumSquares = 0
    let samples = 0
    // Does an opaque shape painted later share one of this shape's outlines? Then the
    // two abut, and a renderer would leave a hairline between them. (An outline
    // shared with a shape painted earlier is that shape's concern, and a dropped
    // hole has no outline left to share.)
    let abutsLater = false
    for (const loop of loops) {
      for (const half of loop.halfEdges) {
        const other = acrossFrom(half)
        if (other >= 0 && (paintIndex.get(other) ?? -1) > index && isOpaque(other)) abutsLater = true
        const edge = fitted[half >> 1]
        max = Math.max(max, edge.maxError)
        sumSquares += edge.sumSquares
        samples += edge.samples
      }
    }
    return {
      id: `s${index}`,
      fill: shapeFill,
      subpaths: loops.map(subpath),
      role: region.id === background ? 'background' : 'artwork',
      visible: true,
      approximated: fill.approximated,
      fitError: { max, rms: samples > 0 ? Math.sqrt(sumSquares / samples) : 0 },
      // A stroke on a see-through shape would double up along its rim, so only opaque shapes get one.
      seamGuard: abutsLater && isOpaque(region.id),
    }
  })

  // A region squeezed between collapsed edges can be left with an outline of one
  // segment or none, which encloses nothing. Such shapes are dropped.
  const drawable = shapes.filter((shape) => shape.subpaths[0].segs.length >= 2)
  strokes.forEach((stroke, index) => {
    drawable.push({
      id: `l${index}`,
      fill: { kind: 'flat', color: toRgba(stroke.color) },
      subpaths: stroke.subpaths,
      stroke: { width: stroke.width },
      role: 'artwork',
      visible: true,
      approximated: false,
      fitError: stroke.fitError,
    })
  })
  return { width: seg.width, height: seg.height, gradients, shapes: drawable }
}

function toRgba(c: number[]) {
  return { r: c[0], g: c[1], b: c[2], a: c[3] / 255 }
}

function toStop(stop: FillStop): GradientStop {
  return { offset: stop.offset, color: toRgba(stop.color) }
}

function fillIsOpaque(fill: FillModel): boolean {
  return fill.kind === 'flat' ? fill.color[3] >= 254.5 : fill.stops.every((stop) => stop.color[3] >= 254.5)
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
