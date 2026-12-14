import type { Fix, FitReport, LineSpec, RebuildDocument, RebuildResult, RebuildStep, Scene, VectorDocument } from '../engine'
import type { Usage } from '../ai/models'

/** How Claude is reached: through this page's local server, or directly with the user's key. */
export type ClaudeAccess = { via: 'local' } | { via: 'key'; apiKey: string }

interface Picture {
  width: number
  height: number
  data: Uint8ClampedArray
  /** The trace of the same image. */
  traced: VectorDocument
}

export type ToRebuildWorker =
  | (Picture & {
      type: 'run'
      jobId: number
      access: ClaudeAccess
      model: string
      review: boolean
      /** How many times to describe and build; the closest to the picture is kept. */
      attempts: number
    })
  | (Picture & {
      /** Build again from answers already given, with corrections; ask Claude only to read a note. */
      type: 'refine'
      jobId: number
      scene: Scene
      lines: LineSpec[]
      forms: [string, string][]
      /** Every correction wanted, including those the review made. */
      fixes: Fix[]
      /** What the user wrote about the result, or an empty string. */
      note: string
      /** The drawing the note is about. */
      current: RebuildDocument
      access: ClaudeAccess | null
      model: string
    })

/** `RebuildResult` holds a Map, which crosses to the page as a plain list. */
export type RebuildOutcome = Omit<RebuildResult, 'forms'> & { forms: [string, string][] }

export interface Refined {
  doc: RebuildDocument
  fit: FitReport
  difference: number
  notes: string[]
  /** Corrections Claude derived from the note. */
  fromNote: Fix[]
}

export type FromRebuildWorker =
  | { type: 'step'; jobId: number; step: RebuildStep }
  | { type: 'usage'; jobId: number; usage: Usage }
  | { type: 'result'; jobId: number; result: RebuildOutcome }
  | { type: 'refined'; jobId: number; result: Refined }
  | { type: 'error'; jobId: number; message: string }
