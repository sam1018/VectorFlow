import type { Params, RasterImage, Recommendation, StageId, VectorResult } from '../engine'
import type { FromWorker, ToWorker } from './protocol'

/** Thrown into a run's promise when it is cancelled or replaced by a newer run. */
export class Cancelled extends Error {
  constructor() {
    super('Cancelled')
  }
}

/**
 * Runs the engine in a Web Worker, one job at a time.
 *
 * The engine is a single synchronous call, so a running job cannot be asked to
 * stop. Cancelling terminates the worker and the next run starts a fresh one. Jobs
 * take well under a second, so nothing worth keeping is lost.
 */
export interface RunOutcome {
  result: VectorResult
  /** The settings Auto chose, when the run was asked to choose them. */
  choice: Recommendation | null
}

export class Vectorizer {
  private worker: Worker | null = null
  private jobId = 0
  private pending: { resolve: (r: RunOutcome) => void; reject: (e: Error) => void; onStage: (s: StageId) => void } | null = null

  get busy(): boolean {
    return this.pending !== null
  }

  run(image: RasterImage, params: Params, auto: boolean, onStage: (stage: StageId) => void): Promise<RunOutcome> {
    this.cancel()
    const worker = this.start()
    const jobId = ++this.jobId
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject, onStage }
      // The pixels are copied, not transferred: the source image must survive every run.
      const message: ToWorker = { type: 'run', jobId, width: image.width, height: image.height, data: image.data, params, auto }
      worker.postMessage(message)
    })
  }

  cancel(): void {
    if (!this.pending) return
    this.worker?.terminate()
    this.worker = null
    const { reject } = this.pending
    this.pending = null
    reject(new Cancelled())
  }

  private start(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('./vectorize.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      const message = event.data
      if (!this.pending || message.jobId !== this.jobId) return
      if (message.type === 'progress') {
        this.pending.onStage(message.stage)
        return
      }
      const { resolve, reject } = this.pending
      this.pending = null
      if (message.type === 'result') resolve({ result: message.result, choice: message.choice })
      else reject(new Error(message.message))
    }
    worker.onerror = (event) => {
      const pending = this.pending
      this.pending = null
      this.worker?.terminate()
      this.worker = null
      pending?.reject(new Error(event.message || 'The vectorizer stopped unexpectedly.'))
    }
    this.worker = worker
    return worker
  }
}
