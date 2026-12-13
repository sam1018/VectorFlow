import { createClaudeAsk } from '../ai/claude'
import { encodePng } from '../ai/encodePng'
import { rebuild } from '../engine'
import type { FromRebuildWorker, ToRebuildWorker } from './rebuildProtocol'

const post = (message: FromRebuildWorker) => self.postMessage(message)

self.onmessage = async (event: MessageEvent<ToRebuildWorker>) => {
  const { jobId, width, height, data, traced, apiKey, model, review } = event.data
  try {
    const total = { inputTokens: 0, outputTokens: 0 }
    const ask = createClaudeAsk({
      apiKey,
      model,
      encode: encodePng,
      onUsage: (_step, usage) => {
        total.inputTokens += usage.inputTokens
        total.outputTokens += usage.outputTokens
        post({ type: 'usage', jobId, usage: { ...total } })
      },
    })
    const result = await rebuild({ width, height, data }, traced, ask, { review, onStep: (step) => post({ type: 'step', jobId, step }) })
    post({ type: 'result', jobId, result: { ...result, forms: [...result.forms] } })
  } catch (error) {
    post({ type: 'error', jobId, message: error instanceof Error ? error.message : String(error) })
  }
}
