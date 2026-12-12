import type { RasterImage, VectorDocument } from './model/document'
import { documentStats, type DocumentStats } from './model/stats'
import { DEFAULT_PARAMS, type Params } from './params'
import { assemble } from './stages/assemble'
import { denoise } from './stages/denoise'
import { fitEdge } from './stages/fitEdge'
import { placeJunctions } from './stages/junctions'
import { buildPlanarMap } from './stages/planarMap'
import { sampleEdge } from './stages/samples'
import { segment } from './stages/segment'

export type StageId = 'denoise' | 'segment' | 'planarMap' | 'fit' | 'assemble'

export interface VectorResult {
  doc: VectorDocument
  stats: DocumentStats
  /** Largest deviation of any fitted outline from the traced boundary, in pixels. */
  maxFitError: number
  /** Milliseconds per stage. */
  timings: Record<StageId, number>
}

/**
 * Converts a raster image into a vector document. Milestone 1 scope: flat colour
 * regions only. Gradients are not detected and come out as flat fills.
 */
export function vectorize(image: RasterImage, params: Partial<Params> = {}): VectorResult {
  const p = { ...DEFAULT_PARAMS, ...params }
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

  // Everything downstream reads the smoothed pixels, including the coverage estimates.
  const source = image
  image = denoise(source, p.denoise)
  lap('denoise')
  const seg = segment(image, p)
  lap('segment')
  const map = buildPlanarMap(seg)
  lap('planarMap')
  const samples = map.edges.map((edge) => sampleEdge(edge, seg, image))
  const { collapsed } = placeJunctions(map, samples)
  const fitted = map.edges.map((edge) => {
    const s = samples[edge.id]
    // A collapsed edge is a single point: it joins its neighbours without adding geometry.
    if (collapsed[edge.id]) return { start: { x: s.x[0], y: s.y[0] }, segs: [], maxError: 0, sumSquares: 0, samples: 0 }
    return fitEdge(s.x, s.y, s.closed, p)
  })
  lap('fit')
  const doc = assemble(seg, map, fitted)
  lap('assemble')

  let maxFitError = 0
  for (const shape of doc.shapes) maxFitError = Math.max(maxFitError, shape.fitError.max)
  return { doc, stats: documentStats(doc), maxFitError, timings }
}

function now(): number {
  return (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now()
}
