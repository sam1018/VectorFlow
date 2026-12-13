import { createClaudeAsk } from '../ai/claude'
import { encodePng } from '../ai/encodePng'
import { createLocalAsk } from '../ai/local'
import type { Usage } from '../ai/models'
import type { Question } from '../engine'
import { rebuild } from '../engine'
import type { FromRebuildWorker, ToRebuildWorker } from './rebuildProtocol'

const post = (message: FromRebuildWorker) => self.postMessage(message)

self.onmessage = async (event: MessageEvent<ToRebuildWorker>) => {
  const { jobId, width, height, data, traced, access, model, review, attempts } = event.data
  try {
    const total = { inputTokens: 0, outputTokens: 0 }
    const onUsage = (_step: Question['step'], usage: Usage) => {
      total.inputTokens += usage.inputTokens
      total.outputTokens += usage.outputTokens
      post({ type: 'usage', jobId, usage: { ...total } })
    }
    const ask = access.via === 'local' ? createLocalAsk({ model, encode: encodePng, onUsage }) : createClaudeAsk({ apiKey: access.apiKey, model, encode: encodePng, onUsage })
    const result = await rebuild({ width, height, data }, traced, ask, { review, attempts, onStep: (step) => post({ type: 'step', jobId, step }) })
    post({ type: 'result', jobId, result: { ...result, forms: [...result.forms] } })
  } catch (error) {
    post({ type: 'error', jobId, message: error instanceof Error ? error.message : String(error) })
  }
}
