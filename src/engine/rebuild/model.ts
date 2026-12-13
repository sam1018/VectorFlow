/**
 * The output of a rebuild: the picture as an illustrator would construct it. Named
 * objects stacked back to front, each a whole shape that continues under whatever
 * lies in front of it, with outlines as strokes on the same path as their fill.
 *
 * This differs from `VectorDocument`, where shapes abut without overlapping and
 * carry no names.
 */
import type { RGBA, Subpath } from '../model/document'

/** What an element is for. Every element that is not a fill belongs to one. */
export type Role = 'fill' | 'shadow' | 'highlight' | 'outline' | 'line'

export type Geometry =
  | { kind: 'path'; subpaths: Subpath[] }
  /** `rotation` is in degrees, clockwise, about the centre. */
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rotation: number }

export interface RebuildElement {
  /** Unique in the document; becomes the SVG `id`. */
  id: string
  role: Role
  /** The `id` of the fill this element belongs to. Null for a fill. */
  of: string | null
  color: RGBA
  /** Present when the element is drawn as a stroke along its geometry, absent when it is filled. */
  stroke?: { width: number }
  geometry: Geometry
  /**
   * The `id` of an earlier element whose geometry this one shares: an outline is a
   * stroke on its fill's own path. The two must be kept identical when either is edited.
   */
  shares?: string
}

export interface RebuildGroup {
  id: string
  /** Paint order, back to front. */
  elements: RebuildElement[]
}

export interface RebuildDocument {
  width: number
  height: number
  /** Paint order, back to front. */
  groups: RebuildGroup[]
}

/** Every element in paint order. */
export function elementsOf(doc: RebuildDocument): RebuildElement[] {
  return doc.groups.flatMap((group) => group.elements)
}

export interface RebuildStats {
  elements: number
  /** Anchor points, counting a path shared by a fill and its outline once and an ellipse as four. */
  anchors: number
  strokes: number
  ellipses: number
}

export function rebuildStats(doc: RebuildDocument): RebuildStats {
  let anchors = 0
  let strokes = 0
  let ellipses = 0
  const all = elementsOf(doc)
  for (const element of all) {
    if (element.stroke) strokes++
    if (element.geometry.kind === 'ellipse') ellipses++
    if (element.shares) continue
    if (element.geometry.kind === 'ellipse') anchors += 4
    else for (const sp of element.geometry.subpaths) anchors += sp.segs.length + (sp.closed === false ? 1 : 0)
  }
  return { elements: all.length, anchors, strokes, ellipses }
}
