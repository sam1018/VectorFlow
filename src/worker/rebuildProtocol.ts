import type { RebuildResult, RebuildStep, VectorDocument } from '../engine'
import type { Usage } from '../ai/models'

export type ToRebuildWorker = {
  type: 'run'
  jobId: number
  width: number
  height: number
  data: Uint8ClampedArray
  /** The trace of the same image. */
  traced: VectorDocument
  /** How Claude is reached: through this page's local server, or directly with the user's key. */
  access: { via: 'local' } | { via: 'key'; apiKey: string }
  model: string
  review: boolean
  /** How many times to describe and build; the closest to the picture is kept. */
  attempts: number
}

/** `RebuildResult` holds a Map, which crosses to the page as a plain list. */
export type RebuildOutcome = Omit<RebuildResult, 'forms'> & { forms: [string, string][] }

export type FromRebuildWorker =
  | { type: 'step'; jobId: number; step: RebuildStep }
  | { type: 'usage'; jobId: number; usage: Usage }
  | { type: 'result'; jobId: number; result: RebuildOutcome }
  | { type: 'error'; jobId: number; message: string }
