import { createRequire } from 'node:module'
import { Preset, vectorize as vtracerVectorize } from '@neplex/vectorizer'
import { recommend, serializeSvg, vectorize, type RasterImage, type VectorDocument } from '../../src/engine'
import type { CorpusCase } from '../corpus/manifest'

export interface TraceInput {
  image: RasterImage
  png: Buffer
  corpusCase: CorpusCase
}

export interface TraceOutput {
  svg: string
  /** Present for VectorFlow's own engine, so gradient geometry can be checked exactly. */
  doc?: VectorDocument
}

export interface Tracer {
  name: string
  /** Why this tracer is in the report. */
  role: 'baseline' | 'floor' | 'vectorflow'
  /** Cases the tracer cannot attempt are skipped, not failed. */
  supports(corpusCase: CorpusCase): boolean
  trace(input: TraceInput): Promise<TraceOutput>
}

/**
 * Not a vectorizer: one rectangle in the image's mean colour. It exists to prove
 * that the harness fails bad output, and it is replaced by the real engine in M1.
 */
export const meanColorFloor: Tracer = {
  name: 'mean-colour floor',
  role: 'floor',
  supports: () => true,
  async trace({ image }) {
    const { width, height, data } = image
    let r = 0
    let g = 0
    let b = 0
    let a = 0
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] / 255
      r += data[i] * alpha
      g += data[i + 1] * alpha
      b += data[i + 2] * alpha
      a += alpha
    }
    const n = width * height
    const color = a > 0 ? { r: r / a, g: g / a, b: b / a, a: a / n } : { r: 0, g: 0, b: 0, a: 0 }
    const doc: VectorDocument = {
      width,
      height,
      gradients: [],
      shapes: [
        {
          id: 's0',
          fill: { kind: 'flat', color },
          subpaths: [
            {
              start: { x: 0, y: 0 },
              segs: [
                { t: 'L', x: width, y: 0 },
                { t: 'L', x: width, y: height },
                { t: 'L', x: 0, y: height },
                { t: 'L', x: 0, y: 0 },
              ],
            },
          ],
          role: 'artwork',
          visible: true,
          approximated: true,
          fitError: { max: 0, rms: 0 },
        },
      ],
    }
    return { svg: serializeSvg(doc), doc }
  },
}

/** VTracer through the @neplex/vectorizer binding, with the binding's default configuration. */
export const vtracerDefault: Tracer = {
  name: 'VTracer (default)',
  role: 'baseline',
  supports: () => true,
  trace: async ({ png }) => ({ svg: await vtracerVectorize(png) }),
}

/**
 * VTracer with its built-in "photo" preset, as a second configuration. On this
 * corpus neither preset recovers gradients: a smooth ramp comes out as a single
 * flat fill, at every colour-layer setting tried.
 */
export const vtracerPhoto: Tracer = {
  name: 'VTracer (photo preset)',
  role: 'baseline',
  supports: () => true,
  trace: async ({ png }) => ({ svg: await vtracerVectorize(png, Preset.Photo) }),
}

interface PotraceModule {
  trace(
    image: Buffer,
    options: { color?: string; background?: string },
    callback: (error: Error | null, svg: string) => void,
  ): void
}

/**
 * Potrace (JavaScript port, GPL-2.0, development-time only). It traces two-colour
 * images, so it runs only on cases marked bilevel and is told their two colours.
 */
export const potrace: Tracer = {
  name: 'Potrace (default)',
  role: 'baseline',
  supports: (c) => c.bilevel !== undefined,
  trace({ png, corpusCase }) {
    const lib = createRequire(import.meta.url)('potrace') as PotraceModule
    const { foreground, background } = corpusCase.bilevel!
    return new Promise((resolve, reject) => {
      lib.trace(png, { color: foreground, background }, (error, svg) =>
        error ? reject(error) : resolve({ svg }),
      )
    })
  },
}

/** VectorFlow's own engine at default settings. */
export const vectorflow: Tracer = {
  name: 'VectorFlow',
  role: 'vectorflow',
  supports: () => true,
  async trace({ image }) {
    const { doc } = vectorize(image)
    return { svg: serializeSvg(doc), doc }
  },
}

/** VectorFlow with the settings its Auto mode chooses for the image. */
export const vectorflowAuto: Tracer = {
  name: 'VectorFlow (Auto)',
  role: 'vectorflow',
  supports: () => true,
  async trace({ image }) {
    const { doc } = vectorize(image, recommend(image).params)
    return { svg: serializeSvg(doc), doc }
  },
}

export const ALL_TRACERS: Tracer[] = [vectorflow, vectorflowAuto, vtracerDefault, vtracerPhoto, potrace, meanColorFloor]
