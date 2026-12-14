import { create } from 'zustand'
import { documentStats, PRESETS, toVectorDocument, type Fix, type Params, type Recommendation, type RebuildStep, type RGBA, type Similarity, type StageId, type VectorDocument, type VectorResult } from '../engine'
import { forgetKey, loadKey, saveKey } from '../ai/key'
import { localStatus, type LocalStatus } from '../ai/local'
import { DEFAULT_MODEL, type Usage } from '../ai/models'
import { Rebuilder, type ClaudeAccess } from '../worker/rebuildClient'
import type { RebuildOutcome } from '../worker/rebuildProtocol'
import { DEFAULT_EXPORT, type ExportOptions } from '../export/exportSvg'
import { Cancelled, Vectorizer } from '../worker/client'
import { loadImageFile, type Source } from './importImage'

export type CompareMode = 'side' | 'slider' | 'onion'

export interface ShapeEdit {
  visible?: boolean
  color?: RGBA
}

/** A result kept for comparison, with everything needed to show it again. */
export interface Snapshot {
  id: number
  name: string
  params: Params
  presetId: string
  result: VectorResult
  edits: Record<string, ShapeEdit>
  hideBackground: boolean
  anchors: number
  shapes: number
  bytes: number
  /** Null when it had not been measured yet at the time it was kept. */
  similarity: Similarity | null
}

const MAX_SNAPSHOTS = 8

/** One step of history: everything needed to show a past state again without tracing. */
export interface HistoryEntry {
  params: Params
  presetId: string
  autoChoice: Recommendation | null
  result: VectorResult
  edits: Record<string, ShapeEdit>
  hideBackground: boolean
}

const MAX_HISTORY = 50
/** Changes of the same kind made within this many milliseconds are one step, such as dragging in a colour picker. */
const COALESCE_WINDOW = 800

/** The AI rebuild of the current image: how the last run went and what it produced. */
export interface RebuildState {
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled'
  step: RebuildStep | null
  error: string | null
  /** Tokens used so far in the current or last run. */
  usage: Usage
  /** The model the current or last run used. */
  model: string
  /** How the current or last run reached Claude. */
  via: 'local' | 'key'
  /** Milliseconds the last finished run took. */
  elapsed: number
  outcome: RebuildOutcome | null
  /** The rebuilt drawing in the form the canvas and inspector show. */
  result: VectorResult | null
}

const NO_REBUILD: RebuildState = { status: 'idle', step: null, error: null, usage: { inputTokens: 0, outputTokens: 0 }, model: DEFAULT_MODEL, via: 'local', elapsed: 0, outcome: null, result: null }

/** The preset entry that lets the engine choose settings from the image. */
export const AUTO = 'auto'

