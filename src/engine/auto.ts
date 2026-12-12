import type { RasterImage } from './model/document'
import { DEFAULT_PARAMS, type Params } from './params'
import { PRESETS } from './presets'

/** What Auto mode measures about an image before choosing settings. */
export interface Analysis {
  /**
   * Share of the artwork (0 to 1) that is smooth shading: colour changing gradually,
   * with no edge. When one colour fills much of the image it is taken to be a
   * background and left out, so a small shaded drawing on a large blank page still
   * counts as shaded.
   */
  shading: number
  /** Number of colours that each cover a meaningful part of the image. */
  mainColours: number
  /** Share of the image (0 to 1) covered by those colours. */
  mainColourCoverage: number
  /** Pixel-to-pixel roughness within the artwork, in 8-bit levels (90th percentile, away from edges). Clean rendered artwork measures under 1. */
  noise: number
}

export interface Recommendation {
  presetId: string
  params: Params
  /** Plain sentences saying what was measured and what it led to. */
  reasons: string[]
  analysis: Analysis
}

const MAX_SAMPLES = 250_000
/** Colour change across the measuring span, in 8-bit levels, below which an area counts as flat. */
const FLAT_CHANGE = 2
/** A jump this large between two neighbouring pixels is an edge, not shading. */
const EDGE_STEP = 14
/** A colour is a "main colour" when it covers at least this share of the image. */
const MAIN_COLOUR_SHARE = 0.004
/** One colour covering at least this share of the image is treated as a background. */
const BACKGROUND_SHARE = 0.3

/**
 * Measures an image for Auto mode, from a grid of sample points.
 *
 * Shading is detected as a steady change of colour across a span that grows with
 * the image, because a gradient across a large image changes very little from one
 * pixel to the next. The change is taken between block means, so that compression
 * noise does not read as shading, and a span that crosses an edge is not counted,
 * so that soft or anti-aliased edges do not either.
 */
