import { describe, expect, it } from 'vitest'
import { buildRebuild, checkScene, elementsOf, fixesFromNote, rebuild, rebuildWithFixes, shapeMapFromIds, type Ask, type Question, type RasterImage, type RebuildElement, type Scene, type VectorDocument } from '../../src/engine'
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

describe('checking a description before building', () => {
  const problems = (change: (s: Scene) => Scene) => checkScene(map(), change(structuredClone(scene))).problems

  it('passes a sound description', () => {
    expect(checkScene(map(), scene).problems).toEqual([])
  })

  it('notices a large shape left out, objects of different colours run together, and a broad area called a line', () => {
    const left = problems((s) => ({ ...s, elements: s.elements.filter((e) => e.name !== 'square_fill'), hides: [] }))
    expect(left).toHaveLength(1)
    expect(left[0]).toMatch(/in no element: 3\./)

    const mixed = problems((s) => ({ elements: [{ ...s.elements[1], shapes: [1, 3] }, s.elements[2]], hides: [] }))
    expect(mixed.some((p) => /disc_fill mixes clearly different colours \(shape 1 against 3\)/.test(p))).toBe(true)

    const broad = problems((s) => ({ elements: [{ ...s.elements[1], shapes: [1] }, { ...s.elements[2], shapes: [2, 3] }], hides: [] }))
    expect(broad.some((p) => /Shape 3 is listed in disc_outline as a outline, but it is a broad area/.test(p))).toBe(true)
    // The ring itself, four pixels wide, is accepted as an outline.
    expect(broad.some((p) => p.startsWith('Shape 2 '))).toBe(false)
  })

  it('notices "hides" pairs that go round in a circle, and a many-shaped drawing called one object', () => {
    expect(problems((s) => ({ ...s, hides: [['square_fill', 'disc_fill'], ['disc_fill', 'square_fill']] }))[0]).toMatch(/round in a circle/)
    const many = shapeMapFromIds(ids.slice().map((v, p) => (v === 0 ? 4 + (p % 12) : v)), W, H, ['background', 'artwork', 'artwork', 'artwork', ...Array.from({ length: 12 }, () => 'artwork' as const)], image)
    const one: Scene = { elements: [{ name: 'all_fill', role: 'fill', of: null, group: 'main', shapes: many.shapes.map((s) => s.index).filter((n) => n > 0) }], hides: [] }
    expect(checkScene(many, one).problems.some((p) => /Only one object/.test(p))).toBe(true)
  })
})

