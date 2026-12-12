import { useStudio } from './store'

/** Size of one canvas pane in CSS pixels, kept here so toolbar buttons and keys can zoom about its centre. */
export const pane = { width: 0, height: 0 }

const MIN_ZOOM = 0.05
const MAX_ZOOM = 64

/** Zooms by `factor`, keeping the point (cx, cy) of the pane fixed. Defaults to the pane's centre. */
export function zoomBy(factor: number, cx = pane.width / 2, cy = pane.height / 2): void {
  const { zoom, panX, panY, set } = useStudio.getState()
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor))
  const ratio = next / zoom
  set({ zoom: next, panX: cx - (cx - panX) * ratio, panY: cy - (cy - panY) * ratio })
}

export function zoomTo(level: number): void {
  zoomBy(level / useStudio.getState().zoom)
}

/** Fits the whole image in the pane with a little margin. */
export function fitToView(): void {
  const { source, set } = useStudio.getState()
  if (!source || pane.width === 0 || pane.height === 0) return
  const { width, height } = source.image
  const zoom = Math.min(MAX_ZOOM, Math.min(pane.width / width, pane.height / height) * 0.92)
  set({ zoom, panX: (pane.width - width * zoom) / 2, panY: (pane.height - height * zoom) / 2 })
}
