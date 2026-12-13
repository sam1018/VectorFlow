import { useEffect, useRef, useState } from 'react'
import { Canvas } from './components/Canvas'
import { Controls } from './components/Controls'
import { Inspector } from './components/Inspector'
import { RebuildPanel } from './components/RebuildPanel'
import { Toolbar } from './components/Toolbar'
import { REBUILD_STEP_LABELS, showingRebuild, STAGE_LABELS, useStudio } from './store'
import { fitToView, zoomBy, zoomTo } from './view'

export function App() {
  const openFile = useStudio((s) => s.openFile)
  const input = useRef<HTMLInputElement>(null)
  const choose = () => input.current?.click()
  const [dragging, setDragging] = useState(false)
  const tab = useStudio((s) => s.tab)

  // Keyboard: + and - zoom, 0 fits, 1 shows at 100%, X toggles X-Ray.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      const state = useStudio.getState()
      // Undo and redo work wherever the focus is, sliders included.
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        const key = event.key.toLowerCase()
        if (key === 'z' || key === 'y') {
          event.preventDefault()
          if (key === 'y' || event.shiftKey) state.redo()
          else state.undo()
        }
        return
      }
      if (target.closest('input, select, textarea') || event.altKey) return
      if (!state.source) return
      if (event.key === '+' || event.key === '=') zoomBy(1.25)
      else if (event.key === '-') zoomBy(1 / 1.25)
      else if (event.key === '0') fitToView()
      else if (event.key === '1') zoomTo(1)
      else if (event.key.toLowerCase() === 'x') state.set({ xray: !state.xray })
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        const file = event.dataTransfer.files[0]
        if (file) void openFile(file)
      }}
    >
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void openFile(file)
          event.target.value = ''
        }}
      />
      <Toolbar onChoose={choose} />
      <div className="flex min-h-0 flex-1 max-md:flex-col max-md:overflow-y-auto">
        {tab === 'rebuild' ? <RebuildPanel /> : <Controls />}
        <main className="relative flex min-w-0 flex-1 flex-col max-md:order-first max-md:min-h-[60vh]">
          <div className="relative min-h-0 flex-1">
            <Canvas onChoose={choose} />
            {dragging && (
              <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded border-2 border-dashed border-accent bg-surround/80 text-[15px] font-medium">
                Drop to open
              </div>
            )}
          </div>
          <StatusBar />
        </main>
        <Inspector />
      </div>
    </div>
  )
}

/** One line under the canvas that always says what the app is doing, or what went wrong. */
function StatusBar() {
  const status = useStudio((s) => s.status)
  const stage = useStudio((s) => s.stage)
  const runError = useStudio((s) => s.runError)
  const openError = useStudio((s) => s.openError)
  const elapsed = useStudio((s) => s.elapsed)
  const lostEdits = useStudio((s) => s.lostEdits)
  const undo = useStudio((s) => s.undo)
  const hasResult = useStudio((s) => s.result !== null)
  const run = useStudio((s) => s.run)
  const cancel = useStudio((s) => s.cancel)
  const set = useStudio((s) => s.set)
  const action = 'rounded px-2 py-0.5 text-ink hover:bg-raised'

  const rebuilding = useStudio((s) => s.rebuild.status === 'running')
  const rebuildStep = useStudio((s) => s.rebuild.step)
  const cancelRebuild = useStudio((s) => s.cancelRebuild)
  const rebuilt = useStudio(showingRebuild)
  const rebuildSeconds = useStudio((s) => Math.round(s.rebuild.elapsed / 1000))

  let content
  if (openError) {
    content = (
      <>
        <span className="text-danger">{openError}</span>
        <button className={action} onClick={() => set({ openError: null })}>
          Dismiss
        </button>
      </>
    )
  } else if (rebuilding) {
    content = (
      <>
        <span>AI rebuild: {rebuildStep ? REBUILD_STEP_LABELS[rebuildStep] : 'starting'}…</span>
        <button className={action} onClick={cancelRebuild}>
          Cancel
        </button>
      </>
    )
  } else if (status === 'running') {
    content = (
      <>
        <span>{stage ? STAGE_LABELS[stage] : 'Starting'}…</span>
        <button className={action} onClick={cancel}>
          Cancel
        </button>
      </>
    )
  } else if (status === 'failed') {
    content = (
      <>
        <span className="text-danger">
          Tracing failed: {runError}
          {hasResult ? ' The previous result is still shown.' : ''}
        </span>
        <button className={action} onClick={run}>
          Try again
        </button>
      </>
    )
  } else if (status === 'cancelled') {
    content = (
      <>
        <span>Cancelled.{hasResult ? ' The previous result is still shown.' : ''}</span>
        <button className={action} onClick={run}>
          Trace again
        </button>
      </>
    )
  } else if (status === 'done' && lostEdits > 0) {
    content = (
      <>
        <span>
          Traced in {(elapsed / 1000).toFixed(2)} s. Tracing again removed {lostEdits === 1 ? '1 shape change' : `${lostEdits} shape changes`}.
        </span>
        <button className={action} onClick={undo}>
          Undo
        </button>
      </>
    )
  } else if (status === 'done' && rebuilt) {
    content = <span>Showing the AI rebuild, made in {rebuildSeconds} s. It is a redrawing, not an exact trace.</span>
  } else if (status === 'done') {
    content = <span>Traced in {(elapsed / 1000).toFixed(2)} s</span>
  } else {
    content = <span>Scroll to pan, pinch or Ctrl-scroll to zoom, X for X-Ray.</span>
  }

  return (
    <div className="relative flex h-7 shrink-0 items-center gap-2 border-t border-line bg-panel px-3 text-muted" role="status" aria-live="polite">
      {(status === 'running' || rebuilding) && (
        <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden">
          <div className="progress-sweep h-full w-1/4 bg-accent" />
        </div>
      )}
      {content}
    </div>
  )
}
