import { compareImages, type Similarity } from '../../src/engine'
import { TARGETS, VIEWBOX, type CorpusCase } from '../corpus/manifest'
import { groundTruthSvg, renderSvg } from './render'
import { svgStats, type SvgStats } from './svgStats'
import type { Tracer } from './tracers'

export interface Check {
  name: 'similarity' | 'anchors' | 'shapes' | 'gradients' | 'transparency'
  pass: boolean
  detail: string
}

export interface Evaluation {
  caseId: string
  tracer: string
  size: number
  similarity: Similarity
  stats: SvgStats
  milliseconds: number
  checks: Check[]
  pass: boolean
}

export async function evaluate(tracer: Tracer, corpusCase: CorpusCase, size: number): Promise<Evaluation> {
  const source = renderSvg(groundTruthSvg(corpusCase.id), size)

  const started = performance.now()
  const output = await tracer.trace({ image: source.image, png: source.png, corpusCase })
  const milliseconds = performance.now() - started

  // The tracer's SVG is rasterized by resvg, independently of any browser.
  const result = renderSvg(output.svg, size).image
  if (result.height !== source.image.height) {
    throw new Error(
      `${tracer.name} on ${corpusCase.id}: output is ${result.width}x${result.height}, source is ${source.image.width}x${source.image.height}`,
    )
  }
  const similarity = compareImages(source.image, result)
  const stats = svgStats(output.svg)
  const expected = corpusCase.expected
  const checks: Check[] = []

  checks.push({
    name: 'similarity',
    pass: similarity.ssim >= TARGETS.minSsim && similarity.fractionOver <= TARGETS.maxFractionOver,
    detail: `SSIM ${similarity.ssim.toFixed(4)} (min ${TARGETS.minSsim}), ${(similarity.fractionOver * 100).toFixed(2)}% of pixels differ visibly (max ${TARGETS.maxFractionOver * 100}%)`,
  })

  const anchorsMax = expected.anchorsMax ?? Math.ceil(expected.anchors * TARGETS.anchorFactor)
  checks.push({
    name: 'anchors',
    pass: stats.anchors <= anchorsMax,
    detail: `${stats.anchors} anchors (ground truth ${expected.anchors}, max ${anchorsMax})`,
  })

  const tolerance = expected.shapesTolerance ?? 0
  checks.push({
    name: 'shapes',
    pass: Math.abs(stats.shapes - expected.shapes) <= tolerance,
    detail: `${stats.shapes} shapes (expected ${expected.shapes}${tolerance ? ` ± ${tolerance}` : ''})`,
  })

  checks.push(gradientCheck(corpusCase, stats, output.doc))

  if (corpusCase.transparentAt) {
    const scale = size / VIEWBOX
    const opaque = corpusCase.transparentAt.filter(({ x, y }) => {
      const px = Math.min(result.width - 1, Math.round(x * scale))
      const py = Math.min(result.height - 1, Math.round(y * scale))
      return result.data[(py * result.width + px) * 4 + 3] !== 0
    })
    checks.push({
      name: 'transparency',
      pass: opaque.length === 0,
      detail:
        opaque.length === 0
          ? 'transparent where expected'
          : `not transparent at ${opaque.map((p) => `(${p.x},${p.y})`).join(' ')}`,
    })
  }

  return {
    caseId: corpusCase.id,
    tracer: tracer.name,
    size,
    similarity,
    stats,
    milliseconds,
    checks,
    pass: checks.every((c) => c.pass),
  }
}

function gradientCheck(
  corpusCase: CorpusCase,
  stats: SvgStats,
  doc: import('../../src/engine').VectorDocument | undefined,
): Check {
  const want = corpusCase.expected.gradients
  const wantLinear = want.filter((g) => g.type === 'linear').length
  const wantRadial = want.length - wantLinear
  const counts = `${stats.linearGradients} linear, ${stats.radialGradients} radial (expected ${wantLinear} linear, ${wantRadial} radial)`
  if (stats.linearGradients !== wantLinear || stats.radialGradients !== wantRadial) {
    return { name: 'gradients', pass: false, detail: counts }
  }

  // Direction can only be checked when the tracer exposes its document.
  const angles = want.filter((g) => g.angleDeg !== undefined).map((g) => g.angleDeg!)
  if (angles.length === 0 || !doc) return { name: 'gradients', pass: true, detail: counts }

  const found = doc.gradients
    .filter((g) => g.kind === 'linear')
    .map((g) => (Math.atan2(g.y2 - g.y1, g.x2 - g.x1) * 180) / Math.PI)
  for (const angle of angles) {
    const best = Math.min(...found.map((f) => angleDistance(f, angle)))
    if (!(best <= TARGETS.maxAngleErrorDeg)) {
      return {
        name: 'gradients',
        pass: false,
        detail: `${counts}; no linear gradient within ${TARGETS.maxAngleErrorDeg}° of ${angle}° (closest is ${best.toFixed(1)}° off)`,
      }
    }
  }
  return { name: 'gradients', pass: true, detail: `${counts}; angles within ${TARGETS.maxAngleErrorDeg}°` }
}

/** Smallest difference between two directions, treating opposite directions as equal. */
export function angleDistance(a: number, b: number): number {
  const d = (((a - b) % 180) + 180) % 180
  return Math.min(d, 180 - d)
}
