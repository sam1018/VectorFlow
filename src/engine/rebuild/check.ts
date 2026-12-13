/**
 * Checks a model's description of the picture against the traced shapes, before any
 * building is done. A model's answer varies from run to run, and a bad one produces a
 * bad drawing however well it is built. These checks are cheap and catch the common
 * failures; the pipeline asks again when they find something.
 */
import type { Scene } from './answers'
import type { ShapeMap } from './shapeMap'

export interface SceneCheck {
  /** What looks wrong, in words that can be shown to a user or sent back to the model. */
  problems: string[]
}

/** Shapes smaller than this are too small to have been numbered, so are not expected in the answer. */
const NUMBERED_FROM = 30

export function checkScene(map: ShapeMap, scene: Scene): SceneCheck {
  const problems: string[] = []
  const artwork = map.shapes.filter((s) => s.role === 'artwork' && s.area > 0)
  const total = artwork.reduce((sum, s) => sum + s.area, 0)
  if (total === 0) return { problems }
  const fills = scene.elements.filter((e) => e.role === 'fill')

  // 1. Shapes left out. A few small ones follow their neighbours; a large one missing is an object missing.
  const used = new Set(scene.elements.flatMap((e) => e.shapes))
  const missing = artwork.filter((s) => s.area >= NUMBERED_FROM && !used.has(s.index)).sort((a, b) => b.area - a.area)
  const missingArea = missing.reduce((sum, s) => sum + s.area, 0)
  if (missingArea > 0.03 * total) {
    problems.push(`Shapes covering ${Math.round((100 * missingArea) / total)}% of the drawing are in no element: ${missing.slice(0, 12).map((s) => s.index).join(', ')}${missing.length > 12 ? ', …' : ''}.`)
  }

  // 2. One object, one base colour. A fill holding large shapes of clearly different colours is
  //    two objects run together (black trousers listed in a blue coat).
  const distance = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b)
  for (const fill of fills) {
    const shapes = fill.shapes.map((n) => map.shapes[n]).filter((s) => s && s.area > 0)
    if (shapes.length < 2) continue
    const area = shapes.reduce((sum, s) => sum + s.area, 0)
    const main = shapes.reduce((a, b) => (b.area > a.area ? b : a))
    const odd = shapes.filter((s) => s !== main && s.area >= 0.1 * area && distance(s.color, main.color) > 90)
    if (odd.length) problems.push(`${fill.name} mixes clearly different colours (shape ${main.index} against ${odd.map((s) => s.index).join(', ')}); these look like separate objects.`)
  }

  // 3. A line or outline is thin. Twice a shape's area over its edge length is about its width.
  const diagonal = Math.hypot(map.width, map.height)
  for (const element of scene.elements) {
    if (element.role !== 'line' && element.role !== 'outline') continue
    for (const n of element.shapes) {
      const s = map.shapes[n]
      if (!s || s.area < 0.005 * total) continue
      const edge = s.neighbours.reduce((sum, [, length]) => sum + length, 0)
      const width = edge ? (2 * s.area) / edge : 0
      if (width > Math.max(10, 0.02 * diagonal)) problems.push(`Shape ${n} is listed in ${element.name} as a ${element.role}, but it is a broad area about ${Math.round(width)} pixels across, not a line.`)
    }
  }

  // 4. "Hides" pairs that contradict each other, directly or round a loop.
  const above = new Map<string, Set<string>>()
  for (const [front, back] of scene.hides) above.set(front, (above.get(front) ?? new Set()).add(back))
  const state = new Map<string, 'open' | 'done'>()
  let loop: string | null = null
  const visit = (name: string) => {
    if (loop || state.get(name) === 'done') return
    if (state.get(name) === 'open') {
      loop = name
      return
    }
    state.set(name, 'open')
    for (const next of above.get(name) ?? []) visit(next)
    state.set(name, 'done')
  }
  for (const name of above.keys()) visit(name)
  if (loop) problems.push(`The "hides" pairs go round in a circle through ${loop}: an object cannot be both in front of and behind another.`)

  // 5. A drawing of many shapes described as a single object.
  if (fills.length < 2 && artwork.length > 10) problems.push('Only one object is described, for a drawing of many shapes.')

  return { problems }
}