interface State {
  source: Source | null
  /** Why opening the last file failed, if it did. */
  openError: string | null
  params: Params
  /** A preset id, or AUTO. */
  presetId: string
  /** With AUTO: what was chosen for this image and why. Null until the first trace. */
  autoChoice: Recommendation | null
  /** With AUTO: true while the next trace should choose the settings afresh. */
  autoPending: boolean
  status: 'empty' | 'running' | 'done' | 'failed' | 'cancelled'
  stage: StageId | null
  runError: string | null
  result: VectorResult | null
  /** How long the last finished run took, in milliseconds, as seen from here. */
  elapsed: number
  /** Changes made in the inspector, by shape id. Cleared whenever the engine runs again. */
  edits: Record<string, ShapeEdit>
  hideBackground: boolean
  selected: string | null
  mode: CompareMode
  /** Slider position, 0 to 1 from the left. */
  split: number
  onionOpacity: number
  xray: boolean
  xrayOutlines: boolean
  xrayAnchors: boolean
  xrayHandles: boolean
  zoom: number
  panX: number
  panY: number
  /** Incremented to ask the canvas to fit the image in view. */
  fitRequest: number
  /** How closely the shown vector matches the source. Null until measured. */
  similarity: Similarity | null
  measuring: boolean
  exportOptions: ExportOptions
  snapshots: Snapshot[]
  /** States that undo steps back through, oldest first, and those redo steps forward through. */
  past: HistoryEntry[]
  future: HistoryEntry[]
  /** The state the picture on screen corresponds to. Null until the first trace. */
  committed: HistoryEntry | null
  /** How many shape changes the last trace removed. Shown once, with an offer to undo. */
  lostEdits: number
  /** Which left panel is open. The picture shown follows it when a rebuild exists. */
  tab: 'trace' | 'rebuild'
  /** The latest plain trace, to return to from the rebuilt drawing. */
  traceResult: VectorResult | null
  rebuild: RebuildState
  /** The user's Anthropic API key, or null when none has been entered. */
  apiKey: string | null
  keyRemembered: boolean
  /** Whether this page's server can reach Claude Code on this computer. Null while finding out. */
  claudeLocal: LocalStatus | null
  /** Use the API key even though Claude Code is available. */
  preferKey: boolean
  rebuildModel: string
  rebuildReview: boolean
  /** Describe and build this many times and keep the closest; Claude's answers vary from run to run. */
  rebuildAttempts: number
  /** The user's corrections to the current rebuild: every one wanted, applied or not yet. */
  corrections: Fix[]
  /** How many of `corrections`, from the start of the list, the drawing on screen already has. */
  correctionsApplied: number
  /** What the user has written about the result, for Claude to turn into corrections. */
  feedbackNote: string

  addCorrection(fix: Fix): void
  removeCorrection(index: number): void
  applyCorrections(): void
  setTab(tab: 'trace' | 'rebuild'): void
  setKey(key: string, remember: boolean): void
  forgetKey(): void
  runRebuild(): void
  cancelRebuild(): void
  openFile(file: File): Promise<void>
  setParam<K extends keyof Params>(key: K, value: Params[K]): void
  applyPreset(id: string): void
  run(): void
  cancel(): void
  set(partial: Partial<State>): void
  editShape(id: string, edit: ShapeEdit): void
  /** Keeps the current result for comparison. `anchors`, `shapes` and `bytes` describe it as shown. */
  keepSnapshot(numbers: { anchors: number; shapes: number; bytes: number }): void
  restoreSnapshot(id: number): void
  removeSnapshot(id: number): void
  setHideBackground(hide: boolean): void
  undo(): void
  redo(): void
}

const vectorizer = new Vectorizer()
const rebuilder = new Rebuilder()
const storedKey = loadKey()
let timer: ReturnType<typeof setTimeout> | undefined
let nextSnapshot = 1

let lastKey: string | undefined
let lastCommit = 0

/** True when a setting has been moved but the picture has not caught up: a trace is pending, running, cancelled or failed. */
export function hasUncommittedChange(state: Pick<State, 'params' | 'committed'>): boolean {
  return state.committed !== null && state.params !== state.committed.params
}

