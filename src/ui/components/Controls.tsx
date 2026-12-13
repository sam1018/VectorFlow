import type { ReactNode } from 'react'
import { PRESETS, type Params } from '../../engine'
import { AUTO, baseline, useStudio } from '../store'

/** The left panel: every engine parameter, grouped by what it acts on. */
export function Controls() {
  const params = useStudio((s) => s.params)
  const presetId = useStudio((s) => s.presetId)
  const hideBackground = useStudio((s) => s.hideBackground)
  const setParam = useStudio((s) => s.setParam)
  const applyPreset = useStudio((s) => s.applyPreset)
  const setHideBackground = useStudio((s) => s.setHideBackground)
  const editCount = useStudio((s) => Object.keys(s.edits).length)

  const autoChoice = useStudio((s) => s.autoChoice)
  const hasImage = useStudio((s) => s.source !== null)
  const base = baseline(presetId, autoChoice)
  // With Auto there is nothing to compare against until it has chosen.
  const changed =
    (presetId !== AUTO || autoChoice !== null) && (Object.keys(params) as (keyof Params)[]).some((key) => params[key] !== base.params[key])
  const chosen = PRESETS.find((p) => p.id === autoChoice?.presetId)
  const summary =
    presetId !== AUTO
      ? [PRESETS.find((p) => p.id === presetId)?.summary ?? '']
      : autoChoice && chosen
        ? [`Chose ${chosen.name}.`, ...autoChoice.reasons]
        : [hasImage ? 'Looking at the image…' : 'Settings are chosen from the image when you open one.']
  const gradients = params.gradientSensitivity > 0
  const limited = params.colors > 0
  const stroked = params.strokeWidth > 0

  return (
    <aside className="scroll-thin flex w-72 shrink-0 flex-col overflow-y-auto border-r border-line bg-panel max-md:w-full max-md:overflow-visible max-md:border-r-0 max-md:border-t">
      {editCount > 0 && (
        <p role="note" className="border-b border-line bg-raised px-3 py-2.5">
          You have changed {editCount === 1 ? '1 shape' : `${editCount} shapes`} in the list on the right. Changing a setting here traces the image
          again and removes {editCount === 1 ? 'that change' : 'those changes'}. Undo brings {editCount === 1 ? 'it' : 'them'} back.
        </p>
      )}
      <Section title="Preset">
        <select
          value={presetId}
          onChange={(event) => applyPreset(event.target.value)}
          aria-label="Preset"
          className="w-full rounded border border-line bg-raised px-2 py-1.5"
        >
          <option value={AUTO}>Auto</option>
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <div className="flex flex-col gap-1 text-muted" data-testid="preset-summary">
          {summary.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
        {changed && (
          <button onClick={() => applyPreset(presetId)} className="self-start text-accent hover:underline">
            {presetId === AUTO ? 'Choose again from the image' : 'Reset to this preset'}
          </button>
        )}
      </Section>

      <Section title="Shapes">
        <Slider
          label="Detail"
          hint="Smallest region kept. Smaller regions are absorbed by a neighbour."
          value={params.detail}
          min={2}
          max={200}
          step={1}
          format={(v) => `${v} px²`}
          onChange={(v) => setParam('detail', v)}
        />
        <Slider
          label="Region merging"
          hint="How different two neighbouring colours must be to stay separate."
          value={params.regionMerging}
          min={0.5}
          max={12}
          step={0.5}
          format={(v) => v.toFixed(1)}
          onChange={(v) => setParam('regionMerging', v)}
        />
        <Toggle label="Limit colours" checked={limited} onChange={(on) => setParam('colors', on ? 8 : 0)} />
        <Slider
          label="Colours"
          hint="Most flat colours allowed. With gradients on, they are not affected. With gradients off, every pixel goes to the nearest of this many colours, which suits ink drawings and scans."
          value={limited ? params.colors : 8}
          min={2}
          max={32}
          step={1}
          disabled={!limited}
          format={(v) => String(v)}
          onChange={(v) => setParam('colors', v)}
        />
      </Section>

      <Section title="Curves">
        <Slider
          label="Tolerance"
          hint="How far a curve may stray from the traced edge. Higher means fewer anchors."
          value={params.tolerance}
          min={0.1}
          max={3}
          step={0.05}
          format={(v) => `${v.toFixed(2)} px`}
          onChange={(v) => setParam('tolerance', v)}
        />
        <Slider
          label="Corner threshold"
          hint="Turns sharper than this stay as corners. Gentler ones are smoothed."
          value={params.cornerThreshold}
          min={10}
          max={120}
          step={1}
          format={(v) => `${v}°`}
          onChange={(v) => setParam('cornerThreshold', v)}
        />
      </Section>

      <Section title="Lines">
        <Toggle label="Draw thin lines as strokes" checked={stroked} onChange={(on) => setParam('strokeWidth', on ? 8 : 0)} />
        <Slider
          label="Up to width"
          hint="Even lines no wider than this become strokes along their centre, with an editable width."
          value={stroked ? params.strokeWidth : 8}
          min={1}
          max={24}
          step={1}
          disabled={!stroked}
          format={(v) => `${v} px`}
          onChange={(v) => setParam('strokeWidth', v)}
        />
      </Section>

      <Section title="Gradients">
        <Toggle label="Detect gradients" checked={gradients} onChange={(on) => setParam('gradientSensitivity', on ? 6 : 0)} />
        <Slider
          label="Sensitivity"
          hint="How rough a colour transition may be and still become a gradient."
          value={gradients ? params.gradientSensitivity : 6}
          min={1}
          max={30}
          step={1}
          disabled={!gradients}
          format={(v) => String(v)}
          onChange={(v) => setParam('gradientSensitivity', v)}
        />
        <Slider
          label="Colour stops"
          hint="Most stops a gradient may have."
          value={params.gradientComplexity}
          min={2}
          max={8}
          step={1}
          disabled={!gradients}
          format={(v) => String(v)}
          onChange={(v) => setParam('gradientComplexity', v)}
        />
      </Section>

      <Section title="Cleanup">
        <Slider
          label="Noise reduction"
          hint="Smooths compression noise before tracing. Useful for JPEGs."
          value={params.denoise}
          min={0}
          max={32}
          step={1}
          format={(v) => (v === 0 ? 'Off' : String(v))}
          onChange={(v) => setParam('denoise', v)}
        />
        <Slider
          label="Seam guard"
          hint="Closes hairline gaps between neighbouring shapes with a thin stroke."
          value={params.seamGuard}
          min={0}
          max={1}
          step={0.05}
          format={(v) => (v === 0 ? 'Off' : `${v.toFixed(2)} px`)}
          onChange={(v) => setParam('seamGuard', v)}
        />
        <Toggle label="Hide background" checked={hideBackground} onChange={setHideBackground} />
      </Section>
    </aside>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line px-3 py-3 last:border-b-0">
      <h2 className="text-[12px] font-semibold text-ink">{title}</h2>
      {children}
    </section>
  )
}

function Slider(props: {
  label: string
  hint: string
  value: number
  min: number
  max: number
  step: number
  disabled?: boolean
  format(value: number): string
  onChange(value: number): void
}) {
  const fill = ((props.value - props.min) / (props.max - props.min)) * 100
  return (
    <label className={`flex flex-col gap-1 ${props.disabled ? 'text-muted' : ''}`} title={props.hint}>
      <span className="flex items-baseline justify-between">
        <span>{props.label}</span>
        <span className="num text-muted">{props.disabled ? 'Off' : props.format(props.value)}</span>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        style={{ '--fill': `${fill}%` } as React.CSSProperties}
        onChange={(event) => props.onChange(Number(event.target.value))}
      />
    </label>
  )
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  )
}
