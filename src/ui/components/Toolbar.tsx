import { useMemo, useState } from 'react'
import { exportShown } from '../exportShown'
import { applyEdits, hasUncommittedChange, useStudio, type CompareMode } from '../store'
import { fitToView, zoomBy, zoomTo } from '../view'
import { downloadText, ExportDialog, svgFilename } from './ExportDialog'

const MODES: { id: CompareMode; label: string }[] = [
  { id: 'side', label: 'Side by side' },
  { id: 'slider', label: 'Slider' },
  { id: 'onion', label: 'Onion skin' },
]

const button = 'rounded px-2 py-1 text-ink hover:bg-raised disabled:text-muted disabled:hover:bg-transparent'

export function Toolbar({ onChoose }: { onChoose(): void }) {
  const source = useStudio((s) => s.source)
  const result = useStudio((s) => s.result)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  const mode = useStudio((s) => s.mode)
  const onionOpacity = useStudio((s) => s.onionOpacity)
  const xray = useStudio((s) => s.xray)
  const xrayOutlines = useStudio((s) => s.xrayOutlines)
  const xrayAnchors = useStudio((s) => s.xrayAnchors)
  const xrayHandles = useStudio((s) => s.xrayHandles)
  const zoom = useStudio((s) => s.zoom)
  const set = useStudio((s) => s.set)
  const tab = useStudio((s) => s.tab)
  const setTab = useStudio((s) => s.setTab)
  const ready = source !== null

  const exportOptions = useStudio((s) => s.exportOptions)
  const undo = useStudio((s) => s.undo)
  const redo = useStudio((s) => s.redo)
  const canUndo = useStudio((s) => s.past.length > 0 || hasUncommittedChange(s))
  const canRedo = useStudio((s) => s.future.length > 0 && !hasUncommittedChange(s))
  const [exporting, setExporting] = useState(false)
  const doc = useMemo(() => (result ? applyEdits(result.doc, edits, hideBackground) : null), [result, edits, hideBackground])
  // One click saves with the options last chosen in the export dialog.
  const download = async () => {
    if (!doc || !source) return
    downloadText(await exportShown(doc, exportOptions), svgFilename(source.name))
  }

  return (
    <header className="scroll-thin flex h-11 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-line bg-panel px-3 [&>*]:shrink-0">
      <span className="mr-2 font-semibold tracking-tight">VectorFlow Studio</span>
      <button className={button} onClick={onChoose}>
        Open image
      </button>
      <button className={button} disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z or ⌘Z)">
        Undo
      </button>
      <button className={button} disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Shift+Z or ⇧⌘Z)">
        Redo
      </button>

      <div className="mx-2 h-5 w-px bg-line" />

      <div role="radiogroup" aria-label="How the vector is made" className="flex rounded bg-surround p-0.5">
        {(['trace', 'rebuild'] as const).map((id) => (
          <button
            key={id}
            role="radio"
            aria-checked={tab === id}
            onClick={() => setTab(id)}
            title={id === 'trace' ? 'Trace the picture exactly, shape by shape' : 'Redraw the picture as named, stacked parts, with help from Claude'}
            className={`rounded px-2 py-0.5 ${tab === id ? 'bg-panel text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
          >
            {id === 'trace' ? 'Trace' : 'AI rebuild'}
          </button>
        ))}
      </div>

      <div className="mx-2 h-5 w-px bg-line" />

      <div role="radiogroup" aria-label="Comparison view" className="flex rounded bg-surround p-0.5">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={mode === m.id}
            disabled={!ready}
            onClick={() => set({ mode: m.id })}
            className={`rounded-sm px-2 py-0.5 ${mode === m.id ? 'bg-raised text-ink' : 'text-muted hover:text-ink'} disabled:hover:text-muted`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {mode === 'onion' && (
        <label className="ml-2 flex w-36 items-center gap-2 text-muted">
          <span className="shrink-0">Vector</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={onionOpacity}
            disabled={!ready}
            aria-label="Opacity of the vector over the original"
            style={{ '--fill': `${onionOpacity * 100}%` } as React.CSSProperties}
            onChange={(event) => set({ onionOpacity: Number(event.target.value) })}
          />
        </label>
      )}

      <div className="mx-2 h-5 w-px bg-line" />

      <button
        aria-pressed={xray}
        disabled={!ready}
        onClick={() => set({ xray: !xray })}
        className={`rounded px-2 py-1 ${xray ? 'bg-accent font-medium text-accent-ink' : 'text-ink hover:bg-raised'} disabled:text-muted disabled:hover:bg-transparent`}
      >
        X-Ray
      </button>
      {xray && (
        <div className="ml-1 flex items-center gap-3 text-muted">
          {(
            [
              ['xrayOutlines', 'Outlines', xrayOutlines],
              ['xrayAnchors', 'Anchors', xrayAnchors],
              ['xrayHandles', 'Handles', xrayHandles],
            ] as const
          ).map(([key, label, value]) => (
            <label key={key} className="flex items-center gap-1.5">
              <input type="checkbox" checked={value} onChange={(event) => set({ [key]: event.target.checked })} />
              {label}
            </label>
          ))}
        </div>
      )}

      <div className="min-w-2 flex-1" />

      <button className={button} disabled={!ready} onClick={() => zoomBy(1 / 1.25)} aria-label="Zoom out">
        −
      </button>
      <button className={`${button} num w-14 text-center`} disabled={!ready} onClick={() => zoomTo(1)} title="Show at 100%">
        {Math.round(zoom * 100)}%
      </button>
      <button className={button} disabled={!ready} onClick={() => zoomBy(1.25)} aria-label="Zoom in">
        +
      </button>
      <button className={button} disabled={!ready} onClick={fitToView}>
        Fit
      </button>

      <div className="mx-2 h-5 w-px bg-line" />

      <button className={button} disabled={!doc} onClick={() => setExporting(true)}>
        Export options
      </button>
      <button
        disabled={!doc}
        onClick={download}
        className="rounded bg-accent px-3 py-1 font-medium text-accent-ink hover:brightness-110 disabled:bg-raised disabled:text-muted disabled:hover:brightness-100"
      >
        Download SVG
      </button>
      <ExportDialog open={exporting} onClose={() => setExporting(false)} />
    </header>
  )
}
