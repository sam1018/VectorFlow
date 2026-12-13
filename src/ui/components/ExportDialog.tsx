import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExportOptions } from '../../export/exportSvg'
import { exportShown } from '../exportShown'
import { applyEdits, useStudio } from '../store'

const PREVIEW_LIMIT = 30_000

export function downloadText(text: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export function svgFilename(sourceName: string): string {
  return sourceName.replace(/\.[^.]+$/, '') + '.svg'
}

/** Export options, the resulting code, and the two ways to take it away. */
export function ExportDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const source = useStudio((s) => s.source)
  const result = useStudio((s) => s.result)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  const options = useStudio((s) => s.exportOptions)
  const set = useStudio((s) => s.set)
  const dialog = useRef<HTMLDialogElement>(null)
  const [code, setCode] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
  }, [open])

  const doc = useMemo(() => (result ? applyEdits(result.doc, edits, hideBackground) : null), [result, edits, hideBackground])
  useEffect(() => {
    if (!open || !doc) return
    let current = true
    setCode(null)
    setFailure(null)
    setCopied(false)
    exportShown(doc, options)
      .then((text) => current && setCode(text))
      .catch((error: unknown) => current && setFailure(error instanceof Error ? error.message : String(error)))
    return () => {
      current = false
    }
  }, [open, doc, options])

  const change = (partial: Partial<ExportOptions>) => set({ exportOptions: { ...options, ...partial } })
  const bytes = code === null ? null : new Blob([code]).size
  const copy = async () => {
    if (code === null) return
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setFailure('The browser did not allow copying. Select the code below and copy it by hand.')
    }
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose() // a click on the backdrop
      }}
      aria-labelledby="export-title"
      className="m-auto w-[min(720px,calc(100vw-2rem))] whitespace-normal rounded-md border border-line bg-panel p-0 text-ink backdrop:bg-black/50"
    >
      <div className="flex max-h-[min(640px,calc(100vh-2rem))] flex-col">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 id="export-title" className="text-[14px] font-semibold">
            Export SVG
          </h2>
          <button onClick={onClose} className="rounded px-2 py-1 text-muted hover:bg-raised hover:text-ink">
            Close
          </button>
        </div>

        <div className="flex flex-wrap gap-x-8 gap-y-3 border-b border-line px-4 py-3">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1.5 font-medium">Format</legend>
            <label className="flex items-start gap-2">
              <input type="radio" name="format" className="mt-1" checked={options.format === 'readable'} onChange={() => change({ format: 'readable' })} />
              <span>
                Readable
                <span className="block text-muted">Indented, one shape per line.</span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="format" className="mt-1" checked={options.format === 'minified'} onChange={() => change({ format: 'minified' })} />
              <span>
                Minified
                <span className="block text-muted">Smallest file. Same picture, same shapes and ids.</span>
              </span>
            </label>
          </fieldset>
          <label className="flex w-60 flex-col gap-1.5">
            <span className="font-medium">Decimal places</span>
            <select
              value={options.precision}
              onChange={(event) => change({ precision: Number(event.target.value) })}
              className="w-24 rounded border border-line bg-raised px-2 py-1.5"
            >
              {[0, 1, 2, 3].map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <span className="text-muted">Fewer decimals make a smaller file and place points a little less exactly.</span>
          </label>
        </div>

        <div className="flex items-center gap-2 px-4 py-2 text-muted" aria-live="polite">
          {failure ? (
            <span className="text-danger">{failure}</span>
          ) : bytes === null ? (
            <span>Preparing…</span>
          ) : (
            <span>
              <span className="num text-ink" data-testid="export-size">
                {formatBytes(bytes)}
              </span>{' '}
              as it will be saved
            </span>
          )}
        </div>
        <pre
          data-testid="export-code"
          tabIndex={0}
          className={`scroll-thin mx-4 min-h-24 flex-1 overflow-auto rounded border border-line bg-surround p-3 text-[12px] leading-5 text-muted ${options.format === 'minified' ? 'whitespace-pre-wrap break-all' : ''}`}
        >
          {code === null ? '' : code.length > PREVIEW_LIMIT ? code.slice(0, PREVIEW_LIMIT) : code}
        </pre>
        {code !== null && code.length > PREVIEW_LIMIT && (
          <p className="px-4 pt-1 text-muted">
            Showing the first {PREVIEW_LIMIT.toLocaleString()} of {code.length.toLocaleString()} characters. Copy and Download give all of it.
          </p>
        )}

        <div className="flex justify-end gap-2 px-4 py-3">
          <button disabled={code === null} onClick={copy} className="rounded border border-line px-3 py-1.5 hover:bg-raised disabled:text-muted">
            {copied ? 'Copied' : 'Copy code'}
          </button>
          <button
            disabled={code === null || !source}
            onClick={() => code !== null && source && downloadText(code, svgFilename(source.name))}
            className="rounded bg-accent px-3 py-1.5 font-medium text-accent-ink hover:brightness-110 disabled:bg-raised disabled:text-muted"
          >
            Download
          </button>
        </div>
      </div>
    </dialog>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
