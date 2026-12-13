import { DEFAULT_PARAMS, type Params } from './params'

export interface Preset {
  id: string
  name: string
  /** One line on what kind of artwork it suits. */
  summary: string
  params: Params
}

const preset = (id: string, name: string, summary: string, overrides: Partial<Params>): Preset => ({
  id,
  name,
  summary,
  params: { ...DEFAULT_PARAMS, ...overrides },
})

/**
 * Starting points for common kinds of artwork. Each is only a bundle of parameter
 * values; every parameter can still be changed afterwards.
 */
export const PRESETS: Preset[] = [
  preset('balanced', 'Balanced', 'A sensible start for most artwork.', {}),
  preset('flat-logo', 'Flat logo', 'Solid colours and crisp shapes. Gradients are off.', {
    gradientSensitivity: 0,
    regionMerging: 3,
    detail: 24,
    tolerance: 0.5,
  }),
  preset('minimal-icon', 'Minimal icon', 'Few colours and the fewest anchors, at some cost in accuracy.', {
    gradientSensitivity: 0,
    regionMerging: 4,
    detail: 48,
    tolerance: 0.8,
    colors: 8,
  }),
  preset('line-art', 'Line art', 'Sketches and outlines. Thin lines become strokes with an editable width.', {
    gradientSensitivity: 0,
    strokeWidth: 8,
    detail: 8,
  }),
  preset('ink-drawing', 'Ink drawing', 'Scanned pen and ink. Two solid colours, keeping fine hatching and the gaps in it.', {
    gradientSensitivity: 0,
    colors: 2,
    detail: 6,
  }),
  preset('smooth-gradient', 'Smooth gradient art', 'Shaded artwork. Accepts rougher gradients and more colour stops.', {
    gradientSensitivity: 10,
    gradientComplexity: 8,
    denoise: 8,
  }),
  preset('high-fidelity', 'High-fidelity illustration', 'Keeps small details and follows edges closely. More anchors.', {
    tolerance: 0.25,
    detail: 6,
    regionMerging: 1.5,
    gradientComplexity: 8,
    denoise: 8,
  }),
]
