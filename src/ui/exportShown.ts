import { applyElementEdits, type VectorDocument } from '../engine'
import { exportRebuildSvg, exportSvg, type ExportOptions } from '../export/exportSvg'
import { showingRebuild, useStudio } from './store'

/**
 * The SVG text to save for what is on screen. `doc` is the document as shown. When
 * that is the AI rebuild, the rebuilt document is exported instead, with its named
 * groups and true ellipses, and with the same elements hidden or recoloured.
 */
export function exportShown(doc: VectorDocument, options: ExportOptions): Promise<string> {
  const state = useStudio.getState()
  const rebuilt = state.rebuild.outcome
  if (!showingRebuild(state) || !rebuilt) return exportSvg(doc, options)
  return exportRebuildSvg(applyElementEdits(rebuilt.doc, state.edits), options)
}
