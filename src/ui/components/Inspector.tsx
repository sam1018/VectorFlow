import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { documentStats, type FixKind, type Gradient, type RGBA, type Shape } from '../../engine'
import { measureSimilarity } from '../quality'
import { useShownDocument, useShownSvg } from '../shown'
import { showingRebuild, useStudio, type Snapshot } from '../store'

/** A very complex trace has thousands of shapes; listing them all would stall the page. */
const MAX_LISTED = 400

/** The right panel: what was opened, what came out, and the shapes it is made of. */
export function Inspector() {
  const source = useStudio((s) => s.source)
  const result = useStudio((s) => s.result)
  // An AI rebuild names its parts; a trace only numbers its shapes.
  const rebuilt = useStudio(showingRebuild)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  const elapsed = useStudio((s) => s.elapsed)
  const selected = useStudio((s) => s.selected)
  const set = useStudio((s) => s.set)
  const editShape = useStudio((s) => s.editShape)

  const similarity = useStudio((s) => s.similarity)
  const measuring = useStudio((s) => s.measuring)
  const snapshots = useStudio((s) => s.snapshots)
  const keepSnapshot = useStudio((s) => s.keepSnapshot)
  const restoreSnapshot = useStudio((s) => s.restoreSnapshot)
  const removeSnapshot = useStudio((s) => s.removeSnapshot)

  const doc = useShownDocument()
  const svg = useShownSvg()
  const stats = useMemo(() => (doc && svg ? { ...documentStats(doc), bytes: new Blob([svg]).size } : null), [doc, svg])

  // Measure the shown vector against the source whenever either changes, after a short pause.
  const image = source?.image
  useEffect(() => {
    if (!image || !svg) return
    let current = true
    // The old figure describes a different picture, so it goes at once.
    set({ similarity: null, measuring: true })
    const timer = setTimeout(() => {
      measureSimilarity(image, svg)
        .then((measured) => {
          if (!current || !measured) return
          // A snapshot kept before its measurement finished gets the figure now.
          const state = useStudio.getState()
          const snapshots = state.snapshots.map((snapshot) =>
            snapshot.similarity === null &&
            snapshot.result === state.result &&
            snapshot.edits === state.edits &&
            snapshot.hideBackground === state.hideBackground
              ? { ...snapshot, similarity: measured }
              : snapshot,
          )
          set({ similarity: measured, measuring: false, snapshots })
        })
        .catch(() => current && set({ similarity: null, measuring: false }))
    }, 250)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [image, svg, set])

  const typicalError = useMemo(() => {
    if (!doc) return 0
    const errors = doc.shapes.filter((shape) => shape.visible && shape.fitError.rms > 0).map((shape) => shape.fitError.rms)
    return errors.length ? errors.reduce((sum, v) => sum + v, 0) / errors.length : 0
  }, [doc])
  const shownSnapshot = snapshots.find((s) => s.result === result && s.edits === edits && s.hideBackground === hideBackground)

  const fillNames = useMemo(() => (doc ? doc.shapes.map((shape) => shape.id).filter((id) => id.endsWith('_fill')) : []), [doc])
  // The list of parts or shapes. An AI rebuild's parts are what it is for, so there the list
  // comes first and takes most of the panel; a trace's numbered shapes stay at the end.
  const list = doc && (
        <section className={`flex flex-col border-b border-line last:border-b-0 ${rebuilt ? 'h-[55vh] min-h-56 shrink-0 max-md:h-auto' : 'min-h-0 flex-1'}`}>
          <h2 className="flex items-baseline gap-2 px-3 pb-2 pt-3 text-[12px] font-semibold">
            {rebuilt ? 'Parts' : 'Shapes'}
            <span className="num font-normal text-muted">{doc.shapes.length.toLocaleString()}</span>
          </h2>
          <ul className="scroll-thin min-h-32 flex-1 overflow-y-auto pb-2 max-md:max-h-80" aria-label={rebuilt ? 'Parts, front to back' : 'Shapes, front to back'}>
            {/* Front to back, as in a layers panel. */}
            {[...doc.shapes].reverse().slice(0, MAX_LISTED).map((shape, index) => (
              <ShapeRow
                key={shape.id}
                shape={shape}
                name={rebuilt ? shape.id.replace(/_/g, ' ') : shape.role === 'background' ? 'Background' : `${shape.stroke ? 'Line' : 'Shape'} ${doc.shapes.length - index}`}
                gradient={shape.fill.kind === 'gradient' ? doc.gradients[shape.fill.ref] : null}
                selected={selected === shape.id}
                onSelect={() => set({ selected: selected === shape.id ? null : shape.id })}
                onToggle={(visible) => editShape(shape.id, { visible })}
                onColor={(color) => editShape(shape.id, { color })}
                correct={rebuilt ? <CorrectPart id={shape.id} stroked={shape.stroke !== undefined} others={fillNames.filter((n) => n !== shape.id)} /> : null}
              />
            ))}
          </ul>
          {doc.shapes.length > MAX_LISTED && (
            <p className="border-t border-line px-3 py-2 text-muted">
              Showing the front {MAX_LISTED} of {doc.shapes.length.toLocaleString()} shapes. Raise Detail or Region merging for fewer.
            </p>
          )}
        </section>
  )

  return (
    <aside className="scroll-thin flex w-64 shrink-0 flex-col overflow-y-auto border-l border-line bg-panel max-md:w-full max-md:overflow-visible max-md:border-l-0 max-md:border-t">
      {rebuilt && list}
      <Section title="Image">
        {source ? (
          <Rows>
            <Row label="File" value={source.name} wrap />
            <Row label="Size" value={`${source.originalWidth} × ${source.originalHeight} px`} />
            <Row label="On disk" value={formatBytes(source.bytes)} />
            <Row label="Transparency" value={source.hasTransparency ? 'Yes' : 'No'} />
            {source.image.width !== source.originalWidth && (
              <p className="pt-1 text-muted">
                Traced at {source.image.width} × {source.image.height} px. Large images are scaled down to keep tracing quick.
              </p>
            )}
          </Rows>
        ) : (
          <p className="text-muted">No image open.</p>
        )}
      </Section>

      <Section title="Result">
        {stats && result ? (
          <Rows>
            <Row label="Anchor points" value={stats.anchors.toLocaleString()} />
            <Row label="Shapes" value={stats.shapes.toLocaleString()} />
            <Row label="Paths" value={stats.subpaths.toLocaleString()} />
            <Row label="Gradients" value={stats.gradients.toLocaleString()} />
            <Row label="Strokes" value={stats.strokes.toLocaleString()} />
            <Row label="Flat colours" value={stats.flatColors.toLocaleString()} />
            <Row label="SVG size" value={formatBytes(stats.bytes)} />
            <Row label="Time" value={`${(elapsed / 1000).toFixed(2)} s`} />
          </Rows>
        ) : (
          <p className="text-muted">{source ? 'Tracing…' : 'Open an image to see its numbers.'}</p>
        )}
      </Section>

      {doc && result && (
        <Section title="Quality">
          <Rows>
            <Row label="Similarity" value={similarity ? similarity.ssim.toFixed(3) : measuring ? 'Measuring…' : 'Not measured'} />
            <Row label="Colour difference" value={similarity ? similarity.meanDeltaE.toFixed(2) : '–'} />
            <Row label="Pixels visibly off" value={similarity ? `${(similarity.fractionOver * 100).toFixed(1)}%` : '–'} />
            <Row label="Largest curve error" value={`${result.maxFitError.toFixed(2)} px`} />
            <Row label="Typical curve error" value={`${typicalError.toFixed(2)} px`} />
          </Rows>
          <p className="pt-2 text-muted">
            Similarity runs from 0 to 1 and compares the vector, as this browser draws it, with the original, at up to one megapixel.
            Colour difference is an average; about 2 is just noticeable. A soft, noisy or scanned original lowers these even when the
            trace is good.
          </p>
        </Section>
      )}

      {doc && stats && (
        <Section title="Snapshots">
          <button
            disabled={shownSnapshot !== undefined}
            onClick={() => keepSnapshot({ anchors: stats.anchors, shapes: stats.shapes, bytes: stats.bytes })}
            className="rounded border border-line px-2 py-1 hover:bg-raised disabled:text-muted disabled:hover:bg-transparent"
          >
            {shownSnapshot ? 'This result is kept' : 'Keep this result'}
          </button>
          {snapshots.length === 0 ? (
            <p className="pt-2 text-muted">Keep a result, change the settings, and keep another to compare them. Fewer anchors is not always better.</p>
          ) : (
            <div className="num mt-2 grid grid-cols-3 gap-2 text-muted" aria-hidden="true">
              <span>Anchors</span>
              <span className="text-center">Similarity</span>
              <span className="text-right">Size</span>
            </div>
          )}
          {snapshots.length > 0 && (
            <ul className="mt-1 flex flex-col gap-2" aria-label="Kept results">
              {snapshots.map((snapshot) => (
                <SnapshotRow
                  key={snapshot.id}
                  snapshot={snapshot}
                  shown={snapshot === shownSnapshot}
                  onRestore={() => restoreSnapshot(snapshot.id)}
                  onRemove={() => removeSnapshot(snapshot.id)}
                />
              ))}
            </ul>
          )}
        </Section>
      )}

      {!rebuilt && list}
    </aside>
  )
}

function SnapshotRow({ snapshot, shown, onRestore, onRemove }: { snapshot: Snapshot; shown: boolean; onRestore(): void; onRemove(): void }) {
  return (
    <li className={shown ? 'text-ink' : 'text-muted'} data-anchors={snapshot.anchors} data-similarity={snapshot.similarity?.ssim.toFixed(3) ?? ''}>
      <div className="flex items-center gap-1">
        <button onClick={onRestore} aria-current={shown} title="Show this result again" className="min-w-0 flex-1 truncate text-left hover:text-ink hover:underline">
          {shown && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" />}
          {snapshot.name}
        </button>
        <button onClick={onRemove} aria-label={`Remove ${snapshot.name}`} className="rounded px-1 hover:bg-raised hover:text-ink">
          ×
        </button>
      </div>
      <div className="num grid grid-cols-3 gap-2 pt-0.5">
        <span>{snapshot.anchors.toLocaleString()}</span>
        <span className="text-center">{snapshot.similarity ? snapshot.similarity.ssim.toFixed(3) : 'Measuring…'}</span>
        <span className="text-right">{formatBytes(snapshot.bytes)}</span>
      </div>
    </li>
  )
}

function ShapeRow(props: {
  shape: Shape
  name: string
  gradient: Gradient | null
  selected: boolean
  onSelect(): void
  onToggle(visible: boolean): void
  onColor(color: RGBA): void
  /** Controls for correcting this part of an AI rebuild, when there are any. */
  correct?: ReactNode
}) {
  const { shape, gradient } = props
  const anchors = shape.subpaths.reduce((sum, sub) => sum + sub.segs.length + (sub.closed === false ? 1 : 0), 0)
  const flat = shape.fill.kind === 'flat' ? shape.fill.color : null
  return (
    <li className={props.selected ? 'bg-raised' : 'hover:bg-raised/50'}>
      <div className="flex items-center gap-2 px-3 py-1">
        <input
          type="checkbox"
          checked={shape.visible}
          onChange={(event) => props.onToggle(event.target.checked)}
          aria-label={`Show ${props.name}`}
        />
        <button onClick={props.onSelect} aria-pressed={props.selected} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className="h-4 w-4 shrink-0 rounded-sm border border-line" style={{ background: swatch(shape, gradient) }} />
          <span className={`truncate ${shape.visible ? '' : 'text-muted line-through'}`}>{props.name}</span>
          <span className="num ml-auto shrink-0 text-muted">{anchors}</span>
        </button>
      </div>
      {props.selected && (
        <div className="flex flex-col gap-1.5 px-3 pb-2 pl-9 text-muted">
          {props.correct}
          {flat && (
            <label className="flex items-center gap-2">
              <input
                type="color"
                value={toHex(flat)}
                onChange={(event) => props.onColor({ ...fromHex(event.target.value), a: flat.a })}
                className="h-5 w-7 cursor-pointer border-0 bg-transparent p-0"
                aria-label={`Fill colour of ${props.name}`}
              />
              <span className="num">{toHex(flat)}</span>
              {flat.a < 1 && <span className="num">{Math.round(flat.a * 100)}%</span>}
            </label>
          )}
          {gradient && (
            <span>
              {gradient.kind === 'linear' ? 'Linear' : 'Radial'} gradient, {gradient.stops.length} stops
            </span>
          )}
          {shape.stroke ? (
            <span>
              Stroke {shape.stroke.width.toFixed(1)} px wide, {anchors} anchors on {shape.subpaths.length === 1 ? '1 line' : `${shape.subpaths.length} lines`}
            </span>
          ) : (
            <span>
              {anchors} anchors, {shape.subpaths.length === 1 ? 'no holes' : `${shape.subpaths.length - 1} holes`}
            </span>
          )}
          {shape.approximated && <span>No fill fits this shape well; the nearest flat colour is used.</span>}
        </div>
      )}
    </li>
  )
}

function swatch(shape: Shape, gradient: Gradient | null): string {
  if (shape.fill.kind === 'flat') return css(shape.fill.color)
  if (!gradient) return 'transparent'
  const stops = gradient.stops.map((stop) => `${css(stop.color)} ${Math.round(stop.offset * 100)}%`).join(', ')
  return gradient.kind === 'linear' ? `linear-gradient(90deg, ${stops})` : `radial-gradient(circle, ${stops})`
}

function css(c: RGBA): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${c.a})`
}

function toHex(c: RGBA): string {
  return '#' + [c.r, c.g, c.b].map((v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): { r: number; g: number; b: number } {
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-3 py-3">
      <h2 className="pb-2 text-[12px] font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function Rows({ children }: { children: ReactNode }) {
  return <dl className="flex flex-col gap-1">{children}</dl>
}

function Row({ label, value, wrap }: { label: string; value: string; wrap?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className={`num text-right ${wrap ? 'break-all' : 'truncate'}`}>{value}</dd>
    </div>
  )
}


const CORRECTIONS: { fix: FixKind; label: string; needsOther?: boolean; strokeOnly?: boolean; fillOnly?: boolean }[] = [
  { fix: 'delete', label: 'Remove it' },
  { fix: 'ellipse', label: 'Draw it as an ellipse', fillOnly: true },
  { fix: 'free_form', label: 'Follow its real outline', fillOnly: true },
  { fix: 'thinner', label: 'Make it a finer line', strokeOnly: true },
  { fix: 'in_front_of', label: 'Put it in front of…', needsOther: true },
  { fix: 'behind', label: 'Put it behind…', needsOther: true },
  { fix: 'part_of', label: 'It is part of…', needsOther: true, fillOnly: true },
]

/** Lets the user say what is wrong with one part of an AI rebuild. The change is queued, not made at once. */
function CorrectPart({ id, stroked, others }: { id: string; stroked: boolean; others: string[] }) {
  const add = useStudio((s) => s.addCorrection)
  const [fix, setFix] = useState<FixKind>('delete')
  const [other, setOther] = useState('')
  const choices = CORRECTIONS.filter((c) => (stroked ? !c.fillOnly : !c.strokeOnly))
  const chosen = choices.find((c) => c.fix === fix) ?? choices[0]
  const target = chosen.needsOther ? other || others[0] : null
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-1.5">
      <span className="text-ink">Correct this part</span>
      <select value={chosen.fix} onChange={(event) => setFix(event.target.value as FixKind)} aria-label={`Correction for ${id.replace(/_/g, ' ')}`} className="rounded border border-line bg-surround px-1 py-0.5">
        {choices.map((c) => (
          <option key={c.fix} value={c.fix}>
            {c.label}
          </option>
        ))}
      </select>
      {chosen.needsOther && (
        <select value={target ?? ''} onChange={(event) => setOther(event.target.value)} aria-label="The other part" className="rounded border border-line bg-surround px-1 py-0.5">
          {others.map((name) => (
            <option key={name} value={name}>
              {name.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      )}
      <button
        disabled={chosen.needsOther && !target}
        onClick={() => add({ element: id, fix: chosen.fix, other: target ?? null, note: '' })}
        className="self-start rounded border border-line px-2 py-0.5 text-ink hover:bg-raised disabled:opacity-50"
      >
        Add to corrections
      </button>
    </div>
  )
}
