/**
 * Asking Claude through the Claude Code command-line tool, on the machine the app is
 * served from. It uses whatever account Claude Code is signed in to, so no API key
 * is needed. This only makes sense when the app runs locally.
 */
import { spawn } from 'node:child_process'

export interface CliQuestion {
  model: string
  system: string
  text: string
  /** PNG pictures, base64-encoded, shown before the text. */
  pictures: string[]
}

export interface CliAnswer {
  text: string
  inputTokens: number
  outputTokens: number
}

export interface CliOptions {
  /** The program to run. Default "claude". */
  command?: string
  signal?: AbortSignal
}

/** Runs a program to the end and returns what it wrote. */
function run(command: string, args: string[], input: string | null, signal?: AbortSignal): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], signal })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    // The tool may exit before reading everything; that is reported through its exit code.
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}

/** The installed version of the tool, or null when it cannot be run. */
export async function cliVersion(options: CliOptions = {}): Promise<string | null> {
  try {
    const { code, stdout } = await run(options.command ?? 'claude', ['--version'], null, options.signal)
    return code === 0 ? stdout.trim().split('\n')[0] || 'unknown version' : null
  } catch {
    return null
  }
}

/**
 * Sends one question and returns the reply. The tool is run with no tools of its own
 * and none of the user's settings or connectors, so it can only answer in text.
 */
export async function askClaudeCli(question: CliQuestion, options: CliOptions = {}): Promise<CliAnswer> {
  const content: unknown[] = question.pictures.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }))
  content.push({ type: 'text', text: question.text })
  const args = ['-p', '--model', question.model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--system-prompt', question.system, '--tools', '', '--strict-mcp-config', '--setting-sources', '']
  let result: { code: number | null; stdout: string; stderr: string }
  try {
    result = await run(options.command ?? 'claude', args, JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n', options.signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Claude Code is not installed on this computer, or is not on the PATH.')
    if ((error as Error).name === 'AbortError') throw new Error('Cancelled')
    throw error
  }
  // The last line of output describes how the run ended.
  let last: { result?: unknown; is_error?: boolean; usage?: Record<string, number> } = {}
  try {
    last = JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}')
  } catch {
    // Handled below as a failed run.
  }
  if (result.code !== 0 || last.is_error || typeof last.result !== 'string') {
    const detail = (typeof last.result === 'string' && last.result) || result.stderr.trim().split('\n').pop() || `exit code ${result.code}`
    if (/log ?in|authenticat|credential|not signed in/i.test(detail)) throw new Error(`Claude Code is not signed in. Run "claude" in a terminal and sign in, then try again. (${detail.slice(0, 200)})`)
    throw new Error(`Claude Code could not answer: ${detail.slice(0, 300)}`)
  }
  const usage = last.usage ?? {}
  return {
    text: last.result,
    inputTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
  }
}