export function analyzeImage(image: RasterImage): Analysis {
  const { width: w, height: h, data } = image
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / MAX_SAMPLES)))
  // Half the measuring span, and the half-width of the blocks at its ends.
  const reach = Math.max(3, Math.round(Math.max(w, h) / 128))
  const blockRadius = Math.max(1, Math.round(reach / 3))
  const margin = reach + blockRadius + 1
  const blockMean = (cx: number, cy: number, out: Float64Array) => {
    out.fill(0)
    for (let dy = -blockRadius; dy <= blockRadius; dy++) {
      for (let dx = -blockRadius; dx <= blockRadius; dx++) {
        const i = ((cy + dy) * w + cx + dx) * 4
        const alpha = data[i + 3] / 255
        out[0] += data[i] * alpha
        out[1] += data[i + 1] * alpha
        out[2] += data[i + 2] * alpha
        out[3] += data[i + 3]
      }
    }
    const count = (2 * blockRadius + 1) ** 2
    for (let k = 0; k < 4; k++) out[k] /= count
  }
  /** Largest colour jump between neighbouring pixels along a span through (x, y). */
  const largestStep = (x: number, y: number, dx: number, dy: number): number => {
    let largest = 0
    for (let k = -reach; k < reach; k++) {
      const i = ((y + dy * k) * w + x + dx * k) * 4
      const j = i + (dy * w + dx) * 4
      const jump = Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]) + Math.abs(data[i + 3] - data[j + 3])
      if (jump > largest) largest = jump
    }
    return largest
  }
  const a = new Float64Array(4)
  const b = new Float64Array(4)
  const middle = new Float64Array(4)

  let total = 0
  let shaded = 0
  const roughness: number[] = []
  const roughnessAt: number[] = [] // index of the sample each roughness value came from
  const keys: number[] = [] // colour bin of every sample
  const bins = new Map<number, number>()
  for (let y = margin; y < h - margin; y += step) {
    for (let x = margin; x < w - margin; x += step) {
      total++
      const onEdge = largestStep(x, y, 1, 0) > EDGE_STEP || largestStep(x, y, 0, 1) > EDGE_STEP
      if (!onEdge) {
        // Shading is a steady change: the middle of the span sits halfway between
        // its ends. Beside an edge the ends differ too, but the middle sides with one
        // of them, which is how the two are told apart.
        blockMean(x, y, middle)
        let steady = false
        for (const [dx, dy] of [
          [reach, 0],
          [0, reach],
        ]) {
          blockMean(x - dx, y - dy, a)
          blockMean(x + dx, y + dy, b)
          let change = 0
          let offCentre = 0
          for (let k = 0; k < 4; k++) {
            change += (b[k] - a[k]) ** 2
            offCentre += (middle[k] - (a[k] + b[k]) / 2) ** 2
          }
          change = Math.sqrt(change)
          if (change >= FLAT_CHANGE && Math.sqrt(offCentre) <= 0.15 * change + 0.5) steady = true
        }
        if (steady) shaded++

        // Roughness: how far the pixel is from the mean of its four neighbours.
        const i = (y * w + x) * 4
        let rough = 0
        for (let k = 0; k < 4; k++) {
          const around = (data[i - 4 + k] + data[i + 4 + k] + data[i - w * 4 + k] + data[i + w * 4 + k]) / 4
          rough += (data[i + k] - around) ** 2
        }
        roughness.push(Math.sqrt(rough))
        roughnessAt.push(total - 1)
      }

      // Colour, to 4 bits a channel; transparent pixels share one bin.
      const i = (y * w + x) * 4
      const key = data[i + 3] < 128 ? -1 : ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4)
      bins.set(key, (bins.get(key) ?? 0) + 1)
      keys.push(key)
    }
  }
  if (total === 0) return { shading: 0, mainColours: 1, mainColourCoverage: 1, noise: 0 }

  let mainColours = 0
  let covered = 0
  let largest = 0
  let largestKey = 0
  for (const [key, count] of bins) {
    if (count > largest) {
      largest = count
      largestKey = key
    }
    if (count >= total * MAIN_COLOUR_SHARE) {
      mainColours++
      covered += count
    }
  }
  const artwork = largest >= total * BACKGROUND_SHARE ? total - largest : total
  // Noise is judged within the artwork too: compression noise gathers around detail
  // and leaves an open background clean, which would otherwise hide it.
  const hasBackground = largest >= total * BACKGROUND_SHARE
  const within = roughness.filter((_, k) => !hasBackground || keys[roughnessAt[k]] !== largestKey).sort((p, q) => p - q)
  const noise = within.length ? within[Math.floor(within.length * 0.9)] : 0
  return { shading: artwork > 0 ? Math.min(1, shaded / artwork) : 0, mainColours, mainColourCoverage: covered / total, noise }
}

/** Chooses a preset and settings for an image, and says why. */
export function recommend(image: RasterImage): Recommendation {
  const analysis = analyzeImage(image)
  const percent = (v: number) => `${Math.round(v * 100)}%`
  const reasons: string[] = []
  let presetId: string

  if (analysis.shading >= 0.08) {
    presetId = 'smooth-gradient'
    reasons.push(`${percent(analysis.shading)} of the artwork is smooth shading, so gradients are fitted generously.`)
  } else if (analysis.mainColours <= 12 && analysis.mainColourCoverage >= 0.9 && analysis.shading < 0.02) {
    presetId = 'flat-logo'
    reasons.push(
      `${analysis.mainColours} flat ${analysis.mainColours === 1 ? 'colour covers' : 'colours cover'} ${percent(analysis.mainColourCoverage)} of the image with almost no shading, so it is traced as flat shapes.`,
    )
  } else {
    presetId = 'balanced'
    reasons.push(`A mix of flat colour and some shading (${percent(analysis.shading)}), so the general settings are used.`)
  }

  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]
  const params: Params = { ...DEFAULT_PARAMS, ...preset.params }
  // Clean rendered artwork measures under 0.8 here, even with gradients; the JPEGs tried measure 1.0 and up.
  const wanted = analysis.noise >= 2.5 ? 16 : analysis.noise >= 0.9 ? 8 : 0
  if (wanted > params.denoise) {
    params.denoise = wanted
    reasons.push('Compression noise was found, so noise reduction is on.')
  } else if (wanted === 0 && params.denoise > 0) {
    params.denoise = 0
    reasons.push('The image is clean, so noise reduction is off.')
  }
  return { presetId, params, reasons, analysis }
}
