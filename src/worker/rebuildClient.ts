import type { Fix, RasterImage, RebuildDocument, RebuildStep, VectorDocument } from '../engine'
import type { Usage } from '../ai/models'
import { Cancelled } from './client'
import type { ClaudeAccess, FromRebuildWorker, RebuildOutcome, Refined, ToRebuildWorker } from './rebuildProtocol'

export type { ClaudeAccess } from './rebuildProtocol'

interface Progress {
  onStep: (step: RebuildStep) => void
  onUsage: (usage: Usage) => void
}

export interface RebuildRequest extends Progress {
  image: RasterImage
  traced: VectorDocument
  access: ClaudeAccess
  model: string
  review: boolean
  attempts: number
}

export interface RefineRequest extends Progress {
  image: RasterImage
  traced: VectorDocument
  /** The rebuild being corrected. */
  outcome: RebuildOutcome
  /** Every correction wanted, including those the review made. */
  fixes: Fix[]
  note: string
  current: RebuildDocument
  access: ClaudeAccess | null
  model: string
}

/**
 * Runs the AI rebuild in a Web Worker, one job at a time. The worker asks Claude and
 * does the building and fitting, which take tens of seconds, so the page stays
 * responsive. Cancelling terminates the worker; requests in flight are dropped.
 */
export class Rebuilder {
  private worker: Worker | null = null
  private jobId = 0
  private pending: { reject: (e: Error) => void } | null = null

  get busy(): boolean {
    return this.pending !== null
  }

  run(request: RebuildRequest): Promise<RebuildOutcome> {
    const { image, traced, access, model, review, attempts } = request
    return this.start<RebuildOutcome>(request, (jobId) => ({ type: 'run', jobId, width: image.width, height: image.height, data: image.data, traced, access, model, review, attempts }), 'result')
  }

  /** Builds again from the answers already given, with corrections. Claude is asked only if there is a note. */
  refine(request: RefineRequest): Promise<Refined> {
    const { image, traced, outcome, fixes, note, current, access, model } = request
    return this.start<Refined>(
      request,
      (jobId) => ({ type: 'refine', jobId, width: image.width, height: image.height, data: image.data, traced, scene: outcome.scene, lines: outcome.lines, forms: outcome.forms, fixes, note, current, access, model }),
      'refined',
    )
  }

  private start<T>(progress: Progress, message: (jobId: number) => ToRebuildWorker, done: 'result' | 'refined'): Promise<T> {
    this.cancel()
    const worker = new Worker(new URL('./rebuild.worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    const jobId = ++this.jobId
    return new Promise((resolve, reject) => {
      this.pending = { reject }
      const finish = () => {
        this.pending = null
        worker.terminate()
        if (this.worker === worker) this.worker = null
      }
      worker.onmessage = (event: MessageEvent<FromRebuildWorker>) => {
        const reply = event.data
        if (reply.jobId !== jobId) return
        if (reply.type === 'step') progress.onStep(reply.step)
        else if (reply.type === 'usage') progress.onUsage(reply.usage)
        else if (reply.type === 'error') {
          finish()
          reject(new Error(reply.message))
        } else if (reply.type === done) {
          finish()
          resolve(reply.result as T)
        }
      }
      worker.onerror = (event) => {
        finish()
        reject(new Error(event.message || 'The rebuild stopped unexpectedly.'))
      }
      worker.postMessage(message(jobId))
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
}
