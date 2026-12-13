import { describe, expect, it } from 'vitest'
import { buildShapeMap, describeShapes, extractJson, formsPrompt, linesPrompt, parseFixes, parseForms, parseLines, parseScene, reviewPrompt, scenePrompt, type RasterImage, type Subpath, type VectorDocument } from '../../src/engine'

const scene = (extra = '') =>
  `Here you go:\n\`\`\`json\n{"elements":[
    {"name":"face_fill","role":"fill","of":null,"group":"head","shapes":[1,2]},
    {"name":"face_outline","role":"outline","of":"face_fill","group":"body","shapes":[3]},
    {"name":"sole_fill","role":"fill","of":null,"group":"legs","shapes":[4]},
    {"name":"strap_fill","role":"fill","of":null,"group":"legs","shapes":[4]},
    {"name":"mouth","role":"line","of":"nobody_fill","group":"head","shapes":[5,99,2]}${extra}
  ],"hides":[["strap_fill","sole_fill"],["face_fill","ghost_fill"],["face_fill","face_fill"]]}\n\`\`\``

describe('reading answers', () => {
  it('finds the JSON object inside a fence and surrounding prose', () => {
    expect(extractJson('Sure. ```json\n{"a":1}\n``` Done.')).toEqual({ a: 1 })
    expect(() => extractJson('no object here')).toThrow(/no JSON object/)
    expect(() => extractJson('{"a": }')).toThrow(/could not be read/)
  })

  it('keeps usable scene entries and reports the rest', () => {
    const { value, problems } = parseScene(scene(), 10)
    expect(value.elements.map((e) => e.name)).toEqual(['face_fill', 'face_outline', 'sole_fill', 'strap_fill', 'mouth'])
    // A shape may sit in two fills; elsewhere the first element keeps it, and out-of-range numbers go.
    expect(value.elements[3].shapes).toEqual([4])
    expect(value.elements[4].shapes).toEqual([5])
    // An element takes its fill's group; one naming no known fill stands alone.
    expect(value.elements[1].group).toBe('head')
    expect(value.elements[4].of).toBeNull()
    expect(value.hides).toEqual([['strap_fill', 'sole_fill']])
    expect(problems.some((p) => p.includes('mouth names no known fill'))).toBe(true)
    expect(problems.some((p) => p.includes('Shape 2 is in face_fill and mouth'))).toBe(true)
    expect(problems.filter((p) => p.includes('"hides" pair'))).toHaveLength(2)
  })

  it('drops duplicate names and unknown roles, and refuses a scene with no objects', () => {
    const { value, problems } = parseScene(scene(',{"name":"face_fill","role":"fill","shapes":[6]},{"name":"x","role":"glow","shapes":[7]}'), 10)
    expect(value.elements).toHaveLength(5)
    expect(problems.some((p) => p.includes('second element named face_fill'))).toBe(true)
    expect(() => parseScene('{"elements":[{"name":"a","role":"line","shapes":[1]}],"hides":[]}', 10)).toThrow(/no objects/)
  })

  it('reads lines, forms and fixes, dropping what does not refer to the scene', () => {
    const s = parseScene(scene(), 10).value
    const lines = parseLines('{"lines":[{"name":"toe_line","of":"sole_fill","kind":"separation","count":3.2,"shapes":[4,5]},{"name":"bad","of":"nope_fill","kind":"seam","count":1,"shapes":[]},{"name":"worse","of":"sole_fill","kind":"squiggle","count":1,"shapes":[]}]}', s, 10)
    expect(lines.value).toEqual([{ name: 'toe_line', of: 'sole_fill', kind: 'separation', count: 3, shapes: [4, 5] }])
    expect(lines.problems).toHaveLength(2)

    const forms = parseForms('{"shapes":[{"name":"face_fill","form":"smooth"},{"name":"sole_fill","form":"blob"}]}')
    expect([...forms.value]).toEqual([['face_fill', 'smooth']])
    expect(forms.problems).toHaveLength(1)

    const known = new Set(['face_fill', 'ear_fill', 'mouth'])
    const fixes = parseFixes('{"fixes":[{"element":"ear_fill","fix":"part_of","other":"face_fill","note":"runs into the face"},{"element":"ear_fill","fix":"part_of","other":null},{"element":"mouth","fix":"thinner","other":"face_fill"},{"element":"nose","fix":"delete"}]}', known)
    expect(fixes.value).toEqual([
      { element: 'ear_fill', fix: 'part_of', other: 'face_fill', note: 'runs into the face' },
      { element: 'mouth', fix: 'thinner', other: null, note: '' },
    ])
    expect(fixes.problems).toHaveLength(2)
  })
})

