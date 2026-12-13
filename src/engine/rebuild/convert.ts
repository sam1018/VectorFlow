/**
 * A rebuilt document in the shape the rest of the app already understands, so the
 * canvas, X-Ray, inspector and quality measure can show it without knowing about
 * rebuilds. Group structure and true ellipses are not carried over; they are kept in
 * the rebuilt document itself, which is what gets exported.
 */
import type { RGBA, Shape, VectorDocument } from '../model/document'
import type { RebuildDocument } from './model'
import { ellipsePath } from './raster'

export function toVectorDocument(doc: RebuildDocument): VectorDocument {
  const shapes: Shape[] = []
  for (const group of doc.groups) {
    for (const element of group.elements) {
      const g = element.geometry
      const shape: Shape = {
        id: element.id,
        fill: { kind: 'flat', color: element.color },
        subpaths: g.kind === 'ellipse' ? [ellipsePath(g.cx, g.cy, g.rx, g.ry, g.rotation)] : g.subpaths,
        role: 'artwork',
        visible: true,
        approximated: false,
        fitError: { max: 0, rms: 0 },
      }
      if (element.stroke) shape.stroke = { width: element.stroke.width }
      shapes.push(shape)
    }
  }
  return { width: doc.width, height: doc.height, gradients: [], shapes }
}

/** Changes made to elements after the rebuild, by element id. */
export type ElementEdits = Record<string, { visible?: boolean; color?: RGBA }>

/** The rebuilt document with hidden elements removed and recoloured ones recoloured. */
export function applyElementEdits(doc: RebuildDocument, edits: ElementEdits): RebuildDocument {
  return {
    ...doc,
    groups: doc.groups
      .map((group) => ({
        ...group,
        elements: group.elements.filter((e) => edits[e.id]?.visible !== false).map((e) => (edits[e.id]?.color ? { ...e, color: edits[e.id].color! } : e)),
      }))
      .filter((group) => group.elements.length > 0),
  }
}