describe('a rebuild that copes with a poor answer', () => {
  const loop = (points: [number, number][]) => ({ start: { x: points[0][0], y: points[0][1] }, segs: points.slice(1).concat([points[0]]).map(([x, y]) => ({ t: 'L' as const, x, y })) })
  const circle = (r: number) => loop(Array.from({ length: 48 }, (_, k) => [55 + r * Math.cos((k * Math.PI) / 24), 50 + r * Math.sin((k * Math.PI) / 24)] as [number, number]))
  const shape = (id: string, sp: ReturnType<typeof loop>, role: 'artwork' | 'background' = 'artwork') => ({ id, fill: { kind: 'flat' as const, color: { r: 0, g: 0, b: 0, a: 1 } }, subpaths: [sp], role, visible: true, approximated: false, fitError: { max: 0, rms: 0 } })
  const traced: VectorDocument = { width: W, height: H, gradients: [], shapes: [shape('bg', loop([[0, 0], [W, 0], [W, H], [0, H]]), 'background'), shape('ring', circle(30)), shape('disc', circle(26)), shape('square', loop([[70, 30], [105, 30], [105, 70], [70, 70]]))] }
  const good = JSON.stringify({ elements: [{ name: 'disc_fill', role: 'fill', of: null, group: 'back', shapes: [2] }, { name: 'disc_outline', role: 'outline', of: 'disc_fill', group: 'back', shapes: [1] }, { name: 'square_fill', role: 'fill', of: null, group: 'front', shapes: [3] }], hides: [['square_fill', 'disc_fill']] })
  // The square run into the disc as one object: wrong, and caught by the colour check.
  const poor = JSON.stringify({ elements: [{ name: 'disc_fill', role: 'fill', of: null, group: 'back', shapes: [2, 3] }, { name: 'disc_outline', role: 'outline', of: 'disc_fill', group: 'back', shapes: [1] }], hides: [] })

  it('asks for the description again when the first one fails its checks, saying what was wrong', async () => {
    const asked: Question[] = []
    const ask: Ask = async (q) => {
      asked.push(q)
      return q.key === 'scene' ? poor : q.key === 'scene-again' ? good : q.step === 'lines' ? '{"lines":[]}' : '{"shapes":[]}'
    }
    const result = await rebuild(image, traced, ask, { review: false })
    expect(asked.map((q) => q.key)).toEqual(['scene', 'scene-again', 'lines', 'forms'])
    expect(asked[1].text).toContain('An earlier answer to this had the problems below')
    expect(asked[1].text).toContain('disc_fill mixes clearly different colours')
    expect(elementsOf(result.doc).map((e) => e.id)).toEqual(['disc_fill', 'disc_outline', 'square_fill'])
    expect(result.notes.some((n) => n.includes('the second description passed'))).toBe(true)
    // Every answer is kept for looking at afterwards.
    expect(result.replies.map((r) => r.key)).toEqual(['scene', 'scene-again', 'lines', 'forms'])
    expect(result.replies[0].text).toBe(poor)
  })

  it('keeps the first description when the second is no better', async () => {
    const ask: Ask = async (q) => (q.step === 'scene' ? poor : q.step === 'lines' ? '{"lines":[]}' : '{"shapes":[]}')
    const result = await rebuild(image, traced, ask, { review: false })
    expect(result.notes.some((n) => n.includes('no better, so the first was kept'))).toBe(true)
    expect(elementsOf(result.doc).map((e) => e.id)).toContain('disc_fill')
  })

  it('tries as many times as asked and keeps the drawing closest to the picture', async () => {
    const ask: Ask = async (q) => (q.step === 'scene' ? (q.key.startsWith('try1-') ? poor : good) : q.step === 'lines' ? '{"lines":[]}' : '{"shapes":[]}')
    const once = await rebuild(image, traced, async (q) => (q.step === 'scene' ? poor : q.step === 'lines' ? '{"lines":[]}' : '{"shapes":[]}'), { review: false })
    const twice = await rebuild(image, traced, ask, { review: false, attempts: 2 })
    expect(twice.difference).toBeLessThan(once.difference)
    expect(elementsOf(twice.doc).map((e) => e.id)).toContain('square_fill')
    expect(twice.replies.map((r) => r.key).filter((k) => k.endsWith('scene'))).toEqual(['try1-scene', 'try2-scene'])
    expect(twice.notes.some((n) => /Attempt 2 differs from the picture by .* kept the new one/.test(n))).toBe(true)
  })

  it('drops a review\'s changes when they move the drawing away from the picture', async () => {
    const ask: Ask = async (q) => {
      if (q.step === 'scene') return good
      if (q.step === 'review') return '{"fixes":[{"element":"square_fill","fix":"delete","other":null,"note":"Not in the original."}]}'
      return q.step === 'lines' ? '{"lines":[]}' : '{"shapes":[]}'
    }
    const result = await rebuild(image, traced, ask)
    expect(elementsOf(result.doc).map((e) => e.id)).toContain('square_fill')
    expect(result.notes.some((n) => n.includes('moved the drawing away from the picture'))).toBe(true)
    expect(result.fixes[0].fix).toBe('cannot_fix')
    expect(result.fixes[0].note).toMatch(/made the drawing worse/)
  })
})

