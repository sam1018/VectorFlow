/**
 * Adds two local endpoints to the dev and preview servers, so the page can use the
 * Claude Code login on this computer:
 *
 *   GET  /api/claude/status  -> { available, version }
 *   POST /api/claude/ask     -> { text, inputTokens, outputTokens } or { error }
 *
 * These run a program on the user's machine on request, so they refuse anything that
 * does not come from the app's own page: the request must carry the app's marker
 * header, which a page from another site cannot send without a permission step this
 * server never grants, and its Origin, when present, must be this server.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Connect, Plugin } from 'vite'
import { askClaudeCli, cliVersion, type CliOptions, type CliQuestion } from './claudeCli'

/** Pictures are a megabyte or two each; this allows a large picture cut into many crops. */
const MAX_BODY = 64 * 1024 * 1024

export function fromOwnPage(request: IncomingMessage): boolean {
  if (request.headers['x-vectorflow'] !== '1') return false
  const origin = request.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status
  response.setHeader('content-type', 'application/json')
  response.setHeader('cache-control', 'no-store')
  response.end(JSON.stringify(body))
}

function readJson(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('The request is too large.'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('The request is not valid JSON.'))
      }
    })
    request.on('error', reject)
  })
}

function isQuestion(v: unknown): v is CliQuestion {
  if (typeof v !== 'object' || v === null) return false
  const q = v as Record<string, unknown>
  return typeof q.model === 'string' && /^[a-z0-9.-]+$/i.test(q.model) && typeof q.system === 'string' && typeof q.text === 'string' && Array.isArray(q.pictures) && q.pictures.every((p) => typeof p === 'string')
}

/** The request handler, separate from Vite so it can be tested on its own. */
export function claudeMiddleware(options: CliOptions = {}): Connect.NextHandleFunction {
  let version: Promise<string | null> | null = null
  return (request, response, next) => {
    const path = (request.url ?? '').split('?')[0]
    if (path !== '/api/claude/status' && path !== '/api/claude/ask') return next()
    if (!fromOwnPage(request)) return send(response, 403, { error: 'This endpoint only answers the VectorFlow page it serves.' })
    if (path === '/api/claude/status' && request.method === 'GET') {
      version ??= cliVersion(options)
      void version.then((v) => send(response, 200, { available: v !== null, version: v }))
      return
    }
    if (path === '/api/claude/ask' && request.method === 'POST') {
      // If the page goes away or cancels, stop the tool too.
      const abort = new AbortController()
      response.on('close', () => {
        if (!response.writableEnded) abort.abort()
      })
      readJson(request)
        .then((body) => {
          if (!isQuestion(body)) throw new Error('The request is missing its model, system prompt, text or pictures.')
          return askClaudeCli(body, { ...options, signal: abort.signal })
        })
        .then((answer) => send(response, 200, answer))
        .catch((error: unknown) => {
          if (!response.writableEnded && !abort.signal.aborted) send(response, 502, { error: error instanceof Error ? error.message : String(error) })
        })
      return
    }
    send(response, 405, { error: 'Method not allowed.' })
  }
}

export function claudeLocal(options: CliOptions = {}): Plugin {
  return {
    name: 'vectorflow-claude-local',
    configureServer(server) {
      server.middlewares.use(claudeMiddleware(options))
    },
    configurePreviewServer(server) {
      server.middlewares.use(claudeMiddleware(options))
    },
  }
}
