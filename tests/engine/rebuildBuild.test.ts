import { describe, expect, it } from 'vitest'
import { buildRebuild, elementsOf, rebuild, shapeMapFromIds, type Ask, type RasterImage, type RebuildElement, type Scene, type VectorDocument } from '../../src/engine'
import { area } from '../../src/engine/rebuild/masks'
import { fillMask } from '../../src/engine/rebuild/raster'

// A red disc with a dark ring round it, and a blue square in front covering its right side.
const W = 120
const H = 100
const shapeAt = (x: number, y: number) => {
  if (x >= 70 && x < 105 && y >= 30 && y < 70) return 3
  const r = Math.hypot(x + 0.5 - 55, y + 0.5 - 50)
  return r <= 26 ? 1 : r <= 30 ? 2 : 0
}
const COLORS = [[255, 255, 255], [220, 40, 40], [60, 20, 20], [40, 80, 200]]
const ids = new Int32Array(W * H)
const data = new Uint8ClampedArray(W * H * 4)
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const id = shapeAt(x, y)
    ids[y * W + x] = id
    data.set([...COLORS[id], 255], (y * W + x) * 4)
  }
}
const image: RasterImage = { width: W, height: H, data }
const map = () => shapeMapFromIds(ids.slice(), W, H, ['background', 'artwork', 'artwork', 'artwork'], image)
const scene: Scene = {
  elements: [
    { name: 'square_fill', role: 'fill', of: null, group: 'front', shapes: [3] },
    { name: 'disc_fill', role: 'fill', of: null, group: 'back', shapes: [1] },
    { name: 'disc_outline', role: 'outline', of: 'disc_fill', group: 'back', shapes: [2] },
  ],
  hides: [['square_fill', 'disc_fill']],
}
const covered = (element: RebuildElement) => {
  if (element.geometry.kind !== 'path') throw new Error('expected a path')
  const out = new Uint8Array(W * H)
  fillMask(element.geometry.subpaths, { x: 0, y: 0, width: W, height: H, scale: 1 }, out)
  return area(out)
}

describe('building from a description', () => {
  it('stacks by what hides what, whatever order the objects were listed in', () => {
    const { doc } = buildRebuild({ map: map(), scene })
    expect(doc.groups.map((g) => g.id)).toEqual(['back', 'front'])
    expect(elementsOf(doc).map((e) => e.id)).toEqual(['disc_fill', 'disc_outline', 'square_fill'])
  })

  it('draws a hidden object whole and puts its outline as a stroke on the same path', () => {
    const { doc } = buildRebuild({ map: map(), scene })
    const [disc, outline, square] = elementsOf(doc)
    // The path runs along the middle of the ring, and continues under the square as far as
    // the hull of the visible part reaches: more than what shows, less than the whole disc.
    let showing = 0
    for (let p = 0; p < W * H; p++) showing += ids[p] === 1 ? 1 : ids[p] === 2 ? 0.5 : 0
    expect(covered(disc)).toBeGreaterThan(showing + 50)
    expect(covered(disc)).toBeLessThan(1.05 * Math.PI * 28 * 28)
    expect(outline.shares).toBe('disc_fill')
    expect(outline.geometry).toEqual(disc.geometry)
    expect(outline.stroke!.width).toBeGreaterThan(3)
    expect(outline.stroke!.width).toBeLessThan(5.5)
    expect(outline.of).toBe('disc_fill')
    expect(Math.abs(covered(square) - 35 * 40)).toBeLessThan(60)
    expect(Math.round(square.color.b)).toBe(200)
    // A disc needs few anchors.
    if (disc.geometry.kind === 'path') expect(disc.geometry.subpaths[0].segs.length).toBeLessThanOrEqual(8)
  })

  it('applies review fixes: an object folded into another, and one deleted', () => {
    const folded = buildRebuild({ map: map(), scene, fixes: [{ element: 'square_fill', fix: 'part_of', other: 'disc_fill', note: '' }] })
    const ids = elementsOf(folded.doc).map((e) => e.id)
    expect(ids[0]).toBe('disc_fill')
    expect(ids).toContain('square_fill')
    expect(elementsOf(folded.doc).find((e) => e.id === 'square_fill')!.role).toBe('shadow')
    expect(folded.doc.groups).toHaveLength(1)

    const withShade: Scene = { ...scene, elements: [...scene.elements.slice(0, 2), { name: 'disc_shadow', role: 'shadow', of: 'disc_fill', group: 'back', shapes: [2] }] }
    const deleted = buildRebuild({ map: map(), scene: withShade, fixes: [{ element: 'disc_shadow', fix: 'delete', other: null, note: '' }] })
    expect(elementsOf(deleted.doc).map((e) => e.id)).toEqual(['disc_fill', 'square_fill'])
    // The deleted element's pixels went back to its object, so the disc is still whole.
    expect(covered(elementsOf(deleted.doc)[0])).toBeGreaterThan(0.9 * Math.PI * 30 * 30)
  })
})

