import { describe, expect, it } from 'vitest'
import { analyzeImage, compareImages, recommend } from '../../src/engine'
import { CORPUS, ENFORCED_SETS, RENDER_SIZES, TARGET_SIZE } from '../corpus/manifest'
import { angleDistance, evaluate } from '../harness/evaluate'
import { groundTruthSvg, renderSvg } from '../harness/render'
import { svgStats } from '../harness/svgStats'
import type { Tracer } from '../harness/tracers'
import { meanColorFloor, vectorflow, vectorflowAuto } from '../harness/tracers'

/** Returns the ground-truth SVG itself: the best possible answer. */
const oracle: Tracer = {
  name: 'oracle',
  role: 'floor',
  supports: () => true,
  trace: async ({ corpusCase }) => ({ svg: groundTruthSvg(corpusCase.id) }),
}

describe('corpus', () => {
  it('has unique ids', () => {
    expect(new Set(CORPUS.map((c) => c.id)).size).toBe(CORPUS.length)
  })

  it.each(CORPUS)('$id renders deterministically and is not blank', (c) => {
    const a = renderSvg(groundTruthSvg(c.id), 256).image
    const b = renderSvg(groundTruthSvg(c.id), 256).image
    expect(a.width).toBe(256)
    expect(a.height).toBe(256)
    expect(compareImages(a, b).fractionOver).toBe(0)
    expect(new Set(a.data).size).toBeGreaterThan(2)
  })

  it.each(CORPUS)('$id declares the gradients its ground truth contains', (c) => {
    const stats = svgStats(groundTruthSvg(c.id))
    expect(stats.linearGradients).toBe(c.expected.gradients.filter((g) => g.type === 'linear').length)
    expect(stats.radialGradients).toBe(c.expected.gradients.filter((g) => g.type === 'radial').length)
    expect(stats.shapes).toBe(c.expected.shapes)
  })
})

describe('evaluate', () => {
  // The targets must be reachable: the ground truth itself has to pass every one
  // that can be judged from an SVG string. Anchors are excluded because the
  // hand-written files use arcs and basic shapes, which count differently.
  it.each(CORPUS)('passes the ground truth for $id', async (c) => {
    const result = await evaluate(oracle, c, TARGET_SIZE)
    const failed = result.checks.filter((check) => !check.pass && check.name !== 'anchors')
    expect(failed).toEqual([])
    expect(result.similarity.ssim).toBeCloseTo(1, 6)
  })

  // And they must reject bad output: a single flat rectangle fails similarity everywhere.
  it.each(CORPUS)('fails a mean-colour rectangle for $id', async (c) => {
    const result = await evaluate(meanColorFloor, c, TARGET_SIZE)
    expect(result.pass).toBe(false)
    expect(result.checks.find((check) => check.name === 'similarity')?.pass).toBe(false)
  })

  it('flags a filled hole as a transparency failure', async () => {
    const letterO = CORPUS.find((c) => c.id === 'letter-o')!
    const result = await evaluate(meanColorFloor, letterO, 256)
    expect(result.checks.find((check) => check.name === 'transparency')?.pass).toBe(false)
  })
})

describe('VectorFlow engine', () => {
  const enforced = CORPUS.filter((c) => ENFORCED_SETS.includes(c.set))
  const runs = enforced.flatMap((c) => RENDER_SIZES.map((size) => ({ id: c.id, size, corpusCase: c })))

  // The acceptance gate: every target, on every enforced case, at every render size.
  it.each(runs)('meets every target on $id at $size px', async ({ corpusCase, size }) => {
    const result = await evaluate(vectorflow, corpusCase, size)
    expect(result.checks.filter((check) => !check.pass)).toEqual([])
  })

  it.each(enforced)('reproduces the exact anchor count of $id at full size', async (c) => {
    const result = await evaluate(vectorflow, c, TARGET_SIZE)
    expect(result.stats.anchors).toBe(c.expected.anchors)
  })
})

describe('Auto mode', () => {
  const runs = CORPUS.flatMap((c) => RENDER_SIZES.map((size) => ({ id: c.id, size, corpusCase: c })))

  it.each(runs)('chooses the expected preset for $id at $size px', ({ corpusCase, size }) => {
    const image = renderSvg(groundTruthSvg(corpusCase.id), size).image
    const choice = recommend(image)
    expect(choice.presetId).toBe(corpusCase.auto)
    // Rendered artwork has no compression noise, so noise reduction stays off.
    expect(choice.params.denoise).toBe(0)
    expect(choice.reasons.length).toBeGreaterThan(0)
  })

  it.each(runs)('still meets every target on $id at $size px with the settings it chose', async ({ corpusCase, size }) => {
    const result = await evaluate(vectorflowAuto, corpusCase, size)
    expect(result.checks.filter((check) => !check.pass)).toEqual([])
  })

  it('measures flat artwork as unshaded and gradient artwork as shaded, at any size', () => {
    for (const size of RENDER_SIZES) {
      for (const c of CORPUS) {
        const { shading } = analyzeImage(renderSvg(groundTruthSvg(c.id), size).image)
        if (c.set === 'flat') expect(shading).toBeLessThan(0.01)
        else expect(shading).toBeGreaterThan(0.3)
      }
    }
  }, 60_000)

  it('turns noise reduction on for a noisy image and says so', () => {
    const clean = renderSvg(groundTruthSvg('flat-logo'), 256).image
    let seed = 9
    const data = Uint8ClampedArray.from(clean.data, (v, i) => {
      if (i % 4 === 3) return v
      seed = (seed * 1664525 + 1013904223) >>> 0
      return v + ((seed >>> 24) % 13) - 6
    })
    const choice = recommend({ ...clean, data })
    expect(choice.params.denoise).toBeGreaterThan(0)
    expect(choice.reasons.join(' ')).toMatch(/noise/i)
  })
})

describe('angleDistance', () => {
  it('treats opposite directions as the same line', () => {
    expect(angleDistance(45, 45)).toBe(0)
    expect(angleDistance(45, -135)).toBeCloseTo(0)
    expect(angleDistance(0, 179)).toBeCloseTo(1)
    expect(angleDistance(90, 0)).toBe(90)
  })
})
