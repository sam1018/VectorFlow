import { describe, expect, it } from 'vitest'
import { compareImages, srgbToOklab, type RasterImage } from '../../src/engine'

function solid(width: number, height: number, rgba: [number, number, number, number]): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i)
  return { width, height, data }
}

/** Deterministic noise image, so the test does not depend on Math.random. */
function noise(width: number, height: number, seed: number): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4)
  let s = seed
  for (let i = 0; i < data.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0
    data[i] = i % 4 === 3 ? 255 : s >>> 24
  }
  return { width, height, data }
}

describe('srgbToOklab', () => {
  it('maps white to L=1 with no chroma and black to zero', () => {
    const out = new Float32Array(6)
    srgbToOklab(255, 255, 255, out, 0)
    srgbToOklab(0, 0, 0, out, 3)
    expect(out[0]).toBeCloseTo(1, 3)
    expect(out[1]).toBeCloseTo(0, 3)
    expect(out[2]).toBeCloseTo(0, 3)
    expect(Array.from(out.slice(3))).toEqual([0, 0, 0])
  })

  it('matches the published Oklab value for pure red', () => {
    const out = new Float32Array(3)
    srgbToOklab(255, 0, 0, out, 0)
    expect(out[0]).toBeCloseTo(0.628, 3)
    expect(out[1]).toBeCloseTo(0.2249, 3)
    expect(out[2]).toBeCloseTo(0.1258, 3)
  })
})

describe('compareImages', () => {
  it('reports identical images as identical', () => {
    const a = noise(32, 32, 7)
    const s = compareImages(a, a)
    expect(s.ssim).toBeCloseTo(1, 6)
    expect(s.meanDeltaE).toBe(0)
    expect(s.fractionOver).toBe(0)
  })

  it('reports unrelated noise as dissimilar', () => {
    const s = compareImages(noise(64, 64, 1), noise(64, 64, 2))
    expect(s.ssim).toBeLessThan(0.2)
    expect(s.fractionOver).toBeGreaterThan(0.95)
  })

  it('measures black against white as a colour difference of 100', () => {
    const s = compareImages(solid(16, 16, [0, 0, 0, 255]), solid(16, 16, [255, 255, 255, 255]))
    expect(s.meanDeltaE).toBeCloseTo(100, 1)
    expect(s.fractionOver).toBe(1)
  })

  it('ignores a difference below the visibility threshold', () => {
    const s = compareImages(solid(16, 16, [120, 120, 120, 255]), solid(16, 16, [121, 121, 121, 255]))
    expect(s.meanDeltaE).toBeGreaterThan(0)
    expect(s.meanDeltaE).toBeLessThan(2)
    expect(s.fractionOver).toBe(0)
  })

  it('catches a transparency error that one backdrop would hide', () => {
    // Opaque white and fully transparent look the same on a white page.
    const s = compareImages(solid(16, 16, [255, 255, 255, 255]), solid(16, 16, [255, 255, 255, 0]))
    expect(s.fractionOver).toBe(1)
    expect(s.meanDeltaE).toBeCloseTo(100, 1)
  })

  it('rejects images of different sizes', () => {
    expect(() => compareImages(solid(16, 16, [0, 0, 0, 255]), solid(16, 8, [0, 0, 0, 255]))).toThrow(/sizes differ/)
  })
})
