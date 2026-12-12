/**
 * Ground-truth corpus. Each case is a hand-written SVG in ./ground-truth with the
 * properties a perfect reconstruction would have. Anchor counts are in cubic Bézier
 * terms: a circle is 4, a rounded rectangle is 8, a polygon is its vertex count.
 */

export interface GradientExpectation {
  type: 'linear' | 'radial'
  /** Direction of a linear gradient in degrees, y down. Compared modulo 180. */
  angleDeg?: number
}

export interface CorpusCase {
  id: string
  set: 'flat' | 'gradient'
  description: string
  expected: {
    shapes: number
    /** Extra or missing shapes still accepted. Default 0. */
    shapesTolerance?: number
    anchors: number
    /** Hard ceiling on anchors. Default: 1.5 x `anchors`, rounded up. */
    anchorsMax?: number
    gradients: GradientExpectation[]
  }
  /** The preset Auto mode should choose for this case. */
  auto: 'flat-logo' | 'smooth-gradient'
  /** Two-colour artwork that a bilevel tracer (Potrace) can attempt. */
  bilevel?: { foreground: string; background: string }
  /** Points, in the 256-unit viewBox, where the output's alpha must be 0 (holes, transparency). */
  transparentAt?: { x: number; y: number }[]
}

export const VIEWBOX = 256
export const RENDER_SIZES = [256, 1024] as const
/** Acceptance targets are judged at this size. */
export const TARGET_SIZE = 1024

/** Sets the engine is required to pass, at every render size. */
export const ENFORCED_SETS: ReadonlyArray<CorpusCase['set']> = ['flat', 'gradient']

export const TARGETS = {
  minSsim: 0.97,
  maxFractionOver: 0.02,
  anchorFactor: 1.5,
  maxAngleErrorDeg: 2,
} as const

export const CORPUS: CorpusCase[] = [
  {
    id: 'rect',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Axis-aligned rectangle on white',
    expected: { shapes: 2, anchors: 8, anchorsMax: 8, gradients: [] },
    bilevel: { foreground: '#1b3a6b', background: '#ffffff' },
  },
  {
    id: 'circle',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Circle on white',
    expected: { shapes: 2, anchors: 8, anchorsMax: 12, gradients: [] },
    bilevel: { foreground: '#111111', background: '#ffffff' },
  },
  {
    id: 'rounded-icon',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Rounded square: straight edges meeting arcs',
    expected: { shapes: 2, anchors: 12, gradients: [] },
    bilevel: { foreground: '#8f1d14', background: '#ffffff' },
  },
  {
    id: 'star',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Ten-point polygon: anti-aliased diagonals and sharp corners',
    expected: { shapes: 2, anchors: 14, gradients: [] },
    bilevel: { foreground: '#1a1a1a', background: '#ffffff' },
  },
  {
    id: 'flat-logo',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Four flat colours: triangle, circle inside it, separate square',
    expected: { shapes: 4, anchors: 15, gradients: [] },
  },
  {
    id: 'nested',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Concentric circles with a square in the middle',
    expected: { shapes: 5, anchors: 20, gradients: [] },
  },
  {
    id: 'letter-o',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Ring on a transparent background; the centre must stay a hole',
    expected: { shapes: 1, anchors: 8, gradients: [] },
    transparentAt: [
      { x: 128, y: 128 },
      { x: 8, y: 8 },
    ],
  },
  {
    id: 'alpha-overlay',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Half-transparent circle overlapping an opaque one',
    // A tracer that cannot recover the overlap will emit the lens as a fourth shape.
    expected: { shapes: 3, shapesTolerance: 1, anchors: 12, gradients: [] },
  },
  {
    id: 'thin-lines',
    set: 'flat',
    auto: 'flat-logo',
    description: 'Hairlines: a straight stroke, a circle outline and a curve, about a pixel wide at 256 px',
    // The disc inside the circle outline is cut off from the background, so it may come out as a fifth shape.
    expected: { shapes: 4, shapesTolerance: 1, anchors: 22, gradients: [] },
  },
  {
    id: 'linear-2stop',
    set: 'gradient',
    auto: 'smooth-gradient',
    description: 'Full-canvas diagonal two-stop linear gradient',
    expected: { shapes: 1, anchors: 4, gradients: [{ type: 'linear', angleDeg: 45 }] },
  },
  {
    id: 'linear-multistop',
    set: 'gradient',
    auto: 'smooth-gradient',
    description: 'Full-canvas horizontal four-stop linear gradient',
    expected: { shapes: 1, anchors: 4, gradients: [{ type: 'linear', angleDeg: 0 }] },
  },
  {
    id: 'radial',
    set: 'gradient',
    auto: 'smooth-gradient',
    description: 'Three-stop radial gradient in a circle on a dark background',
    expected: { shapes: 2, anchors: 8, gradients: [{ type: 'radial' }] },
  },
  {
    id: 'gradient-on-flat',
    set: 'gradient',
    auto: 'smooth-gradient',
    description: 'Rounded square with a vertical gradient on a flat background',
    expected: { shapes: 2, anchors: 12, gradients: [{ type: 'linear', angleDeg: 90 }] },
  },
]
