/**
 * The engine's output. Everything downstream (SVG export, X-Ray view, statistics,
 * inspector) reads this one structure, so what is displayed is what is exported.
 */

export interface RasterImage {
  width: number
  height: number
  /** RGBA, 8 bits per channel, not premultiplied. */
  data: Uint8ClampedArray
}

/** sRGB colour, channels 0 to 255, alpha 0 to 1. */
export interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

export interface Point {
  x: number
  y: number
}

export type Segment =
  | { t: 'L'; x: number; y: number }
  | { t: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }

/**
 * A closed loop. The last segment ends on `start`, so the number of anchor points
 * equals `segs.length`.
 */
export interface Subpath {
  start: Point
  segs: Segment[]
}

export interface GradientStop {
  /** 0 to 1 along the gradient. */
  offset: number
  color: RGBA
}

/** Coordinates are absolute, in document units (`gradientUnits="userSpaceOnUse"`). */
export type Gradient =
  | { kind: 'linear'; x1: number; y1: number; x2: number; y2: number; stops: GradientStop[] }
  | { kind: 'radial'; cx: number; cy: number; r: number; stops: GradientStop[] }

export type Fill = { kind: 'flat'; color: RGBA } | { kind: 'gradient'; ref: number }

export interface Shape {
  /** Stable within one run. */
  id: string
  fill: Fill
  /** The first subpath is the outer loop, the rest are holes (even-odd fill). */
  subpaths: Subpath[]
  role: 'artwork' | 'background'
  visible: boolean
  /** True when no clean fill model fitted and a fallback was used. */
  approximated: boolean
  /** Deviation of the fitted outline from the traced boundary, in pixels. */
  fitError: { max: number; rms: number }
  /**
   * True when a shape painted later lies alongside this one. Renderers leave a
   * hairline gap between two abutting anti-aliased shapes; when the document has a
   * seam guard, this shape gets a thin stroke in its own fill, which reaches under
   * the neighbour and closes the gap.
   */
  seamGuard?: boolean
}

export interface VectorDocument {
  width: number
  height: number
  /** Referenced from `Shape.fill` by index. */
  gradients: Gradient[]
  /** Paint order, back to front. */
  shapes: Shape[]
  /**
   * Width, in document units, of the stroke drawn around shapes flagged `seamGuard`.
   * 0 or absent is none.
   */
  seamGuard?: number
}
