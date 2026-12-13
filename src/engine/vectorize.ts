import type { RasterImage, VectorDocument } from './model/document'
import { documentStats, type DocumentStats } from './model/stats'
import { DEFAULT_PARAMS, type Params } from './params'
import { assemble } from './stages/assemble'
import { denoise } from './stages/denoise'
import { fitEdge } from './stages/fitEdge'
import { fitFills } from './stages/fills'
import { limitPalette } from './stages/palette'
import { posterize } from './stages/posterize'
import { placeJunctions } from './stages/junctions'
import { buildPlanarMap } from './stages/planarMap'
import { sampleEdge } from './stages/samples'
import { segment } from './stages/segment'
import { splitUnfitRegions } from './stages/split'
import { extractStrokes } from './stages/strokes'

export type StageId = 'denoise' | 'segment' | 'fills' | 'planarMap' | 'fit' | 'assemble'

/** Stages in the order they run. */
export const STAGES: StageId[] = ['denoise', 'segment', 'fills', 'planarMap', 'fit', 'assemble']

export interface VectorResult {
  doc: VectorDocument
  stats: DocumentStats
  /** Largest deviation of any fitted outline from the traced boundary, in pixels. */
  maxFitError: number
  /** Milliseconds per stage. */
  timings: Record<StageId, number>
}

/**
 * Converts a raster image into a vector document: flat colours, linear gradients
 * and radial gradients.
 */
export function vectorize(
  image: RasterImage,
  params: Partial<Params> = {},
  /** Called as each stage begins, for progress reporting. */
  onStage?: (stage: StageId) => void,
): VectorResult {
  const p = { ...DEFAULT_PARAMS, ...params }
  for (const [name, value] of Object.entries(p)) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`Parameter ${name} must be a non-negative number, got ${value}`)
  }
  if (image.data.length !== image.width * image.height * 4) {
    throw new Error(`Image data has ${image.data.length} bytes, expected ${image.width * image.height * 4}`)
  }
  const timings = {} as Record<StageId, number>
  let mark = now()
  const lap = (stage: StageId) => {
    const t = now()
    timings[stage] = t - mark
    mark = t
  }

  onStage?.('denoise')
  // Everything downstream reads the smoothed pixels, including the coverage estimates.
  const source = image
  image = denoise(source, p.denoise)
  lap('denoise')
  onStage?.('segment')
  // With gradients off and a colour limit set, the image is to be so many solid
  // colours and nothing else. Then each pixel is simply given to its nearest colour,
  // which keeps fine lines and gaps that the search for uniform areas would blur.
  const solid = p.gradientSensitivity <= 0 && p.colors > 0
  const seg = solid ? posterize(image, p) : segment(image, p)
  lap('segment')
  onStage?.('fills')
  // Fills come before edges: locating an edge means reading boundary pixels as
  // blends of the two regions' fills.
  let fills = fitFills(image, seg, p)
  // Regions that no fill describes are usually several shaded shapes run together.
  // Split them, fit the pieces, and repeat once for pieces that still do not fit.
  for (let pass = 0; pass < 2 && p.gradientSensitivity > 0; pass++) {
    const changed = splitUnfitRegions(image, seg, fills, p)
    if (changed.size === 0) break
    fills = fitFills(image, seg, p, fills, changed)
  }
  if (p.colors > 0 && !solid) fills = limitPalette(seg, fills, Math.round(p.colors))
  // Thin even lines leave the region map here and come back as strokes on top.
  const lines = extractStrokes(image, seg, fills, p)
  fills = lines.fills
  lap('fills')
  onStage?.('planarMap')
  const map = buildPlanarMap(seg)
  lap('planarMap')
  onStage?.('fit')
  const samples = map.edges.map((edge) => sampleEdge(edge, seg, image, fills, lines.covered))
  const { collapsed } = placeJunctions(map, samples)
  const fitted = map.edges.map((edge) => {
    const s = samples[edge.id]
    // A collapsed edge is a single point: it joins its neighbours without adding geometry.
    if (collapsed[edge.id]) return { start: { x: s.x[0], y: s.y[0] }, segs: [], maxError: 0, sumSquares: 0, samples: 0 }
    return fitEdge(s.x, s.y, s.closed, p)
  })
  lap('fit')
  onStage?.('assemble')
  const doc = assemble(seg, map, fitted, fills, lines.strokes)
  if (p.seamGuard > 0) doc.seamGuard = p.seamGuard
  lap('assemble')

  let maxFitError = 0
  for (const shape of doc.shapes) maxFitError = Math.max(maxFitError, shape.fitError.max)
  return { doc, stats: documentStats(doc), maxFitError, timings }
}

function now(): number {
  return (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now()
}
