import { vectorize } from '../engine'
import type { FromWorker, ToWorker } from './protocol'

const post = (message: FromWorker) => self.postMessage(message)

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const { jobId, width, height, data, params } = event.data
  try {
    const result = vectorize({ width, height, data }, params, (stage) => post({ type: 'progress', jobId, stage }))
    post({ type: 'result', jobId, result })
  } catch (error) {
    post({ type: 'error', jobId, message: error instanceof Error ? error.message : String(error) })
  }
}
