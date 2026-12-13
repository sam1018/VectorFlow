import type { RGBA } from '../model/document'
import { formatNumber, subpathData } from '../svg/serialize'
import type { RebuildDocument, RebuildElement } from './model'

export interface RebuildSerializeOptions {
  /** Decimal places for coordinates. Default 2. */
  precision?: number
}

/**
 * Writes a rebuilt document as SVG: one `<g>` per group, one `<path>` or `<ellipse>`
 * per element, each carrying its name as `id`. Strokes have round ends and joins.
 */
export function serializeRebuild(doc: RebuildDocument, options: RebuildSerializeOptions = {}): string {
  const n = (v: number) => formatNumber(v, options.precision ?? 2)
  const lines = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(doc.width)} ${n(doc.height)}" width="${n(doc.width)}" height="${n(doc.height)}">`]
  for (const group of doc.groups) {
    if (group.elements.length === 0) continue
    lines.push(`  <g id="${escapeId(group.id)}">`)
    for (const element of group.elements) lines.push('    ' + elementMarkup(element, n))
    lines.push('  </g>')
  }
  lines.push('</svg>')
  return lines.join('\n') + '\n'
}

function elementMarkup(element: RebuildElement, n: (v: number) => string): string {
  const paint = element.stroke
    ? `fill="none" stroke="${hex(element.color)}" stroke-width="${n(element.stroke.width)}" stroke-linecap="round" stroke-linejoin="round"`
    : `fill="${hex(element.color)}"`
  const id = `id="${escapeId(element.id)}"`
  const g = element.geometry
  if (g.kind === 'ellipse') {
    const turn = Math.abs(g.rotation) > 0.005 ? ` transform="rotate(${n(g.rotation)} ${n(g.cx)} ${n(g.cy)})"` : ''
    return `<ellipse ${id} ${paint} cx="${n(g.cx)}" cy="${n(g.cy)}" rx="${n(g.rx)}" ry="${n(g.ry)}"${turn}/>`
  }
  return `<path ${id} ${paint} d="${g.subpaths.map((sp) => subpathData(sp, n)).join('')}"/>`
}

function hex(c: RGBA): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}

/** Names come from a model; anything outside letters, digits, `_` and `-` is replaced. */
function escapeId(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '_')
  return /^[A-Za-z_]/.test(safe) ? safe : '_' + safe
}
