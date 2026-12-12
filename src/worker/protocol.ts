import type { Params, StageId, VectorResult } from '../engine'

export type ToWorker = {
  type: 'run'
  jobId: number
  width: number
  height: number
  data: Uint8ClampedArray
  params: Params
}

export type FromWorker =
  | { type: 'progress'; jobId: number; stage: StageId }
  | { type: 'result'; jobId: number; result: VectorResult }
  | { type: 'error'; jobId: number; message: string }