describe('corrections from the user', () => {
  const loop = (points: [number, number][]) => ({ start: { x: points[0][0], y: points[0][1] }, segs: points.slice(1).concat([points[0]]).map(([x, y]) => ({ t: 'L' as const, x, y })) })
  const circle = (r: number) => loop(Array.from({ length: 48 }, (_, k) => [55 + r * Math.cos((k * Math.PI) / 24), 50 + r * Math.sin((k * Math.PI) / 24)] as [number, number]))
  const shape = (id: string, sp: ReturnType<typeof loop>, role: 'artwork' | 'background' = 'artwork') => ({ id, fill: { kind: 'flat' as const, color: { r: 0, g: 0, b: 0, a: 1 } }, subpaths: [sp], role, visible: true, approximated: false, fitError: { max: 0, rms: 0 } })
  const traced: VectorDocument = { width: W, height: H, gradients: [], shapes: [shape('bg', loop([[0, 0], [W, 0], [W, H], [0, H]]), 'background'), shape('ring', circle(30)), shape('disc', circle(26)), shape('square', loop([[70, 30], [105, 30], [105, 70], [70, 70]]))] }
  const answers = {
    scene: { elements: [{ name: 'disc_fill', role: 'fill' as const, of: null, group: 'back', shapes: [2] }, { name: 'disc_outline', role: 'outline' as const, of: 'disc_fill', group: 'back', shapes: [1] }, { name: 'square_fill', role: 'fill' as const, of: null, group: 'front', shapes: [3] }], hides: [['square_fill', 'disc_fill']] as [string, string][] },
    lines: [],
    forms: new Map(),
  }

  it('builds again from the answers already given, with the corrections applied and no questions asked', () => {
    const steps: string[] = []
    const plain = rebuildWithFixes(image, traced, answers, [], (s) => steps.push(s))
    expect(steps).toEqual(['shapes', 'build', 'fit'])
    expect(elementsOf(plain.doc).map((e) => e.id)).toEqual(['disc_fill', 'disc_outline', 'square_fill'])
    expect(elementsOf(plain.doc)[0].geometry.kind).toBe('path')

    const corrected = rebuildWithFixes(image, traced, answers, [
      { element: 'disc_fill', fix: 'ellipse', other: null, note: '' },
      { element: 'disc_outline', fix: 'delete', other: null, note: '' },
    ])
    expect(elementsOf(corrected.doc).map((e) => e.id)).toEqual(['disc_fill', 'square_fill'])
    expect(elementsOf(corrected.doc)[0].geometry.kind).toBe('ellipse')
    expect(corrected.difference).toBeGreaterThan(0)
  })

  it('can drop a part the builder made itself, which is in no description', () => {
    const made = buildRebuild({ map: map(), scene, fixes: [{ element: 'disc_outline', fix: 'delete', other: null, note: '' }, { element: 'no_such_part', fix: 'delete', other: null, note: '' }] })
    expect(elementsOf(made.doc).map((e) => e.id)).toEqual(['disc_fill', 'square_fill'])
  })

  it('has Claude turn a note into corrections, naming only parts that exist', async () => {
    const doc = rebuildWithFixes(image, traced, answers, []).doc
    const asked: Question[] = []
    const ask: Ask = async (q) => {
      asked.push(q)
      return '{"fixes":[{"element":"disc_outline","fix":"thinner","other":null,"note":"Makes the ring finer."},{"element":"moon_fill","fix":"delete","other":null,"note":"No such part."}]}'
    }
    const { value, problems } = await fixesFromNote(image, doc, 'The ring round the disc is "too heavy".', ask)
    expect(asked).toHaveLength(1)
    expect(asked[0].step).toBe('feedback')
    expect(asked[0].pictures).toHaveLength(1)
    expect(asked[0].text).toContain("The ring round the disc is 'too heavy'.")
    expect(asked[0].text).toContain('disc_outline [back] stroke')
    expect(value).toEqual([{ element: 'disc_outline', fix: 'thinner', other: null, note: 'Makes the ring finer.' }])
    expect(problems).toHaveLength(1)
  })
})

