import type { RasterImage } from '../model/document'

/**
 * Edge-preserving smoothing (a bilateral filter) for noisy sources such as JPEGs.
 * Each pixel becomes a weighted mean of its 5x5 neighbourhood, where neighbours of
 * a different colour count for little, so flat areas even out while edges stay put.
 *
 * `strength` is the colour difference, in 8-bit channel units, at which a
 * neighbour's weight has fallen to about 60%. Zero returns the image unchanged.
 * Works on premultiplied values so transparent pixels do not bleed colour.
 */
export function denoise(image: RasterImage, strength: number): RasterImage {
  if (strength <= 0) return image
  const { width: w, height: h, data } = image
  const RADIUS = 2
  const spatial: number[] = []
  for (let dy = -RADIUS; dy <= RADIUS; dy++) {
    for (let dx = -RADIUS; dx <= RADIUS; dx++) spatial.push(Math.exp(-(dx * dx + dy * dy) / (2 * 1.5 * 1.5)))
  }
  // Range weights by squared distance over four premultiplied channels.
  const inv = 1 / (2 * strength * strength)
  const out = new Uint8ClampedArray(data.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const ca = data[i + 3]
      const cr = (data[i] * ca) / 255
      const cg = (data[i + 1] * ca) / 255
      const cb = (data[i + 2] * ca) / 255
      let sr = 0
      let sg = 0
      let sb = 0
      let sa = 0
      let sw = 0
      let k = 0
      for (let dy = -RADIUS; dy <= RADIUS; dy++) {
        const yy = y + dy
        for (let dx = -RADIUS; dx <= RADIUS; dx++, k++) {
          const xx = x + dx
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
          const j = (yy * w + xx) * 4
          const a = data[j + 3]
          const r = (data[j] * a) / 255
          const g = (data[j + 1] * a) / 255
          const b = (data[j + 2] * a) / 255
          const d2 = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2 + (a - ca) ** 2
          const weight = spatial[k] * Math.exp(-d2 * inv)
          sr += r * weight
          sg += g * weight
          sb += b * weight
          sa += a * weight
          sw += weight
        }
      }
      const alpha = sa / sw
      out[i + 3] = alpha
      if (alpha > 0) {
        out[i] = (sr / sw) * (255 / alpha)
        out[i + 1] = (sg / sw) * (255 / alpha)
        out[i + 2] = (sb / sw) * (255 / alpha)
      }
    }
  }
  return { width: w, height: h, data: out }
}
