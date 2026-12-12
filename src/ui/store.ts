import { create } from 'zustand'
import { PRESETS, type Params, type Recommendation, type RGBA, type Similarity, type StageId, type VectorDocument, type VectorResult } from '../engine'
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
}

const vectorizer = new Vectorizer()
let timer: ReturnType<typeof setTimeout> | undefined
let nextSnapshot = 1

export const useStudio = create<State>((set, get) => ({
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

  async openFile(file) {
    try {
      const source = await loadImageFile(file)
      vectorizer.cancel()
      // Snapshots belong to the image they were made from.
      set({
        source,
        openError: null,
        result: null,
        edits: {},
        selected: null,
        similarity: null,
        snapshots: [],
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
        set({
          status: 'done',
          stage: null,
          result,
          elapsed: performance.now() - started,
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
    set({ edits: { ...edits, [id]: { ...edits[id], ...edit } } })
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
    set({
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
    })
  },

  removeSnapshot(id) {
    set({ snapshots: get().snapshots.filter((s) => s.id !== id) })
  },
}))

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
