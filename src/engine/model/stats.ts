import type { VectorDocument } from './document'

export interface DocumentStats {
  /** Visible shapes. One shape is one SVG path, holes included. */
  shapes: number
  /** Closed loops across all visible shapes. */
  subpaths: number
  anchors: number
  /** Gradients referenced by at least one visible shape. */
  gradients: number
  /** Visible shapes drawn as strokes along a centreline. */
  strokes: number
  /** Distinct flat fill colours among visible shapes. */
  flatColors: number
}

export function documentStats(doc: VectorDocument): DocumentStats {
  let shapes = 0
  let subpaths = 0
  let anchors = 0
  let strokes = 0
  const gradients = new Set<number>()
  const colors = new Set<string>()
  for (const shape of doc.shapes) {
    if (!shape.visible) continue
    shapes++
    if (shape.stroke) strokes++
    subpaths += shape.subpaths.length
    // An open centreline has an anchor at each end; a closed loop's ends coincide.
    for (const sp of shape.subpaths) anchors += sp.segs.length + (sp.closed === false ? 1 : 0)
    if (shape.fill.kind === 'gradient') gradients.add(shape.fill.ref)
    else {
      const c = shape.fill.color
      colors.add(`${c.r},${c.g},${c.b},${c.a}`)
    }
  }
  return { shapes, subpaths, anchors, gradients: gradients.size, strokes, flatColors: colors.size }
}
