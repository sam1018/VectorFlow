import { useMemo } from 'react'
import { serializeSvg, type VectorDocument, type VectorResult } from '../engine'
import { applyEdits, useStudio, type ShapeEdit } from './store'

interface Shown {
  result: VectorResult
  edits: Record<string, ShapeEdit>
  hideBackground: boolean
  doc: VectorDocument
  svg: string | null
}

let cache: Shown | null = null

/**
 * The document as shown, with inspector changes applied, and its SVG text.
 *
 * Several panels need these. Writing the SVG of a large trace takes long enough to
 * notice, so it is done once per change and shared, and only when first asked for.
 */
function shown(result: VectorResult, edits: Record<string, ShapeEdit>, hideBackground: boolean): Shown {
  if (!cache || cache.result !== result || cache.edits !== edits || cache.hideBackground !== hideBackground) {
    cache = { result, edits, hideBackground, doc: applyEdits(result.doc, edits, hideBackground), svg: null }
  }
  return cache
}

/** The document currently shown, or null before the first trace. */
export function useShownDocument(): VectorDocument | null {
  const result = useStudio((s) => s.result)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  return useMemo(() => (result ? shown(result, edits, hideBackground).doc : null), [result, edits, hideBackground])
}

/** The SVG text of the document currently shown: the readable export at two decimals. */
export function useShownSvg(): string | null {
  const result = useStudio((s) => s.result)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  return useMemo(() => {
    if (!result) return null
    const entry = shown(result, edits, hideBackground)
    entry.svg ??= serializeSvg(entry.doc)
    return entry.svg
  }, [result, edits, hideBackground])
}
