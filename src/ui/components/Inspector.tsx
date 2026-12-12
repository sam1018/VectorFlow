import { useMemo, type ReactNode } from 'react'
import { documentStats, serializeSvg, type Gradient, type RGBA, type Shape } from '../../engine'
import { applyEdits, useStudio } from '../store'

/** The right panel: what was opened, what came out, and the shapes it is made of. */
export function Inspector() {
  const source = useStudio((s) => s.source)
  const result = useStudio((s) => s.result)
  const edits = useStudio((s) => s.edits)
  const hideBackground = useStudio((s) => s.hideBackground)
  const elapsed = useStudio((s) => s.elapsed)
  const selected = useStudio((s) => s.selected)
  const set = useStudio((s) => s.set)
  const editShape = useStudio((s) => s.editShape)

  const doc = useMemo(() => (result ? applyEdits(result.doc, edits, hideBackground) : null), [result, edits, hideBackground])
  const stats = useMemo(() => (doc ? { ...documentStats(doc), bytes: new Blob([serializeSvg(doc)]).size } : null), [doc])

  return (
    <aside className="scroll-thin flex w-64 shrink-0 flex-col overflow-y-auto border-l border-line bg-panel max-md:w-full max-md:overflow-visible max-md:border-l-0 max-md:border-t">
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
            <Row label="Flat colours" value={stats.flatColors.toLocaleString()} />
            <Row label="SVG size" value={formatBytes(stats.bytes)} />
            <Row label="Largest curve error" value={`${result.maxFitError.toFixed(2)} px`} />
            <Row label="Time" value={`${(elapsed / 1000).toFixed(2)} s`} />
          </Rows>
        ) : (
          <p className="text-muted">{source ? 'Tracing…' : 'Open an image to see its numbers.'}</p>
        )}
      </Section>

      {doc && (
        <section className="flex min-h-0 flex-1 flex-col border-b border-line last:border-b-0">
          <h2 className="px-3 pb-2 pt-3 text-[12px] font-semibold">Shapes</h2>
          <ul className="scroll-thin min-h-32 flex-1 overflow-y-auto pb-2 max-md:max-h-80">
            {/* Front to back, as in a layers panel. */}
            {[...doc.shapes].reverse().map((shape, index) => (
              <ShapeRow
                key={shape.id}
                shape={shape}
                name={shape.role === 'background' ? 'Background' : `Shape ${doc.shapes.length - index}`}
                gradient={shape.fill.kind === 'gradient' ? doc.gradients[shape.fill.ref] : null}
                selected={selected === shape.id}
                onSelect={() => set({ selected: selected === shape.id ? null : shape.id })}
                onToggle={(visible) => editShape(shape.id, { visible })}
                onColor={(color) => editShape(shape.id, { color })}
              />
            ))}
          </ul>
        </section>
      )}
    </aside>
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
}) {
  const { shape, gradient } = props
  const anchors = shape.subpaths.reduce((sum, sub) => sum + sub.segs.length, 0)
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
          <span>
            {anchors} anchors, {shape.subpaths.length === 1 ? 'no holes' : `${shape.subpaths.length - 1} holes`}
          </span>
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