describe('the whole rebuild', () => {
  // The same picture as a traced document: three plain shapes over a background.
  const loop = (points: [number, number][]) => ({ start: { x: points[0][0], y: points[0][1] }, segs: points.slice(1).concat([points[0]]).map(([x, y]) => ({ t: 'L' as const, x, y })) })
  const circle = (r: number) => loop(Array.from({ length: 48 }, (_, k) => [55 + r * Math.cos((k * Math.PI) / 24), 50 + r * Math.sin((k * Math.PI) / 24)] as [number, number]))
  const shape = (id: string, sp: ReturnType<typeof loop>, role: 'artwork' | 'background' = 'artwork') => ({ id, fill: { kind: 'flat' as const, color: { r: 0, g: 0, b: 0, a: 1 } }, subpaths: [sp], role, visible: true, approximated: false, fitError: { max: 0, rms: 0 } })
  const traced: VectorDocument = { width: W, height: H, gradients: [], shapes: [shape('bg', loop([[0, 0], [W, 0], [W, H], [0, H]]), 'background'), shape('ring', circle(30)), shape('disc', circle(26)), shape('square', loop([[70, 30], [105, 30], [105, 70], [70, 70]]))] }
  const replies: Record<string, string> = {
    scene: JSON.stringify({ elements: [{ name: 'disc_fill', role: 'fill', of: null, group: 'back', shapes: [2] }, { name: 'disc_outline', role: 'outline', of: 'disc_fill', group: 'back', shapes: [1] }, { name: 'square_fill', role: 'fill', of: null, group: 'front', shapes: [3] }], hides: [['square_fill', 'disc_fill']] }),
    lines: '{"lines":[]}',
    forms: '{"shapes":[{"name":"disc_fill","form":"ellipse"}]}',
    review: '{"fixes":[{"element":"square_fill","fix":"cannot_fix","other":null,"note":"fine"}]}',
  }

  it('asks its four questions in order and returns a fitted, reviewed drawing', async () => {
    const asked: string[] = []
    const steps: string[] = []
    const ask: Ask = async (q) => {
      asked.push(`${q.step}:${q.pictures.length}`)
      return replies[q.step]
    }
    const result = await rebuild(image, traced, ask, { onStep: (s) => steps.push(s) })
    // One crop: original plus numbered map for the first two, the original alone for forms, one side-by-side for review.
    expect(asked).toEqual(['scene:2', 'lines:2', 'forms:1', 'review:1'])
    expect(steps).toEqual(['shapes', 'scene', 'lines', 'forms', 'build', 'fit', 'review'])
    const [disc, outline, square] = elementsOf(result.doc)
    expect([disc.id, outline.id, square.id]).toEqual(['disc_fill', 'disc_outline', 'square_fill'])
    expect(disc.geometry.kind).toBe('ellipse')
    expect(outline.geometry).toEqual(disc.geometry)
    if (disc.geometry.kind === 'ellipse') {
      expect(Math.hypot(disc.geometry.cx - 55, disc.geometry.cy - 50)).toBeLessThan(1.5)
      expect(Math.abs(disc.geometry.rx - 28)).toBeLessThan(2)
    }
    expect(result.fixes).toHaveLength(1)
    expect(result.fit.differenceAfter).toBeLessThanOrEqual(result.fit.differenceBefore)
  })

  it('carries on when a later question fails, and rebuilds again when the review asks for a change', async () => {
    const steps: string[] = []
    const ask: Ask = async (q) => {
      if (q.step === 'lines') throw new Error('rate limited')
      if (q.step === 'forms') return 'no json here'
      if (q.step === 'review') return '{"fixes":[{"element":"disc_fill","fix":"ellipse","other":null,"note":"round"}]}'
      return replies[q.step]
    }
    const result = await rebuild(image, traced, ask, { onStep: (s) => steps.push(s) })
    expect(steps).toEqual(['shapes', 'scene', 'lines', 'forms', 'build', 'fit', 'review', 'apply', 'build', 'fit'])
    expect(result.notes.some((n) => n.includes('Line details skipped: rate limited'))).toBe(true)
    expect(result.notes.some((n) => n.includes('Expected forms skipped'))).toBe(true)
    expect(elementsOf(result.doc)[0].geometry.kind).toBe('ellipse')
  })

  it('fails when the first question cannot be answered', async () => {
    await expect(rebuild(image, traced, async () => 'sorry', { review: false })).rejects.toThrow(/no JSON object/)
  })
})
