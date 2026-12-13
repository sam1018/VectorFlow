import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { askClaudeCli, cliVersion } from '../../server/claudeCli'
import { claudeMiddleware } from '../../server/claudePlugin'
import { createLocalAsk, localStatus } from '../../src/ai/local'
import type { Picture, Question } from '../../src/engine'

/**
 * A stand-in for the `claude` program: reports a version, and answers a question by
 * echoing what it was asked, in the same output format as the real tool.
 */
const dir = mkdtempSync(join(tmpdir(), 'vectorflow-cli-'))
const fake = (name: string, body: string) => {
  const path = join(dir, name)
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}
const working = fake(
  'claude-ok',
  `const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0) }
let input = ''
process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const content = JSON.parse(input).message.content
  const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('')
  const images = content.filter((b) => b.type === 'image').length
  console.log(JSON.stringify({ type: 'system', subtype: 'init' }))
  console.log(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ model: args[args.indexOf('--model') + 1], system: args[args.indexOf('--system-prompt') + 1], tools: args[args.indexOf('--tools') + 1], text, images }), usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 7 } }))
})`,
)
const signedOut = fake('claude-signed-out', `if (process.argv[2] === '--version') { console.log('9.9.9'); process.exit(0) }\nconsole.error('Invalid API key · Please run /login'); process.exit(1)`)

const question = { model: 'claude-opus-5-5', system: 'Be exact.', text: 'Describe it.', pictures: ['AAAA', 'BBBB'] }

describe('asking through the Claude Code tool', () => {
  it('reports the version, or nothing when the tool is absent', async () => {
    expect(await cliVersion({ command: working })).toBe('9.9.9 (Claude Code)')
    expect(await cliVersion({ command: join(dir, 'no-such-program') })).toBeNull()
  })

  it('sends pictures and text, with no tools, and returns the reply and what it used', async () => {
    const answer = await askClaudeCli(question, { command: working })
    expect(JSON.parse(answer.text)).toEqual({ model: 'claude-opus-5-5', system: 'Be exact.', tools: '', text: 'Describe it.', images: 2 })
    expect(answer.inputTokens).toBe(100)
    expect(answer.outputTokens).toBe(7)
  })

  it('says what to do when the tool is missing or signed out', async () => {
    await expect(askClaudeCli(question, { command: join(dir, 'no-such-program') })).rejects.toThrow(/not installed/)
    await expect(askClaudeCli(question, { command: signedOut })).rejects.toThrow(/not signed in.*Run "claude"/)
  })
})

describe('the local endpoints', () => {
  let server: Server
  let base: string
  const marker = { 'x-vectorflow': '1' }

  beforeAll(async () => {
    const handle = claudeMiddleware({ command: working })
    server = createServer((request, response) => handle(request as never, response, () => response.writeHead(404).end()))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    base = `http://127.0.0.1:${address.port}`
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))

  it('answer only the page they serve', async () => {
    // No marker header: what a plain link, form or image from another site could send.
    expect((await fetch(`${base}/api/claude/status`)).status).toBe(403)
    expect((await fetch(`${base}/api/claude/ask`, { method: 'POST', body: JSON.stringify(question) })).status).toBe(403)
    // The marker, but from another site's page.
    expect((await fetch(`${base}/api/claude/status`, { headers: { ...marker, origin: 'https://example.com' } })).status).toBe(403)
    // The page itself.
    expect((await fetch(`${base}/api/claude/status`, { headers: { ...marker, origin: base } })).status).toBe(200)
    // Everything else passes through to the app.
    expect((await fetch(`${base}/index.html`)).status).toBe(404)
  })

  it('report the tool and pass a question to it', async () => {
    const through = ((path: string, init?: RequestInit) => fetch(base + path, init)) as typeof fetch
    expect(await localStatus(through)).toEqual({ available: true, version: '9.9.9 (Claude Code)' })

    const picture: Picture = { kind: 'source', width: 1, height: 1, data: new Uint8ClampedArray(4) }
    const used: unknown[] = []
    const ask = createLocalAsk({ model: 'claude-opus-5-5', encode: async () => 'AAAA', fetcher: through, onUsage: (step, usage) => used.push([step, usage]) })
    const q: Question = { step: 'forms', key: 'forms', system: 'Be exact.', pictures: [picture], text: 'Describe it.' }
    expect(JSON.parse(await ask(q))).toEqual({ model: 'claude-opus-5-5', system: 'Be exact.', tools: '', text: 'Describe it.', images: 1 })
    expect(used).toEqual([['forms', { inputTokens: 100, outputTokens: 7 }]])
  })

  it('refuse a malformed question and pass on the tool\'s failure in words', async () => {
    const bad = await fetch(`${base}/api/claude/ask`, { method: 'POST', headers: marker, body: JSON.stringify({ model: 'x; rm -rf /', system: '', text: '', pictures: [] }) })
    expect(bad.status).toBe(502)
    expect(((await bad.json()) as { error: string }).error).toMatch(/missing its model/)

    const handle = claudeMiddleware({ command: signedOut })
    const other = createServer((request, response) => handle(request as never, response, () => response.writeHead(404).end()))
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    const port = (other.address() as { port: number }).port
    const ask = createLocalAsk({ model: 'claude-opus-5-5', encode: async () => '', fetcher: ((path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init)) as typeof fetch })
    await expect(ask({ step: 'scene', key: 'scene', system: '', pictures: [], text: '' })).rejects.toThrow(/not signed in/)
    await new Promise((resolve) => other.close(resolve))
  })

  it('treats a page with no local server as having no Claude Code', async () => {
    const html = (async () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch
    expect(await localStatus(html)).toEqual({ available: false, version: null })
    const down = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    expect(await localStatus(down)).toEqual({ available: false, version: null })
  })
})
