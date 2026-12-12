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
}

export const DEFAULT_PARAMS: Params = {
  tolerance: 0.4,
  cornerThreshold: 35,
  detail: 16,
  regionMerging: 2,
  denoise: 0,
}
