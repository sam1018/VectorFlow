import type { RasterImage, RebuildStep, VectorDocument } from '../engine'
import type { Usage } from '../ai/models'
import { Cancelled } from './client'
import type { FromRebuildWorker, RebuildOutcome, ToRebuildWorker } from './rebuildProtocol'

export type ClaudeAccess = ToRebuildWorker['access']

export interface RebuildRequest {
  image: RasterImage
  traced: VectorDocument
  access: ClaudeAccess
  model: string
  review: boolean
  attempts: number
  onStep: (step: RebuildStep) => void
  onUsage: (usage: Usage) => void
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
        const message = event.data
        if (message.jobId !== jobId) return
        if (message.type === 'step') request.onStep(message.step)
        else if (message.type === 'usage') request.onUsage(message.usage)
        else if (message.type === 'result') {
          finish()
          resolve(message.result)
        } else {
          finish()
          reject(new Error(message.message))
        }
      }
      worker.onerror = (event) => {
        finish()
        reject(new Error(event.message || 'The rebuild stopped unexpectedly.'))
      }
      const { image, traced, access, model, review, attempts } = request
      const message: ToRebuildWorker = { type: 'run', jobId, width: image.width, height: image.height, data: image.data, traced, access, model, review, attempts }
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
}