export const useStudio = create<State>((set, get) => {
  const entryOf = (s: State): HistoryEntry => ({
    params: s.params,
    presetId: s.presetId,
    autoChoice: s.autoChoice,
    result: s.result!,
    edits: s.edits,
    hideBackground: s.hideBackground,
  })
  /**
   * Applies a change that produces a new picture, and records the previous picture
   * as an undo step. `key` names the kind of change so that a quick run of the same
   * kind counts as one step.
   */
  const commit = (changes: Partial<State>, key?: string) => {
    const previous = get().committed
    const now = performance.now()
    const merge = key !== undefined && key === lastKey && now - lastCommit < COALESCE_WINDOW
    lastKey = key
    lastCommit = now
    set({
      ...changes,
      past: previous && !merge ? [...get().past, previous].slice(-MAX_HISTORY) : get().past,
      future: [],
    })
    set({ committed: entryOf(get()) })
  }
  const show = (entry: HistoryEntry) => {
    clearTimeout(timer)
    vectorizer.cancel()
    lastKey = undefined
    set({
      params: entry.params,
      presetId: entry.presetId,
      autoChoice: entry.autoChoice,
      autoPending: false,
      result: entry.result,
      edits: entry.edits,
      hideBackground: entry.hideBackground,
      committed: entry,
      status: 'done',
      stage: null,
      runError: null,
      selected: null,
      lostEdits: 0,
    })
  }

  return {
  source: null,
  openError: null,
  params: PRESETS[0].params,
  presetId: AUTO,
  autoChoice: null,
  autoPending: true,
  status: 'empty',
  stage: null,
  runError: null,
  result: null,
  elapsed: 0,
  edits: {},
  hideBackground: false,
  selected: null,
  mode: 'slider',
  split: 0.5,
  onionOpacity: 0.5,
  xray: false,
  xrayOutlines: true,
  xrayAnchors: true,
  xrayHandles: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  fitRequest: 0,
  similarity: null,
  measuring: false,
  exportOptions: DEFAULT_EXPORT,
  snapshots: [],
  past: [],
  future: [],
  committed: null,
  lostEdits: 0,
  tab: 'trace',
  traceResult: null,
  rebuild: NO_REBUILD,
  apiKey: storedKey?.key ?? null,
  keyRemembered: storedKey?.remembered ?? false,
  claudeLocal: null,
  preferKey: false,
  rebuildModel: DEFAULT_MODEL,
  rebuildReview: true,
  rebuildAttempts: 1,
  corrections: [],
  correctionsApplied: 0,
  feedbackNote: '',

  setTab(tab) {
    const { rebuild, result, traceResult } = get()
    set({ tab })
    // The picture follows the tab: the rebuilt drawing if there is one, otherwise the trace.
    if (tab === 'rebuild' && rebuild.result && result !== rebuild.result) commit({ result: rebuild.result, edits: {}, selected: null, lostEdits: 0 })
    else if (tab === 'trace' && rebuild.result && result === rebuild.result && traceResult) commit({ result: traceResult, edits: {}, selected: null, lostEdits: 0 })
  },

  setKey(key, remember) {
    const trimmed = key.trim()
    saveKey(trimmed, remember)
    set({ apiKey: trimmed, keyRemembered: remember })
  },

  forgetKey() {
    forgetKey()
    set({ apiKey: null, keyRemembered: false })
  },

  runRebuild() {
    const { source, traceResult, rebuildModel, rebuildReview, rebuildAttempts } = get()
    const access = claudeAccess(get())
    if (!source || !traceResult || !access) return
    const started = performance.now()
    const previous = get().rebuild
    set({ rebuild: { ...previous, status: 'running', step: null, error: null, usage: { inputTokens: 0, outputTokens: 0 }, model: rebuildModel, via: access.via } })
    rebuilder
      .run({
        image: source.image,
        traced: traceResult.doc,
        access,
        model: rebuildModel,
        review: rebuildReview,
        attempts: rebuildAttempts,
        onStep: (step) => set({ rebuild: { ...get().rebuild, step } }),
        onUsage: (usage) => set({ rebuild: { ...get().rebuild, usage } }),
      })
      .then((outcome) => {
        const doc = toVectorDocument(outcome.doc)
        const result: VectorResult = { doc, stats: documentStats(doc), maxFitError: 0, timings: { denoise: 0, segment: 0, fills: 0, planarMap: 0, fit: 0, assemble: 0 } }
        set({ rebuild: { ...get().rebuild, status: 'done', step: null, outcome, result, elapsed: performance.now() - started }, corrections: [], correctionsApplied: 0, feedbackNote: '' })
        if (get().tab === 'rebuild') commit({ result, edits: {}, selected: null, lostEdits: 0 })
      })
      .catch((error: unknown) => {
        if (error instanceof Cancelled) return
        set({ rebuild: { ...get().rebuild, status: 'failed', step: null, error: error instanceof Error ? error.message : String(error) } })
      })
  },

  addCorrection(fix) {
    const same = (a: Fix) => a.element === fix.element && a.fix === fix.fix && a.other === fix.other
    if (!get().corrections.some(same)) set({ corrections: [...get().corrections, fix] })
  },

  removeCorrection(index) {
    const { corrections, correctionsApplied } = get()
    // Taking out one the drawing already has means everything must be applied afresh.
    set({ corrections: corrections.filter((_, k) => k !== index), correctionsApplied: index < correctionsApplied ? -1 : correctionsApplied })
  },

  applyCorrections() {
    const { source, traceResult, rebuild, corrections, feedbackNote, rebuildModel } = get()
    const outcome = rebuild.outcome
    if (!source || !traceResult || !outcome) return
    const access = claudeAccess(get())
    const started = performance.now()
    set({ rebuild: { ...rebuild, status: 'running', step: null, error: null, usage: { inputTokens: 0, outputTokens: 0 } } })
    // What the review changed stays; the user's corrections come after it.
    const reviewed = outcome.fixes.filter((f) => f.fix !== 'cannot_fix')
    rebuilder
      .refine({
        image: source.image,
        traced: traceResult.doc,
        outcome,
        fixes: [...reviewed, ...corrections],
        note: feedbackNote,
        current: outcome.doc,
        access,
        model: rebuildModel,
        onStep: (step) => set({ rebuild: { ...get().rebuild, step } }),
        onUsage: (usage) => set({ rebuild: { ...get().rebuild, usage } }),
      })
      .then((refined) => {
        const doc = toVectorDocument(refined.doc)
        const result: VectorResult = { doc, stats: documentStats(doc), maxFitError: 0, timings: { denoise: 0, segment: 0, fills: 0, planarMap: 0, fit: 0, assemble: 0 } }
        const wasShown = showingRebuild(get())
        const all = [...corrections, ...refined.fromNote]
        set({
          rebuild: { ...get().rebuild, status: 'done', step: null, result, elapsed: performance.now() - started, outcome: { ...outcome, doc: refined.doc, fit: refined.fit, difference: refined.difference, notes: refined.notes } },
          corrections: all,
          correctionsApplied: all.length,
          feedbackNote: '',
        })
        if (wasShown || get().tab === 'rebuild') commit({ result, edits: {}, selected: null, lostEdits: 0 })
      })
      .catch((error: unknown) => {
        if (error instanceof Cancelled) return
        set({ rebuild: { ...get().rebuild, status: 'failed', step: null, error: error instanceof Error ? error.message : String(error) } })
      })
  },

  cancelRebuild() {
    if (!rebuilder.busy) return
    rebuilder.cancel()
    set({ rebuild: { ...get().rebuild, status: 'cancelled', step: null } })
  },

  async openFile(file) {
    try {
      const source = await loadImageFile(file)
      vectorizer.cancel()
      rebuilder.cancel()
      // Snapshots belong to the image they were made from, and so does a rebuild.
      set({
        rebuild: NO_REBUILD,
        corrections: [],
        correctionsApplied: 0,
        feedbackNote: '',
        traceResult: null,
        source,
        openError: null,
        result: null,
        edits: {},
        selected: null,
        similarity: null,
        snapshots: [],
        // History belongs to the image too.
        past: [],
        future: [],
        committed: null,
        lostEdits: 0,
        fitRequest: get().fitRequest + 1,
        // With Auto, a new image gets its own choice, even if the sliders were moved for the last one.
        ...(get().presetId === AUTO ? { autoPending: true, autoChoice: null } : {}),
      })
      get().run()
    } catch (error) {
      set({ openError: error instanceof Error ? error.message : String(error) })
    }
  },

  setParam(key, value) {
    // Moving a control takes over from Auto for this image.
    set({ params: { ...get().params, [key]: value }, autoPending: false })
    // Wait for the slider to settle before starting a run.
    clearTimeout(timer)
    timer = setTimeout(() => get().run(), 150)
  },

  applyPreset(id) {
    if (id === AUTO) {
      set({ presetId: AUTO, autoPending: true })
      get().run()
      return
    }
    const preset = PRESETS.find((p) => p.id === id)
    if (!preset) return
    set({ presetId: id, params: preset.params, autoPending: false })
    get().run()
  },

  run() {
    clearTimeout(timer)
    const { source, params, presetId, autoPending } = get()
    if (!source) return
    const started = performance.now()
    set({ status: 'running', stage: null, runError: null })
    vectorizer
      .run(source.image, params, presetId === AUTO && autoPending, (stage) => set({ stage }))
      .then(({ result, choice }) => {
        set({ traceResult: result })
        commit({
          status: 'done',
          stage: null,
          result,
          elapsed: performance.now() - started,
          // Shape changes cannot be carried over: the new trace has new shapes.
          lostEdits: Object.keys(get().edits).length,
          edits: {},
          selected: null,
          // The sliders show what Auto chose, and can be moved from there.
          ...(choice ? { params: choice.params, autoChoice: choice, autoPending: false } : {}),
        })
      })
      .catch((error: unknown) => {
        // A run replaced by a newer one is not a failure; the newer run owns the status.
        if (error instanceof Cancelled) return
        set({ status: 'failed', stage: null, runError: error instanceof Error ? error.message : String(error) })
      })
  },

  cancel() {
    clearTimeout(timer)
    if (!vectorizer.busy) return
    vectorizer.cancel()
    set({ status: 'cancelled', stage: null })
  },

  set,

  editShape(id, edit) {
    const edits = get().edits
    commit({ edits: { ...edits, [id]: { ...edits[id], ...edit } }, lostEdits: 0 }, `shape:${id}:${Object.keys(edit).join()}`)
  },

  setHideBackground(hide) {
    if (!get().result) set({ hideBackground: hide })
    else commit({ hideBackground: hide, lostEdits: 0 })
  },

  undo() {
    const state = get()
    if (!state.committed) return
    // A setting moved without a finished trace is the most recent thing to undo:
    // put the settings back to match the picture that is showing.
    if (hasUncommittedChange(state) || state.status === 'running') {
      show(state.committed)
      return
    }
    const previous = state.past[state.past.length - 1]
    if (!previous) return
    set({ past: state.past.slice(0, -1), future: [...state.future, state.committed] })
    show(previous)
  },

  redo() {
    const state = get()
    const next = state.future[state.future.length - 1]
    if (!next || !state.committed || hasUncommittedChange(state)) return
    set({ future: state.future.slice(0, -1), past: [...state.past, state.committed] })
    show(next)
  },

  keepSnapshot(numbers) {
    const { result, params, presetId, autoChoice, edits, hideBackground, similarity, snapshots } = get()
    if (!result) return
    const base = baseline(presetId, autoChoice)
    const changed = (Object.keys(params) as (keyof Params)[]).some((key) => params[key] !== base.params[key])
    const id = nextSnapshot++
    const snapshot: Snapshot = {
      id,
      name: `${id}. ${base.name}${changed ? ', adjusted' : ''}`,
      params,
      presetId,
      result,
      edits,
      hideBackground,
      similarity,
      ...numbers,
    }
    set({ snapshots: [...snapshots, snapshot].slice(-MAX_SNAPSHOTS) })
  },

  restoreSnapshot(id) {
    const snapshot = get().snapshots.find((s) => s.id === id)
    if (!snapshot) return
    clearTimeout(timer)
    vectorizer.cancel()
    commit({
      autoPending: false,
      params: snapshot.params,
      presetId: snapshot.presetId,
      result: snapshot.result,
      edits: snapshot.edits,
      hideBackground: snapshot.hideBackground,
      similarity: snapshot.similarity,
      status: 'done',
      stage: null,
      runError: null,
      selected: null,
      lostEdits: 0,
    })
  },

  removeSnapshot(id) {
    set({ snapshots: get().snapshots.filter((s) => s.id !== id) })
  },
  }
})

