import { useState, type ReactNode } from 'react'
import { looksLikeKey } from '../../ai/key'
import { costOf, MODELS } from '../../ai/models'
import type { RebuildStep } from '../../engine'
import { claudeAccess, describeCorrection, REBUILD_STEP_LABELS, showingRebuild, useStudio } from '../store'
import { downloadText } from './ExportDialog'

const STEPS: RebuildStep[] = ['shapes', 'scene', 'lines', 'forms', 'build', 'fit', 'review', 'apply']

/** The left panel in AI rebuild mode: the key, the model, the run and what came of it. */
export function RebuildPanel() {
  const hasTrace = useStudio((s) => s.traceResult !== null)
  const access = useStudio((s) => claudeAccess(s)?.via ?? null)
  const checking = useStudio((s) => s.claudeLocal === null)
  const rebuild = useStudio((s) => s.rebuild)
  const model = useStudio((s) => s.rebuildModel)
  const review = useStudio((s) => s.rebuildReview)
  const attempts = useStudio((s) => s.rebuildAttempts)
  const sourceName = useStudio((s) => s.source?.name ?? 'image')
  const shown = useStudio(showingRebuild)
  const stale = useStudio((s) => s.rebuild.result !== null && s.result !== s.rebuild.result)
  const set = useStudio((s) => s.set)
  const run = useStudio((s) => s.runRebuild)
  const cancel = useStudio((s) => s.cancelRebuild)
  const setTab = useStudio((s) => s.setTab)
  const running = rebuild.status === 'running'
  const choice = MODELS.find((m) => m.id === model) ?? MODELS[0]

  return (
    <aside className="scroll-thin flex w-72 shrink-0 flex-col overflow-y-auto border-r border-line bg-panel max-md:w-full max-md:overflow-visible max-md:border-r-0 max-md:border-t">
      <Section title="AI rebuild">
        <p className="text-muted">
          Redraws the picture the way an illustrator would build it: named parts stacked back to front, each drawn whole, with outlines as strokes.
          Claude says what the parts are; the shapes are worked out here.
        </p>
        <p role="note" className="rounded bg-raised px-2 py-1.5 text-muted">
          A rebuild is a redrawing. It is cleaner to edit than a trace and less exact: compare the two before relying on it.
        </p>
      </Section>

      <AccessSection />

      <Section title="Model">
        <select
          value={model}
          disabled={running}
          onChange={(event) => set({ rebuildModel: event.target.value })}
          aria-label="Claude model"
          className="rounded border border-line bg-surround px-2 py-1"
        >
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <p className="text-muted">
          {choice.note}.{' '}
          {access === 'local'
            ? 'Runs count against the limits of the Claude plan you are signed in to.'
            : `$${choice.inputPrice} per million tokens in, $${choice.outputPrice} out, billed by Anthropic to your key.`}
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={review} disabled={running} onChange={(event) => set({ rebuildReview: event.target.checked })} />
          Have Claude review the result and fix what it finds
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={attempts > 1} disabled={running} onChange={(event) => set({ rebuildAttempts: event.target.checked ? 2 : 1 })} />
          Try twice and keep the closer drawing (about twice as long)
        </label>
        <p className="text-muted">Claude describes the same picture differently each time, and some descriptions build better than others.</p>
      </Section>

      <Section title="Run">
        <p className="text-muted">
          On the drawings tested so far a run with Claude Opus 5.5 took 3 to 7 minutes{access === 'local' ? '' : ' and cost $0.40 to $0.70'}. Larger or
          busier pictures take longer{access === 'local' ? '' : ' and cost more'}.
        </p>
        {running ? (
          <button onClick={cancel} className="rounded border border-line px-3 py-1.5 hover:bg-raised">
            Cancel
          </button>
        ) : (
          <button
            onClick={run}
            disabled={!hasTrace || !access}
            className="rounded bg-accent px-3 py-1.5 font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {rebuild.result ? 'Rebuild again' : 'Rebuild with AI'}
          </button>
        )}
        {!access && !checking && <p className="text-muted">Sign in to Claude Code or enter an API key above to run a rebuild.</p>}
        {access && !hasTrace && <p className="text-muted">Open an image first.</p>}
        {(running || rebuild.status === 'done') && (
          <ol className="flex flex-col gap-1" aria-label="Rebuild steps">
            {STEPS.filter((step) => review || (step !== 'review' && step !== 'apply')).map((step) => {
              const at = rebuild.step ? STEPS.indexOf(rebuild.step) : rebuild.status === 'done' ? STEPS.length : -1
              const index = STEPS.indexOf(step)
              const state = !running ? 'done' : index < at ? 'done' : index === at ? 'now' : 'todo'
              return (
                <li key={step} className={`flex gap-2 ${state === 'todo' ? 'text-muted' : ''}`} aria-current={state === 'now' ? 'step' : undefined}>
                  <span className="w-3 shrink-0 text-center">{state === 'done' ? '✓' : state === 'now' ? '…' : ''}</span>
                  <span>{REBUILD_STEP_LABELS[step]}</span>
                </li>
              )
            })}
          </ol>
        )}
        {(running || rebuild.status === 'done') && rebuild.usage.inputTokens > 0 && (
          <p className="num text-muted">
            {(rebuild.usage.inputTokens + rebuild.usage.outputTokens).toLocaleString()} tokens
            {rebuild.via === 'key' ? `, about $${costOf(rebuild.model, rebuild.usage).toFixed(2)}` : ''}
            {running ? ' so far' : ''}
          </p>
        )}
        {rebuild.status === 'failed' && (
          <p role="alert" className="text-danger">
            The rebuild failed: {rebuild.error}
          </p>
        )}
        {rebuild.status === 'cancelled' && <p className="text-muted">Cancelled. Anything already sent to Claude still counts.</p>}
      </Section>

      {rebuild.outcome && <CorrectionsSection />}

      {rebuild.outcome && (
        <Section title="Result">
          <p>
            {rebuild.outcome.doc.groups.reduce((sum, g) => sum + g.elements.length, 0)} parts in {rebuild.outcome.doc.groups.length}{' '}
            {rebuild.outcome.doc.groups.length === 1 ? 'group' : 'groups'}, {rebuild.outcome.fit.anchorsAfter} anchors. Took{' '}
            {Math.round(rebuild.elapsed / 1000)} s.
          </p>
          {stale && !shown && (
            <button onClick={() => setTab('rebuild')} className="self-start rounded border border-line px-2 py-1 hover:bg-raised">
              Show the rebuilt drawing
            </button>
          )}
          {rebuild.outcome.fixes.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <h3 className="font-medium">Review</h3>
              <ul className="flex flex-col gap-1.5">
                {rebuild.outcome.fixes.map((fix, k) => (
                  <li key={k} className="text-muted">
                    <span className="text-ink">{fix.element.replace(/_/g, ' ')}</span>:{' '}
                    {fix.fix === 'cannot_fix' ? 'not fixed. ' : 'fixed. '}
                    {fix.note}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="num text-muted">Differs from the picture by {rebuild.outcome.difference.toFixed(2)} of 255 on average.</p>
          {rebuild.outcome.notes.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted">What the builder decided ({rebuild.outcome.notes.length})</summary>
              <ul className="mt-1.5 flex flex-col gap-1 text-muted">
                {rebuild.outcome.notes.map((note, k) => (
                  <li key={k}>{note}</li>
                ))}
              </ul>
            </details>
          )}
          <button
            onClick={() => {
              const { doc: _doc, forms, ...rest } = rebuild.outcome!
              downloadText(JSON.stringify({ image: sourceName, model: rebuild.model, via: rebuild.via, ...rest, forms }, null, 1), `${sourceName.replace(/\.[^.]+$/, '')}-rebuild-run.json`)
            }}
            title="Claude's answers and the builder's notes for this run, for working out what went wrong"
            className="self-start rounded border border-line px-2 py-1 hover:bg-raised"
          >
            Save run details
          </button>
        </Section>
      )}
    </aside>
  )
}

/** The user's say on the result: corrections picked on parts, and a note in words for Claude to read. */
function CorrectionsSection() {
  const corrections = useStudio((s) => s.corrections)
  const applied = useStudio((s) => s.correctionsApplied)
  const note = useStudio((s) => s.feedbackNote)
  const running = useStudio((s) => s.rebuild.status === 'running')
  const canAsk = useStudio((s) => claudeAccess(s) !== null)
  const remove = useStudio((s) => s.removeCorrection)
  const apply = useStudio((s) => s.applyCorrections)
  const set = useStudio((s) => s.set)
  const waiting = applied < 0 || corrections.length > applied
  const hasNote = note.trim() !== ''
  return (
    <Section title="Corrections">
      <p className="text-muted">
        Say what is wrong and the drawing is built again with it put right. Pick a part in the list on the right and choose a correction, or
        describe the problem below.
      </p>
      {corrections.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Corrections">
          {corrections.map((fix, k) => (
            <li key={`${fix.element}-${fix.fix}-${fix.other ?? ''}`} className="flex items-start gap-2">
              <span className="min-w-0 flex-1">
                {describeCorrection(fix)}
                {applied >= 0 && k < applied ? '' : <span className="text-muted"> (not applied yet)</span>}
              </span>
              <button disabled={running} onClick={() => remove(k)} aria-label={`Drop: ${describeCorrection(fix)}`} className="shrink-0 rounded px-1 text-muted hover:bg-raised hover:text-ink disabled:opacity-50">
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        value={note}
        disabled={running}
        onChange={(event) => set({ feedbackNote: event.target.value })}
        rows={3}
        placeholder="For example: the collar flaps are missing; the outline of the hand is too heavy."
        aria-label="What is wrong with the result"
        className="rounded border border-line bg-surround px-2 py-1"
      />
      {hasNote && !canAsk && <p className="text-muted">Reading a note needs Claude: sign in to Claude Code or enter an API key above.</p>}
      <button
        onClick={apply}
        disabled={running || (!waiting && !hasNote) || (hasNote && !canAsk)}
        className="self-start rounded border border-line px-3 py-1.5 hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50"
      >
        Apply corrections
      </button>
      <p className="text-muted">
        Picked corrections use the answers Claude already gave, so nothing is asked again. A note is read by Claude once. Either way the drawing
        is built and fitted again, which takes a minute or two.
      </p>
    </Section>
  )
}

/** How Claude is reached: the Claude Code login on this computer when there is one, otherwise an API key. */
function AccessSection() {
  const local = useStudio((s) => s.claudeLocal)
  const preferKey = useStudio((s) => s.preferKey)
  const hasKey = useStudio((s) => s.apiKey !== null)
  const set = useStudio((s) => s.set)
  if (local === null) {
    return (
      <Section title="Claude access">
        <p className="text-muted">Looking for Claude Code on this computer…</p>
      </Section>
    )
  }
  if (!local.available) {
    return (
      <>
        <Section title="Claude access">
          <p className="text-muted">
            Claude Code was not found on the computer serving this page. Install it and sign in to use your Claude login, or use an API key
            below.
          </p>
        </Section>
        <KeySection />
      </>
    )
  }
  return (
    <>
      <Section title="Claude access">
        <p>
          {preferKey && hasKey ? 'Using your API key.' : 'Using the Claude Code login on this computer.'}
          <span className="text-muted"> Claude Code {local.version}.</span>
        </p>
        <p className="text-muted">
          Questions go through this page's local server to the Claude Code tool, under the account it is signed in to. If it is not signed in,
          run <span className="num">claude</span> in a terminal first.
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={preferKey} onChange={(event) => set({ preferKey: event.target.checked })} />
          Use an Anthropic API key instead
        </label>
      </Section>
      {preferKey && <KeySection />}
    </>
  )
}

/** Entering, keeping and forgetting the Anthropic API key. */
function KeySection() {
  const apiKey = useStudio((s) => s.apiKey)
  const remembered = useStudio((s) => s.keyRemembered)
  const setKey = useStudio((s) => s.setKey)
  const forget = useStudio((s) => s.forgetKey)
  const [draft, setDraft] = useState('')
  const [remember, setRemember] = useState(false)
  const odd = draft.trim() !== '' && !looksLikeKey(draft)

  if (apiKey) {
    return (
      <Section title="Anthropic API key">
        <p>
          <span className="num">sk-ant-…{apiKey.slice(-4)}</span>
          <span className="text-muted"> {remembered ? 'kept on this device' : 'kept until this tab is closed'}</span>
        </p>
        <button onClick={forget} className="self-start rounded border border-line px-2 py-1 hover:bg-raised">
          Forget this key
        </button>
      </Section>
    )
  }
  return (
    <Section title="Anthropic API key">
      <p className="text-muted">
        The rebuild uses your own Claude API key, from the Claude Console (console.anthropic.com). A claude.ai subscription does not include one.
        The key is sent only to Anthropic, never to VectorFlow.
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (draft.trim()) setKey(draft, remember)
          setDraft('')
        }}
      >
        <input
          type="password"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="sk-ant-…"
          autoComplete="off"
          spellCheck={false}
          aria-label="Anthropic API key"
          className="rounded border border-line bg-surround px-2 py-1"
        />
        {odd && <p className="text-muted">This does not look like an Anthropic key, which starts with sk-ant-. You can still save it.</p>}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          Keep it on this device
        </label>
        <button type="submit" disabled={!draft.trim()} className="self-start rounded border border-line px-2 py-1 hover:bg-raised disabled:opacity-50">
          Save key
        </button>
      </form>
    </Section>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line px-3 py-3 last:border-b-0">
      <h2 className="text-[12px] font-semibold text-ink">{title}</h2>
      {children}
    </section>
  )
}
