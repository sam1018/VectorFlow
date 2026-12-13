import { useState, type ReactNode } from 'react'
import { looksLikeKey } from '../../ai/key'
import { costOf, MODELS } from '../../ai/models'
import type { RebuildStep } from '../../engine'
import { REBUILD_STEP_LABELS, showingRebuild, useStudio } from '../store'

const STEPS: RebuildStep[] = ['shapes', 'scene', 'lines', 'forms', 'build', 'fit', 'review', 'apply']

/** The left panel in AI rebuild mode: the key, the model, the run and what came of it. */
export function RebuildPanel() {
  const hasTrace = useStudio((s) => s.traceResult !== null)
  const apiKey = useStudio((s) => s.apiKey)
  const rebuild = useStudio((s) => s.rebuild)
  const model = useStudio((s) => s.rebuildModel)
  const review = useStudio((s) => s.rebuildReview)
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

      <KeySection />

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
          {choice.note}. ${choice.inputPrice} per million tokens in, ${choice.outputPrice} out, billed by Anthropic to your key.
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={review} disabled={running} onChange={(event) => set({ rebuildReview: event.target.checked })} />
          Have Claude review the result and fix what it finds
        </label>
      </Section>

      <Section title="Run">
        <p className="text-muted">
          On the drawings tested so far a run with Claude Opus 5.5 took 3 to 7 minutes and cost $0.40 to $0.70. Larger or busier pictures take
          longer and cost more.
        </p>
        {running ? (
          <button onClick={cancel} className="rounded border border-line px-3 py-1.5 hover:bg-raised">
            Cancel
          </button>
        ) : (
          <button
            onClick={run}
            disabled={!hasTrace || !apiKey}
            className="rounded bg-accent px-3 py-1.5 font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {rebuild.result ? 'Rebuild again' : 'Rebuild with AI'}
          </button>
        )}
        {!apiKey && <p className="text-muted">Enter an API key above to run a rebuild.</p>}
        {apiKey && !hasTrace && <p className="text-muted">Open an image first.</p>}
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
            {(rebuild.usage.inputTokens + rebuild.usage.outputTokens).toLocaleString()} tokens, about ${costOf(rebuild.model, rebuild.usage).toFixed(2)}
            {running ? ' so far' : ''}
          </p>
        )}
        {rebuild.status === 'failed' && (
          <p role="alert" className="text-danger">
            The rebuild failed: {rebuild.error}
          </p>
        )}
        {rebuild.status === 'cancelled' && <p className="text-muted">Cancelled. Anything already sent to Claude is still billed.</p>}
      </Section>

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
        </Section>
      )}
    </aside>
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
