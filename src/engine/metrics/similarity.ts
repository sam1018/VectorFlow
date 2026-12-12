import type { RasterImage } from '../model/document'
import { srgbToOklab } from './oklab'

export interface Similarity {
  /** Structural similarity on luma, 0 to 1. Higher is closer. */
  ssim: number
  /** Mean colour difference. Oklab distance times 100, so about 2 is just noticeable. */
  meanDeltaE: number
  /** Fraction of pixels (0 to 1) whose colour difference exceeds `deltaEThreshold`. */
  fractionOver: number
  deltaEThreshold: number
}

export const DEFAULT_DELTA_E_THRESHOLD = 2

/**
 * Compares two images of equal size. Because transparency only shows against a
 * backdrop, both images are composited over white and over black, and the worse
 * result of the two is reported for each metric. For opaque images the two
 * backdrops give identical numbers.
 */
export function compareImages(
  a: RasterImage,
  b: RasterImage,
  deltaEThreshold: number = DEFAULT_DELTA_E_THRESHOLD,
): Similarity {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`Image sizes differ: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  }
  const onWhite = compareOnBackdrop(a, b, 255, deltaEThreshold)
  const hasAlpha = anyTransparent(a) || anyTransparent(b)
  const onBlack = hasAlpha ? compareOnBackdrop(a, b, 0, deltaEThreshold) : onWhite
  return {
    ssim: Math.min(onWhite.ssim, onBlack.ssim),
    meanDeltaE: Math.max(onWhite.meanDeltaE, onBlack.meanDeltaE),
    fractionOver: Math.max(onWhite.fractionOver, onBlack.fractionOver),
    deltaEThreshold,
  }
}

function anyTransparent(img: RasterImage): boolean {
  const d = img.data
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return true
  return false
}

function compareOnBackdrop(
  a: RasterImage,
  b: RasterImage,
  backdrop: number,
  threshold: number,
): Omit<Similarity, 'deltaEThreshold'> {
  const ca = composite(a, backdrop)
  const cb = composite(b, backdrop)
  const n = a.width * a.height

  const labA = new Float32Array(3)
  const labB = new Float32Array(3)
  const lumaA = new Float32Array(n)
  const lumaB = new Float32Array(n)
  let sum = 0
  let over = 0
  for (let p = 0, i = 0; p < n; p++, i += 3) {
    srgbToOklab(ca[i], ca[i + 1], ca[i + 2], labA, 0)
    srgbToOklab(cb[i], cb[i + 1], cb[i + 2], labB, 0)
    const dl = labA[0] - labB[0]
    const da = labA[1] - labB[1]
    const db = labA[2] - labB[2]
    const dE = 100 * Math.sqrt(dl * dl + da * da + db * db)
    sum += dE
    if (dE > threshold) over++
    lumaA[p] = 0.299 * ca[i] + 0.587 * ca[i + 1] + 0.114 * ca[i + 2]
    lumaB[p] = 0.299 * cb[i] + 0.587 * cb[i + 1] + 0.114 * cb[i + 2]
  }
  return {
    ssim: ssim(lumaA, lumaB, a.width, a.height),
    meanDeltaE: sum / n,
    fractionOver: over / n,
  }
}

/** Composites onto a grey backdrop and returns opaque RGB bytes. */
function composite(img: RasterImage, backdrop: number): Uint8ClampedArray {
  const n = img.width * img.height
  const out = new Uint8ClampedArray(n * 3)
  const d = img.data
  for (let p = 0, i = 0, o = 0; p < n; p++, i += 4, o += 3) {
    const alpha = d[i + 3] / 255
    const rest = backdrop * (1 - alpha)
    out[o] = d[i] * alpha + rest
    out[o + 1] = d[i + 1] * alpha + rest
    out[o + 2] = d[i + 2] * alpha + rest
  }
  return out
}

/**
 * Mean SSIM over 8x8 windows stepped by 4 pixels, on luma in the 0 to 255 range,
 * with the standard constants (K1 = 0.01, K2 = 0.03).
 */
export function ssim(x: Float32Array, y: Float32Array, width: number, height: number): number {
  const WIN = 8
  const STEP = 4
  const C1 = (0.01 * 255) ** 2
  const C2 = (0.03 * 255) ** 2
  if (width < WIN || height < WIN) {
    throw new Error(`Image too small for SSIM: ${width}x${height}, need at least ${WIN}x${WIN}`)
  }
  const count = WIN * WIN
  let total = 0
  let windows = 0
  for (let wy = 0; wy + WIN <= height; wy += STEP) {
    for (let wx = 0; wx + WIN <= width; wx += STEP) {
      let sx = 0
      let sy = 0
      let sxx = 0
      let syy = 0
      let sxy = 0
      for (let j = 0; j < WIN; j++) {
        let p = (wy + j) * width + wx
        for (let i = 0; i < WIN; i++, p++) {
          const a = x[p]
          const b = y[p]
          sx += a
          sy += b
          sxx += a * a
          syy += b * b
          sxy += a * b
        }
      }
      const mx = sx / count
      const my = sy / count
      const vx = sxx / count - mx * mx
      const vy = syy / count - my * my
      const cov = sxy / count - mx * my
      total += ((2 * mx * my + C1) * (2 * cov + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2))
      windows++
    }
  }
  return total / windows
}