describe('prompts', () => {
  const s = parseScene(scene(), 10).value

  it('word the pictures by how many crops there are and carry the table and names', () => {
    expect(scenePrompt('1 #ff0000 50 3,4', 1)).toContain('Image 1 is a drawing. Image 2 is the same drawing after')
    const three = scenePrompt('1 #ff0000 50 3,4', 3)
    expect(three).toContain('Images 1 to 3 are parts of one drawing. Images 4 to 6 are the same parts after')
    expect(three).toContain('\n1 #ff0000 50 3,4\n')
    expect(linesPrompt(s, 2)).toContain('face_outline (outline of face_fill): shapes 3')
    expect(linesPrompt(s, 2)).not.toContain('sole_fill (')
    expect(formsPrompt(s, 1)).toContain('face_fill (fill)')
    expect(reviewPrompt('face_fill [head] filled path', 2)).toContain('Each of the 2 images shows part of a drawing twice')
  })
})

describe('numbered pictures', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number): Subpath => ({ start: { x: x0, y: y0 }, segs: [{ t: 'L', x: x1, y: y0 }, { t: 'L', x: x1, y: y1 }, { t: 'L', x: x0, y: y1 }, { t: 'L', x: x0, y: y0 }] })
  const shape = (id: string, sp: Subpath, role: 'artwork' | 'background' = 'artwork') => ({ id, fill: { kind: 'flat' as const, color: { r: 0, g: 0, b: 0, a: 1 } }, subpaths: [sp], role, visible: true, approximated: false, fitError: { max: 0, rms: 0 } })
  const doc: VectorDocument = { width: 80, height: 60, gradients: [], shapes: [shape('bg', rect(0, 0, 80, 60), 'background'), shape('a', rect(20, 15, 45, 45)), shape('b', rect(45, 15, 60, 45)), shape('speck', rect(30, 47, 33, 50))] }
  const data = new Uint8ClampedArray(80 * 60 * 4)
  for (let p = 0; p < 80 * 60; p++) data.set((p % 80) < 45 ? [200, 40, 40, 255] : [40, 40, 200, 255], p * 4)
  const image: RasterImage = { width: 80, height: 60, data }

  it('shows the artwork enlarged, numbers shapes large enough to carry a number, and tables them', () => {
    const d = describeShapes(buildShapeMap(doc, image), image)
    expect(d.numbered).toEqual([1, 2])
    expect(d.table.split('\n')).toHaveLength(2)
    expect(d.table).toMatch(/^1 #c82828 750 \d+,\d+\n2 #2828c8 450 \d+,\d+$/)
    expect(d.sources).toHaveLength(1)
    expect(d.maps).toHaveLength(1)
    // Artwork spans 40 by 35 pixels with 12 of margin, cut off at the picture's lower edge,
    // enlarged four times (the original twice).
    expect([d.maps[0].width, d.maps[0].height]).toEqual([(40 + 24) * 4, (35 + 12 + 10) * 4])
    expect([d.sources[0].width, d.sources[0].height]).toEqual([(40 + 24) * 2, (35 + 12 + 10) * 2])
    // The map holds shape colours, magenta edges, and black digits on white plates.
    const m = d.maps[0]
    let magenta = 0
    let black = 0
    for (let p = 0; p < m.width * m.height; p++) {
      const [r, g, b] = [m.data[p * 4], m.data[p * 4 + 1], m.data[p * 4 + 2]]
      if (r === 255 && g === 0 && b === 255) magenta++
      if (r === 0 && g === 0 && b === 0) black++
    }
    expect(magenta).toBeGreaterThan(200)
    expect(black).toBeGreaterThan(20)
  })

  it('cuts a large picture into several crops', () => {
    const d = describeShapes(buildShapeMap(doc, image), image, { maxSide: 150 })
    expect(d.maps.length).toBe(4)
    expect(d.sources.length).toBe(4)
    for (const m of d.maps) expect(Math.max(m.width, m.height)).toBeLessThanOrEqual(150 + 2 * 14 * 4)
  })
})
