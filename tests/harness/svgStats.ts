/**
 * Complexity statistics read from an SVG string, so that output from any tracer
 * can be measured the same way. This is a scanner for the simple SVG that tracers
 * emit, not a general SVG parser: it ignores CSS, <use>, and compact arc flags.
 */

export interface SvgStats {
  /** Drawable elements: path, rect, circle, ellipse, polygon, polyline, line. */
  shapes: number
  subpaths: number
  anchors: number
  linearGradients: number
  radialGradients: number
  bytes: number
}

const ARG_COUNT: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }
const TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g
const CLOSE_EPSILON = 1e-3

/** Anchor points and subpaths in one path `d` string. */
export function pathStats(d: string): { anchors: number; subpaths: number } {
  const tokens = d.match(TOKEN) ?? []
  let anchors = 0
  let subpaths = 0
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let points = 0 // on-curve points in the current subpath, start included
  let open = false

  const finish = () => {
    if (!open) return
    // A subpath that returns to its start has counted that point twice.
    const closedOnStart = points > 1 && Math.abs(x - startX) < CLOSE_EPSILON && Math.abs(y - startY) < CLOSE_EPSILON
    anchors += closedOnStart ? points - 1 : points
    subpaths++
    open = false
  }

  let i = 0
  let cmd = ''
  while (i < tokens.length) {
    const tok = tokens[i]
    if (/[A-Za-z]/.test(tok)) {
      cmd = tok
      i++
      if (cmd === 'Z' || cmd === 'z') {
        finish()
        x = startX
        y = startY
        continue
      }
    } else if (cmd === '') {
      throw new Error(`Path data does not start with a command: ${d.slice(0, 40)}`)
    } else if (cmd === 'M') cmd = 'L'
    else if (cmd === 'm') cmd = 'l'
    else if (cmd === 'Z' || cmd === 'z') {
      throw new Error(`Numbers after a close command: ${d.slice(0, 40)}`)
    }

    const lower = cmd.toLowerCase()
    const count = ARG_COUNT[lower]
    if (count === undefined) throw new Error(`Unknown path command: ${cmd}`)
    const args: number[] = []
    for (let k = 0; k < count; k++, i++) {
      const v = Number(tokens[i])
      if (i >= tokens.length || Number.isNaN(v)) throw new Error(`Bad arguments for ${cmd} in: ${d.slice(0, 40)}`)
      args.push(v)
    }
    const relative = cmd === lower
    if (lower === 'h') x = relative ? x + args[0] : args[0]
    else if (lower === 'v') y = relative ? y + args[0] : args[0]
    else {
      const ex = args[count - 2]
      const ey = args[count - 1]
      x = relative ? x + ex : ex
      y = relative ? y + ey : ey
    }

    if (lower === 'm') {
      finish()
      startX = x
      startY = y
      points = 1
      open = true
    } else {
      if (!open) {
        // Drawing continues after a close: a new subpath starts at the old start point.
        points = 1
        open = true
      }
      points++
    }
  }
  finish()
  return { anchors, subpaths }
}

const ELEMENT = /<(path|rect|circle|ellipse|polygon|polyline|line)\b([^>]*)>/g

function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)
  return m ? (m[1] ?? m[2]) : undefined
}

export function svgStats(svg: string): SvgStats {
  let shapes = 0
  let subpaths = 0
  let anchors = 0
  for (const m of svg.matchAll(ELEMENT)) {
    const [, tag, attrs] = m
    shapes++
    if (tag === 'path') {
      const s = pathStats(attr(attrs, 'd') ?? '')
      anchors += s.anchors
      subpaths += s.subpaths
      continue
    }
    subpaths++
    if (tag === 'rect') {
      const rounded = Number(attr(attrs, 'rx') ?? 0) > 0 || Number(attr(attrs, 'ry') ?? 0) > 0
      anchors += rounded ? 8 : 4
    } else if (tag === 'circle' || tag === 'ellipse') anchors += 4
    else if (tag === 'line') anchors += 2
    else {
      const numbers = (attr(attrs, 'points') ?? '').match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []
      anchors += Math.floor(numbers.length / 2)
    }
  }
  return {
    shapes,
    subpaths,
    anchors,
    linearGradients: (svg.match(/<linearGradient\b/g) ?? []).length,
    radialGradients: (svg.match(/<radialGradient\b/g) ?? []).length,
    bytes: Buffer.byteLength(svg, 'utf8'),
  }
}
