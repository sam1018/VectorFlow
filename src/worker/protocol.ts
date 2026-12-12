import type { Params, Recommendation, StageId, VectorResult } from '../engine'

export type ToWorker = {
  type: 'run'
  jobId: number
  width: number
  height: number
  data: Uint8ClampedArray
  params: Params
  /** Let the engine choose the settings from the image; `params` is then ignored. */
  auto: boolean
}

export type FromWorker =
  | { type: 'progress'; jobId: number; stage: StageId }
  | { type: 'result'; jobId: number; result: VectorResult; choice: Recommendation | null }
  | { type: 'error'; jobId: number; message: string }
