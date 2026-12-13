/** User-facing parameters of the pipeline. Each one drives a single quantity. */
export interface Params {
  /** Maximum distance, in source pixels, between a fitted curve and the traced boundary. */
  tolerance: number
  /** Turning angle, in degrees, above which a point on a boundary is a sharp corner. */
  cornerThreshold: number
  /** Minimum region area in pixels. Smaller regions are absorbed by a neighbour. */
  detail: number
  /** Colour difference (Oklab distance x 100) below which adjacent regions are merged. */
  regionMerging: number
  /**
   * Edge-preserving smoothing before segmentation, for noisy sources such as JPEGs.
   * The colour difference, in 8-bit channel units, that still counts as noise. 0 is off.
   */
  denoise: number
  /**
   * Largest residual a gradient fill may leave and still be used, as a root-mean-
   * square colour error in 8-bit levels. Higher accepts rougher gradients. 0 turns
   * gradients off, so every region is a flat colour.
   */
  gradientSensitivity: number
  /** Maximum number of colour stops in a gradient, from 2. */
  gradientComplexity: number
  /**
   * Width in pixels of the stroke, in its own fill, given to each shape that has a
   * later-painted shape alongside it. The stroke reaches under the neighbour and
   * closes the hairline gap a renderer would leave between them, and widens the
   * shape by half this much elsewhere. 0 is off, for pure abutting geometry.
   */
  seamGuard: number
  /**
   * Maximum number of distinct flat colours. 0 is no limit.
   *
   * With gradients on, regions are recoloured to the nearest of that many and
   * neighbours that end up alike are merged; gradients are not affected. With
   * gradients off, the image is taken to be exactly that many solid colours and
   * every pixel is given to the nearest, which suits ink drawings and scans.
   */
  colors: number
  /**
   * Thin lines of even width up to this many pixels are drawn as strokes along
   * their centreline, not as filled outlines. 0 is off.
   */
  strokeWidth: number
}

export const DEFAULT_PARAMS: Params = {
  tolerance: 0.4,
  cornerThreshold: 35,
  detail: 16,
  regionMerging: 2,
  denoise: 0,
  gradientSensitivity: 6,
  gradientComplexity: 6,
  seamGuard: 0.4,
  colors: 0,
  strokeWidth: 0,
}
