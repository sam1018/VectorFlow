/** The Claude models offered for a rebuild, with list prices in US dollars per million tokens. */
export interface ModelChoice {
  id: string
  label: string
  /** One line for the model picker. */
  note: string
  inputPrice: number
  outputPrice: number
}

export const MODELS: ModelChoice[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Recommended', inputPrice: 4, outputPrice: 20 },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: 'Most capable; about twice the price', inputPrice: 8, outputPrice: 40 },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Cheaper; makes more labelling mistakes', inputPrice: 2, outputPrice: 10 },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Cheapest; least reliable for this task', inputPrice: 0.1, outputPrice: 0.5 },
]

export const DEFAULT_MODEL = MODELS[0].id

export interface Usage {
  inputTokens: number
  outputTokens: number
}

/** What a run cost at list prices. Unknown models cost nothing here rather than guessing. */
export function costOf(model: string, usage: Usage): number {
  const choice = MODELS.find((m) => m.id === model)
  if (!choice) return 0
  return (usage.inputTokens * choice.inputPrice + usage.outputTokens * choice.outputPrice) / 1e6
}