/** The settings a preset choice stands for, to tell whether the controls have been moved since. */
export function baseline(presetId: string, autoChoice: Recommendation | null): { name: string; params: Params } {
  if (presetId === AUTO) {
    const chosen = PRESETS.find((p) => p.id === autoChoice?.presetId)
    return { name: chosen ? `Auto (${chosen.name})` : 'Auto', params: autoChoice?.params ?? PRESETS[0].params }
  }
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]
  return { name: preset.name, params: preset.params }
}

/** The document as it should be shown and exported: the engine's result with the inspector's changes applied. */
export function applyEdits(doc: VectorDocument, edits: Record<string, ShapeEdit>, hideBackground: boolean): VectorDocument {
  return {
    ...doc,
    shapes: doc.shapes.map((shape) => {
      const edit = edits[shape.id]
      const visible = edit?.visible ?? !(hideBackground && shape.role === 'background')
      const fill = edit?.color && shape.fill.kind === 'flat' ? { kind: 'flat' as const, color: edit.color } : shape.fill
      return visible === shape.visible && fill === shape.fill ? shape : { ...shape, visible, fill }
    }),
  }
}

export const STAGE_LABELS: Record<StageId, string> = {
  denoise: 'Smoothing noise',
  segment: 'Finding regions',
  fills: 'Fitting colours and gradients',
  planarMap: 'Tracing boundaries',
  fit: 'Fitting curves',
  assemble: 'Building shapes',
}

