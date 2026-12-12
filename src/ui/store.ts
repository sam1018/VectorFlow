import { create } from 'zustand'
import { PRESETS, type Params, type RGBA, type StageId, type VectorDocument, type VectorResult } from '../engine'
import { Cancelled, Vectorizer } from '../worker/client'
import { loadImageFile, type Source } from './importImage'

export type CompareMode = 'side' | 'slider' | 'onion'

export interface ShapeEdit {
  visible?: boolean
  color?: RGBA
}

interface State {
  source: Source | null
  /** Why opening the last file failed, if it did. */
  openError: string | null
  params: Params
  presetId: string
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

  openFile(file: File): Promise<void>
  setParam<K extends keyof Params>(key: K, value: Params[K]): void
  applyPreset(id: string): void
  run(): void
  cancel(): void
  set(partial: Partial<State>): void
  editShape(id: string, edit: ShapeEdit): void
}

const vectorizer = new Vectorizer()
let timer: ReturnType<typeof setTimeout> | undefined

export const useStudio = create<State>((set, get) => ({
  source: null,
  openError: null,
  params: PRESETS[0].params,
  presetId: PRESETS[0].id,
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

  async openFile(file) {
    try {
      const source = await loadImageFile(file)
      vectorizer.cancel()
      set({ source, openError: null, result: null, edits: {}, selected: null, fitRequest: get().fitRequest + 1 })
      get().run()
    } catch (error) {
      set({ openError: error instanceof Error ? error.message : String(error) })
    }
  },

  setParam(key, value) {
    set({ params: { ...get().params, [key]: value } })
    // Wait for the slider to settle before starting a run.
    clearTimeout(timer)
    timer = setTimeout(() => get().run(), 150)
  },

  applyPreset(id) {
    const preset = PRESETS.find((p) => p.id === id)
    if (!preset) return
    set({ presetId: id, params: preset.params })
    get().run()
  },

  run() {
    clearTimeout(timer)
    const { source, params } = get()
    if (!source) return
    const started = performance.now()
    set({ status: 'running', stage: null, runError: null })
    vectorizer
      .run(source.image, params, (stage) => set({ stage }))
      .then((result) => {
        set({ status: 'done', stage: null, result, elapsed: performance.now() - started, edits: {}, selected: null })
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
}))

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
