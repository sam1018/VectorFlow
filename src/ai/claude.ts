/**
 * Reaching Claude with the user's own API key, straight from the browser.
 *
 * There is no VectorFlow server. The key the user enters is sent only to Anthropic,
 * with the SDK's explicit opt-in for browser use. That opt-in exists because a key
 * shipped inside a web page is public; here the key is the user's own and never
 * leaves their browser except in requests to Anthropic.
 */
import Anthropic from '@anthropic-ai/sdk'
import type { Ask, Picture, Question } from '../engine'
import type { Usage } from './models'

/** The part of the SDK client this module uses; tests supply a stand-in. */
export interface MessagesClient {
  messages: {
    stream(
      body: Anthropic.MessageStreamParams,
      options?: { signal?: AbortSignal },
    ): { finalMessage(): Promise<Pick<Anthropic.Message, 'content' | 'stop_reason' | 'usage'>> }
  }
}

export interface ClaudeOptions {
  apiKey: string
  model: string
  /** Turns a picture into PNG bytes, base64-encoded. */
  encode: (picture: Picture) => Promise<string>
  signal?: AbortSignal
  /** Called after each question with what it used. */
  onUsage?: (step: Question['step'], usage: Usage) => void
  /** For tests. */
  client?: MessagesClient
}

/** Room for the longest answer (a scene with a few hundred shapes) and the model's thinking. */
const MAX_TOKENS = 32000

/** An `ask` for the engine's rebuild that sends each question to Claude. */
export function createClaudeAsk(options: ClaudeOptions): Ask {
  const client: MessagesClient = options.client ?? new Anthropic({ apiKey: options.apiKey, dangerouslyAllowBrowser: true })
  return async (question) => {
    const content: Anthropic.ContentBlockParam[] = []
    for (const picture of question.pictures) {
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: await options.encode(picture) } })
    }
    content.push({ type: 'text', text: question.text })
    let message: Awaited<ReturnType<ReturnType<MessagesClient['messages']['stream']>['finalMessage']>>
    try {
      // Streamed, because a long answer can outlast a plain request's time limit.
      message = await client.messages
        .stream({ model: options.model, max_tokens: MAX_TOKENS, system: question.system, messages: [{ role: 'user', content }] }, { signal: options.signal })
        .finalMessage()
    } catch (error) {
      throw new Error(explain(error))
    }
    options.onUsage?.(question.step, {
      inputTokens: message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0),
      outputTokens: message.usage.output_tokens,
    })
    if (message.stop_reason === 'refusal') throw new Error('Claude declined to answer this request.')
    if (message.stop_reason === 'max_tokens') throw new Error('Claude ran out of room before finishing its answer. The picture may have too many shapes; try tracing it with fewer colours.')
    let text = ''
    for (const block of message.content) if (block.type === 'text') text += block.text
    return text
  }
}

/** An API failure in words a user can act on. */
export function explain(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'Anthropic did not accept the API key. Check it in the Claude Console and enter it again.'
  if (error instanceof Anthropic.PermissionDeniedError) return 'This API key is not allowed to use the chosen model.'
  if (error instanceof Anthropic.RateLimitError) return 'Anthropic is limiting requests for this key right now, or its spending limit has been reached. Wait a minute and try again.'
  if (error instanceof Anthropic.APIUserAbortError) return 'Cancelled'
  if (error instanceof Anthropic.APIConnectionError) return 'Could not reach Anthropic. Check the network connection and try again.'
  if (error instanceof Anthropic.APIError) {
    if (error.status === 529 || (error.status ?? 0) >= 500) return 'Anthropic is overloaded or having trouble right now. Try again in a little while.'
    if (error.status === 413) return 'The picture is too large to send. Try a smaller image.'
    return `Anthropic rejected the request: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}
