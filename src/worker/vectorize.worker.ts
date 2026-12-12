import { recommend, vectorize } from '../engine'
import type { FromWorker, ToWorker } from './protocol'

const post = (message: FromWorker) => self.postMessage(message)

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const { jobId, width, height, data, params, auto } = event.data
  try {
    const image = { width, height, data }
    const choice = auto ? recommend(image) : null
    const result = vectorize(image, choice ? choice.params : params, (stage) => post({ type: 'progress', jobId, stage }))
    post({ type: 'result', jobId, result, choice })
  } catch (error) {
    post({ type: 'error', jobId, message: error instanceof Error ? error.message : String(error) })
  }
}
