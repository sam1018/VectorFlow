import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { createClaudeAsk, explain, type MessagesClient } from '../../src/ai/claude'
import { looksLikeKey } from '../../src/ai/key'
import { costOf, DEFAULT_MODEL, MODELS } from '../../src/ai/models'
import type { Picture, Question } from '../../src/engine'

const picture = (kind: Picture['kind']): Picture => ({ kind, width: 2, height: 1, data: new Uint8ClampedArray(8) })
const question: Question = { step: 'scene', key: 'scene', system: 'Be exact.', pictures: [picture('source'), picture('map')], text: 'Describe it.' }

/** A stand-in client that records what it was sent and replies as told. */
function fake(reply: Partial<Anthropic.Message> | Error) {
  const sent: { body: Anthropic.MessageStreamParams; signal?: AbortSignal }[] = []
  const client: MessagesClient = {
    messages: {
      stream: (body, options) => {
        sent.push({ body, signal: options?.signal })
        return {
          finalMessage: async () => {
            if (reply instanceof Error) throw reply
            return { content: [], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 }, ...reply } as Anthropic.Message
          },
        }
      },
    },
  }
  return { client, sent }
}

const text = (t: string) => ({ type: 'text', text: t, citations: null }) as Anthropic.TextBlock

describe('asking Claude', () => {
  it('sends the pictures as PNG blocks before the text, with the system prompt and model', async () => {
    const { client, sent } = fake({ content: [text('{"a":'), text('1}')], usage: { input_tokens: 900, output_tokens: 50, cache_read_input_tokens: 100 } as Anthropic.Usage })
    const used: unknown[] = []
    const signal = new AbortController().signal
    const ask = createClaudeAsk({ apiKey: 'unused', model: 'claude-opus-5-5', encode: async (p) => `png-${p.kind}`, client, signal, onUsage: (step, usage) => used.push([step, usage]) })
    expect(await ask(question)).toBe('{"a":1}')
    expect(sent).toHaveLength(1)
    const { body } = sent[0]
    expect(body.model).toBe('claude-opus-5-5')
    expect(body.system).toBe('Be exact.')
    expect(body.max_tokens).toBeGreaterThanOrEqual(16000)
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'png-source' } },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'png-map' } },
          { type: 'text', text: 'Describe it.' },
        ],
      },
    ])
    expect(sent[0].signal).toBe(signal)
    // Cached input counts as input.
    expect(used).toEqual([['scene', { inputTokens: 1000, outputTokens: 50 }]])
  })

  it('turns a refusal or a cut-off answer into an error instead of returning partial text', async () => {
    const refused = createClaudeAsk({ apiKey: 'unused', model: DEFAULT_MODEL, encode: async () => '', client: fake({ stop_reason: 'refusal' }).client })
    await expect(refused(question)).rejects.toThrow(/declined/)
    const cut = createClaudeAsk({ apiKey: 'unused', model: DEFAULT_MODEL, encode: async () => '', client: fake({ stop_reason: 'max_tokens', content: [text('{"elements":[')] }).client })
    await expect(cut(question)).rejects.toThrow(/ran out of room/)
  })

  it('explains API failures in words a user can act on', async () => {
    const headers = new Headers()
    expect(explain(new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', headers))).toMatch(/did not accept the API key/)
    expect(explain(new Anthropic.RateLimitError(429, undefined, 'slow down', headers))).toMatch(/limiting requests/)
    expect(explain(new Anthropic.InternalServerError(529, undefined, 'overloaded', headers))).toMatch(/overloaded/)
    expect(explain(new Anthropic.APIConnectionError({ message: 'fetch failed' }))).toMatch(/Could not reach Anthropic/)
    expect(explain(new Error('something else'))).toBe('something else')
    const ask = createClaudeAsk({ apiKey: 'unused', model: DEFAULT_MODEL, encode: async () => '', client: fake(new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', headers)).client })
    await expect(ask(question)).rejects.toThrow(/did not accept the API key/)
  })
})

describe('models and keys', () => {
  it('prices a run at list prices and offers Opus 5.5 by default', () => {
    expect(DEFAULT_MODEL).toBe('claude-opus-5-5')
    expect(MODELS.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5'])
    expect(costOf('claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 100_000 })).toBeCloseTo(4 + 2)
    expect(costOf('claude-fable-5-2', { inputTokens: 500_000, outputTokens: 0 })).toBeCloseTo(4)
    expect(costOf('some-other-model', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(0)
  })

  it('recognises the shape of an Anthropic key', () => {
    expect(looksLikeKey('  sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789  ')).toBe(true)
    expect(looksLikeKey('sk-proj-abcdefghijklmnopqrstuvwxyz')).toBe(false)
    expect(looksLikeKey('')).toBe(false)
  })
})
