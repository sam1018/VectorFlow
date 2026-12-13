/**
 * Reaching Claude through the app's own local server, which passes each question to
 * the Claude Code tool on this computer. No key is involved: the tool uses the account
 * it is signed in to. Available only when the app is served by its dev or preview
 * server on a machine with Claude Code installed.
 */
import type { Ask, Picture, Question } from '../engine'
import type { Usage } from './models'

/** Sent with every request; the local server refuses requests without it. */
const MARKER = { 'x-vectorflow': '1' }

export interface LocalStatus {
  available: boolean
  /** The installed Claude Code version, when available. */
  version: string | null
}

/** Whether this page's server can reach Claude Code. Never throws. */
export async function localStatus(fetcher: typeof fetch = fetch): Promise<LocalStatus> {
  try {
    const response = await fetcher('/api/claude/status', { headers: MARKER })
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) return { available: false, version: null }
    const body = (await response.json()) as Partial<LocalStatus>
    return { available: body.available === true, version: typeof body.version === 'string' ? body.version : null }
  } catch {
    return { available: false, version: null }
  }
}

export interface LocalOptions {
  model: string
  encode: (picture: Picture) => Promise<string>
  signal?: AbortSignal
  onUsage?: (step: Question['step'], usage: Usage) => void
  /** For tests. */
  fetcher?: typeof fetch
}

/** An `ask` for the engine's rebuild that goes through the local server. */
export function createLocalAsk(options: LocalOptions): Ask {
  const fetcher = options.fetcher ?? fetch
  return async (question) => {
    const pictures: string[] = []
    for (const picture of question.pictures) pictures.push(await options.encode(picture))
    let response: Response
    try {
      response = await fetcher('/api/claude/ask', {
        method: 'POST',
        headers: { ...MARKER, 'content-type': 'application/json' },
        body: JSON.stringify({ model: options.model, system: question.system, text: question.text, pictures }),
        signal: options.signal,
      })
    } catch {
      throw new Error('Could not reach the local VectorFlow server. Is it still running?')
    }
    let body: { text?: unknown; inputTokens?: unknown; outputTokens?: unknown; error?: unknown }
    try {
      body = (await response.json()) as typeof body
    } catch {
      throw new Error('The local server gave an answer that could not be read.')
    }
    if (!response.ok || typeof body.text !== 'string') throw new Error(typeof body.error === 'string' ? body.error : `The local server failed (${response.status}).`)
    options.onUsage?.(question.step, { inputTokens: Number(body.inputTokens) || 0, outputTokens: Number(body.outputTokens) || 0 })
    return body.text
  }
}
