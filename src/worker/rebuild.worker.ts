import { createClaudeAsk } from '../ai/claude'
import { encodePng } from '../ai/encodePng'
import { createLocalAsk } from '../ai/local'
import type { Usage } from '../ai/models'
import { fixesFromNote, rebuild, rebuildWithFixes, type Ask, type Fix, type Form, type Question, type RebuildStep } from '../engine'
import type { ClaudeAccess, FromRebuildWorker, ToRebuildWorker } from './rebuildProtocol'

const post = (message: FromRebuildWorker) => self.postMessage(message)

self.onmessage = async (event: MessageEvent<ToRebuildWorker>) => {
  const job = event.data
  const { jobId } = job
  try {
    const total = { inputTokens: 0, outputTokens: 0 }
    const onUsage = (_step: Question['step'], usage: Usage) => {
      total.inputTokens += usage.inputTokens
      total.outputTokens += usage.outputTokens
      post({ type: 'usage', jobId, usage: { ...total } })
    }
    const askVia = (access: ClaudeAccess): Ask =>
      access.via === 'local' ? createLocalAsk({ model: job.model, encode: encodePng, onUsage }) : createClaudeAsk({ apiKey: access.apiKey, model: job.model, encode: encodePng, onUsage })
    const image = { width: job.width, height: job.height, data: job.data }
    const onStep = (step: RebuildStep) => post({ type: 'step', jobId, step })

    if (job.type === 'run') {
      const result = await rebuild(image, job.traced, askVia(job.access), { review: job.review, attempts: job.attempts, onStep })
      post({ type: 'result', jobId, result: { ...result, forms: [...result.forms] } })
      return
    }
    // Corrections: read the note, if there is one, then build again from the answers already given.
    let fromNote: Fix[] = []
    const notes: string[] = []
    if (job.note.trim()) {
      if (!job.access) throw new Error('Reading a note needs Claude: sign in to Claude Code or enter an API key.')
      onStep('review')
      const parsed = await fixesFromNote(image, job.current, job.note.trim(), askVia(job.access))
      fromNote = parsed.value
      notes.push(...parsed.problems)
      if (fromNote.length === 0) notes.push('Claude found nothing in the note that it could turn into a correction.')
    }
    const fixes = [...job.fixes, ...fromNote.filter((f) => f.fix !== 'cannot_fix')]
    const rebuilt = rebuildWithFixes(image, job.traced, { scene: job.scene, lines: job.lines, forms: new Map(job.forms as [string, Form][]) }, fixes, onStep)
    post({ type: 'refined', jobId, result: { ...rebuilt, notes: [...notes, ...rebuilt.notes], fromNote } })
  } catch (error) {
    post({ type: 'error', jobId, message: error instanceof Error ? error.message : String(error) })
  }
}
