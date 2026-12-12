import type { Gradient, RGBA, Shape, Subpath, VectorDocument } from '../model/document'

export interface SerializeOptions {
  /** Decimal places for coordinates. Default 2. */
  precision?: number
  /** Indented, one element per line. Default true. */
  pretty?: boolean
}

/**
 * Writes a VectorDocument as a standalone SVG string. Every value written is a
 * number, a hex colour or an id made of [A-Za-z0-9_-], so the output cannot carry
 * script or external references.
 */
export function serializeSvg(doc: VectorDocument, options: SerializeOptions = {}): string {
  const precision = options.precision ?? 2
  const pretty = options.pretty ?? true
  const nl = pretty ? '\n' : ''
  const pad = (depth: number) => (pretty ? '  '.repeat(depth) : '')
  const n = (v: number) => formatNumber(v, precision)

  const visible = doc.shapes.filter((s) => s.visible)

  // Only gradients that a visible shape uses are written, renumbered densely.
  // Gradients that come out identical at this precision share one definition.
  const gradientIds = new Map<number, string>()
  const written = new Map<string, { id: string; ref: number }>()
  for (const shape of visible) {
    if (shape.fill.kind === 'gradient' && !gradientIds.has(shape.fill.ref)) {
      const gradient = doc.gradients[shape.fill.ref]
      if (!gradient) {
        throw new Error(`Shape ${shape.id} references missing gradient ${shape.fill.ref}`)
      }
      const body = gradientElement(gradient, '', n, pad, nl)
      let entry = written.get(body)
      if (!entry) {
        entry = { id: `g${written.size}`, ref: shape.fill.ref }
        written.set(body, entry)
      }
      gradientIds.set(shape.fill.ref, entry.id)
    }
  }

  let out = `<svg xmlns="http://www.w3.org/2000/svg" width="${n(doc.width)}" height="${n(doc.height)}" viewBox="0 0 ${n(doc.width)} ${n(doc.height)}">${nl}`

  if (gradientIds.size > 0) {
    out += `${pad(1)}<defs>${nl}`
    for (const { id, ref } of written.values()) {
      out += gradientElement(doc.gradients[ref], id, n, pad, nl)
    }
    out += `${pad(1)}</defs>${nl}`
  }

  // The seam guard's width is the same for every shape that has one, so it is set
  // once on the group; each such path then names its own fill as its stroke.
  const seam = doc.seamGuard && doc.seamGuard > 0 ? ` stroke-width="${formatNumber(doc.seamGuard, 3)}" stroke-linejoin="round"` : ''
  out += `${pad(1)}<g id="artwork"${seam}>${nl}`
  for (const shape of visible) {
    out += `${pad(2)}${pathElement(shape, gradientIds, n, seam !== '' && shape.seamGuard === true)}${nl}`
  }
  out += `${pad(1)}</g>${nl}</svg>${nl}`
  return out
}

function gradientElement(
  g: Gradient,
  id: string,
  n: (v: number) => string,
  pad: (d: number) => string,
  nl: string,
): string {
  const open =
    g.kind === 'linear'
      ? `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(g.x1)}" y1="${n(g.y1)}" x2="${n(g.x2)}" y2="${n(g.y2)}">`
      : `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(g.cx)}" cy="${n(g.cy)}" r="${n(g.r)}">`
  const close = g.kind === 'linear' ? '</linearGradient>' : '</radialGradient>'
  let out = `${pad(2)}${open}${nl}`
  for (const stop of g.stops) {
    const opacity = stop.color.a < 1 ? ` stop-opacity="${formatNumber(stop.color.a, 3)}"` : ''
    out += `${pad(3)}<stop offset="${formatNumber(stop.offset, 4)}" stop-color="${hex(stop.color)}"${opacity}/>${nl}`
  }
  return out + `${pad(2)}${close}${nl}`
}

function pathElement(shape: Shape, gradientIds: Map<number, string>, n: (v: number) => string, stroked: boolean): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(shape.id)) {
    throw new Error(`Invalid shape id: ${JSON.stringify(shape.id)}`)
  }
  if (shape.stroke) {
    // A line: no fill, and the shape's colour as its stroke. A stroke can only be a flat colour here.
    if (shape.fill.kind !== 'flat') throw new Error(`Stroked shape ${shape.id} must have a flat colour`)
    const c = shape.fill.color
    const opacity = c.a < 1 ? ` stroke-opacity="${formatNumber(c.a, 3)}"` : ''
    const d = shape.subpaths.map((sp) => subpathData(sp, n)).join('')
    return `<path id="${shape.id}" fill="none" stroke="${hex(c)}"${opacity} stroke-width="${formatNumber(shape.stroke.width, 2)}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`
  }
  let fill: string
  if (shape.fill.kind === 'gradient') {
    const paint = `url(#${gradientIds.get(shape.fill.ref)})`
    fill = ` fill="${paint}"` + (stroked ? ` stroke="${paint}"` : '')
  } else {
    const c = shape.fill.color
    const opacity = c.a < 1 ? formatNumber(c.a, 3) : ''
    fill = ` fill="${hex(c)}"` + (opacity ? ` fill-opacity="${opacity}"` : '')
    if (stroked) fill += ` stroke="${hex(c)}"` + (opacity ? ` stroke-opacity="${opacity}"` : '')
  }
  const rule = shape.subpaths.length > 1 ? ' fill-rule="evenodd"' : ''
  const d = shape.subpaths.map((sp) => subpathData(sp, n)).join('')
  return `<path id="${shape.id}"${fill}${rule} d="${d}"/>`
}

/**
 * Path data for one subpath. In a closed loop, a final straight segment back to
 * the start is left to `Z`; an open centreline is written out in full and not closed.
 */
export function subpathData(sp: Subpath, n: (v: number) => string): string {
  let d = `M${n(sp.start.x)} ${n(sp.start.y)}`
  const open = sp.closed === false
  const last = sp.segs.length - 1
  sp.segs.forEach((seg, i) => {
    if (seg.t === 'L') {
      if (open || i !== last) d += `L${n(seg.x)} ${n(seg.y)}`
    } else {
      d += `C${n(seg.x1)} ${n(seg.y1)} ${n(seg.x2)} ${n(seg.y2)} ${n(seg.x)} ${n(seg.y)}`
    }
  })
  return open ? d : d + 'Z'
}

export function formatNumber(v: number, precision: number): string {
  if (!Number.isFinite(v)) throw new Error(`Cannot serialize non-finite number: ${v}`)
  const s = v.toFixed(precision)
  const trimmed = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
  return trimmed === '-0' ? '0' : trimmed
}

function hex(c: RGBA): string {
  const h = (v: number) => clampByte(v).toString(16).padStart(2, '0')
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}

function clampByte(v: number): number {
  if (!Number.isFinite(v)) throw new Error(`Cannot serialize non-finite colour channel: ${v}`)
  return Math.min(255, Math.max(0, Math.round(v)))
}