/**
 * How a rebuild would reach Claude right now: the Claude Code login on this computer
 * when the local server offers it, otherwise the user's API key. Null when neither
 * is ready.
 */
export function claudeAccess(state: Pick<State, 'claudeLocal' | 'preferKey' | 'apiKey'>): ClaudeAccess | null {
  if (state.claudeLocal?.available && !(state.preferKey && state.apiKey)) return { via: 'local' }
  return state.apiKey ? { via: 'key', apiKey: state.apiKey } : null
}

// Find out once whether the page's own server can reach Claude Code.
if (typeof window !== 'undefined') void localStatus().then((claudeLocal) => useStudio.setState({ claudeLocal }))

/** True when the picture on screen is the AI rebuild rather than a plain trace. */
export function showingRebuild(state: Pick<State, 'result' | 'rebuild'>): boolean {
  return state.result !== null && state.result === state.rebuild.result
}

export const REBUILD_STEP_LABELS: Record<RebuildStep, string> = {
  shapes: 'Preparing the traced shapes',
  scene: 'Asking what the objects are and which hides which',
  lines: 'Asking what the lines are',
  forms: 'Asking what basic form each part has',
  build: 'Building the drawing',
  fit: 'Fitting it to the picture',
  review: 'Asking for a review of the result',
  apply: 'Applying the review',
}

/** A correction in words, for lists and buttons. */
export function describeCorrection(fix: Fix): string {
  const part = fix.element.replace(/_/g, ' ')
  const other = fix.other?.replace(/_/g, ' ')
  switch (fix.fix) {
    case 'delete':
      return `Remove ${part}`
    case 'ellipse':
      return `Draw ${part} as an ellipse`
    case 'free_form':
      return `Let ${part} follow its real outline`
    case 'thinner':
      return `Make ${part} a finer line`
    case 'in_front_of':
      return `Put ${part} in front of ${other}`
    case 'behind':
      return `Put ${part} behind ${other}`
    case 'part_of':
      return `Draw ${part} as part of ${other}`
    default:
      return `${part}: ${fix.note}`
  }
}
