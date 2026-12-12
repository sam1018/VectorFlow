import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, serializeSvg, vectorize, type RasterImage, type VectorDocument } from '../../src/engine'
import { fitFills, regionNoise } from '../../src/engine/stages/fills'
import { segment, type Segmentation } from '../../src/engine/stages/segment'
import { splitUnfitRegions } from '../../src/engine/stages/split'

type Rgb = [number, number, number]

function paint(width: number, height: number, colorAt: (x: number, y: number) => Rgb): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([...colorAt(x + 0.5, y + 0.5), 255], (y * width + x) * 4)
  }
  return { width, height, data }
}

/** One region covering the whole image. */
function single(image: RasterImage): Segmentation {
  return {
    width: image.width,
    height: image.height,
    labels: new Int32Array(image.width * image.height),
    regions: [{ id: 0, area: image.width * image.height, mean: [0.5, 0.5, 0.5, 1], color: { r: 128, g: 128, b: 128, a: 1 }, transparent: false }],
  }
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * Math.min(1, Math.max(0, t))) as Rgb
const RED: Rgb = [230, 40, 40]
const BLUE: Rgb = [30, 60, 220]
const GOLD: Rgb = [250, 200, 60]

/** Deterministic noise in the range -amplitude to +amplitude. */
function noiseSource(amplitude: number, seed = 5) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return ((s >>> 16) / 65535 - 0.5) * 2 * amplitude
  }
}

describe('fitFills', () => {
  it('keeps a flat region flat', () => {
    const image = paint(80, 80, () => RED)
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.kind).toBe('flat')
    expect(fill.approximated).toBe(false)
  })

  it('keeps a noisy flat region flat instead of inventing a gradient', () => {
    const noise = noiseSource(10)
    const image = paint(80, 80, () => RED.map((v) => v + noise()) as Rgb)
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.kind).toBe('flat')
    expect(fill.approximated).toBe(false)
  })

  it('recovers the direction and end colours of a linear gradient', () => {
    // 30 degrees from the x axis, red to blue across the image.
    const angle = Math.PI / 6
    const length = 120 * Math.cos(angle) + 90 * Math.sin(angle)
    const image = paint(120, 90, (x, y) => mix(RED, BLUE, (x * Math.cos(angle) + y * Math.sin(angle)) / length))
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.kind).toBe('linear')
    if (fill.kind !== 'linear') return
    const found = (Math.atan2(fill.y2 - fill.y1, fill.x2 - fill.x1) * 180) / Math.PI
    expect(Math.abs(found - 30)).toBeLessThan(1)
    expect(fill.stops).toHaveLength(2)
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(fill.stops[0].color[k] - RED[k])).toBeLessThan(3)
      expect(Math.abs(fill.stops[1].color[k] - BLUE[k])).toBeLessThan(3)
    }
    expect(fill.residual).toBeLessThan(1.5)
  })

  it('places a middle stop where a three-colour gradient turns', () => {
    const image = paint(160, 60, (x) => (x < 64 ? mix(RED, GOLD, x / 64) : mix(GOLD, BLUE, (x - 64) / 96)))
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.kind).toBe('linear')
    if (fill.kind !== 'linear') return
    expect(fill.stops).toHaveLength(3)
    expect(fill.stops[1].offset).toBeCloseTo(0.4, 1)
    for (let k = 0; k < 3; k++) expect(Math.abs(fill.stops[1].color[k] - GOLD[k])).toBeLessThan(6)
  })

  it('respects the limit on the number of stops', () => {
    const image = paint(160, 60, (x) => (x < 64 ? mix(RED, GOLD, x / 64) : mix(GOLD, BLUE, (x - 64) / 96)))
    const [fill] = fitFills(image, single(image), { ...DEFAULT_PARAMS, gradientComplexity: 2, gradientSensitivity: 1000 })
    expect(fill.kind).toBe('linear')
    if (fill.kind === 'linear') expect(fill.stops).toHaveLength(2)
  })

  it('finds the centre of a radial gradient that is off-centre in its region', () => {
    const image = paint(120, 120, (x, y) => mix(GOLD, BLUE, Math.hypot(x - 70, y - 50) / 90))
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.kind).toBe('radial')
    if (fill.kind !== 'radial') return
    expect(Math.abs(fill.cx - 70)).toBeLessThan(1)
    expect(Math.abs(fill.cy - 50)).toBeLessThan(1)
    for (let k = 0; k < 3; k++) expect(Math.abs(fill.stops[0].color[k] - GOLD[k])).toBeLessThan(4)
  })

  it('still finds a gradient under noise, by allowing for the noise', () => {
    const noise = noiseSource(8)
    const image = paint(120, 90, (x) => mix(RED, BLUE, x / 120).map((v) => v + noise()) as Rgb)
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.kind).toBe('linear')
    if (fill.kind === 'linear') expect(fill.stops).toHaveLength(2)
  })

  it('uses only flat fills when gradients are turned off', () => {
    const image = paint(120, 90, (x) => mix(RED, BLUE, x / 120))
    const [fill] = fitFills(image, single(image), { ...DEFAULT_PARAMS, gradientSensitivity: 0 })
    expect(fill.kind).toBe('flat')
  })

  it('flags a region that neither a flat colour nor one gradient describes', () => {
    // Left half shades top to bottom, right half the other way.
    const image = paint(120, 90, (x, y) => (x < 60 ? mix(RED, GOLD, y / 90) : mix(GOLD, RED, y / 90)))
    const [fill] = fitFills(image, single(image), DEFAULT_PARAMS)
    expect(fill.approximated).toBe(true)
  })
})

describe('regionNoise', () => {
  it('is zero for clean flat colour and clean gradients, and tracks added noise', () => {
    const interior = (image: RasterImage) => {
      const pixels: number[] = []
      for (let y = 1; y + 1 < image.height; y++) for (let x = 1; x + 1 < image.width; x++) pixels.push(y * image.width + x)
      return pixels
    }
    const flat = paint(60, 60, () => RED)
    // A slope of whole levels per pixel, so that rounding to 8 bits adds nothing.
    const ramp = paint(60, 60, (x) => [Math.floor(x) * 4, 100, 100])
    const noise = noiseSource(6)
    const noisy = paint(60, 60, () => RED.map((v) => v + noise()) as Rgb)
    expect(regionNoise(flat.data, 60, interior(flat))).toBe(0)
    expect(regionNoise(ramp.data, 60, interior(ramp))).toBe(0)
    const measured = regionNoise(noisy.data, 60, interior(noisy))
    expect(measured).toBeGreaterThan(3)
    expect(measured).toBeLessThan(9)
  })
})

describe('splitUnfitRegions', () => {
  it('separates two shaded shapes whose colours meet along their boundary', () => {
    // Opposite vertical gradients side by side: identical colour halfway down, so
    // segmentation by colour similarity joins them through that point.
    const image = paint(120, 90, (x, y) => (x < 60 ? mix(RED, GOLD, y / 90) : mix(GOLD, RED, y / 90)))
    const seg = segment(image, DEFAULT_PARAMS)
    expect(seg.regions).toHaveLength(1)

    let fills = fitFills(image, seg, DEFAULT_PARAMS)
    const changed = splitUnfitRegions(image, seg, fills, DEFAULT_PARAMS)
    fills = fitFills(image, seg, DEFAULT_PARAMS, fills, changed)

    expect(seg.regions).toHaveLength(2)
    expect(fills.every((fill) => fill.kind === 'linear' && !fill.approximated)).toBe(true)
    // The cut runs down the middle.
    const leftLabel = seg.labels[45 * 120 + 10]
    const rightLabel = seg.labels[45 * 120 + 110]
    expect(leftLabel).not.toBe(rightLabel)
    for (const y of [5, 45, 85]) {
      expect(seg.labels[y * 120 + 50]).toBe(leftLabel)
      expect(seg.labels[y * 120 + 70]).toBe(rightLabel)
    }
    expect(seg.regions[0].area + seg.regions[1].area).toBe(120 * 90)
  })

  it('leaves a region alone when one fill already describes it', () => {
    const image = paint(120, 90, (x) => mix(RED, BLUE, x / 120))
    const seg = segment(image, DEFAULT_PARAMS)
    const fills = fitFills(image, seg, DEFAULT_PARAMS)
    expect(splitUnfitRegions(image, seg, fills, DEFAULT_PARAMS).size).toBe(0)
    expect(seg.regions).toHaveLength(1)
  })
})

describe('vectorize', () => {
  it('rejects parameters that are not usable numbers', () => {
    const image = paint(20, 20, () => RED)
    expect(() => vectorize(image, { tolerance: NaN })).toThrow(/tolerance/)
    expect(() => vectorize(image, { denoise: -1 })).toThrow(/denoise/)
  })

  it('gives a seam guard only to shapes with a later-painted shape alongside', () => {
    // Left and right halves abut; a small square sits on top of the left half.
    const image = paint(80, 60, (x, y) => (x >= 12 && x < 28 && y >= 20 && y < 40 ? GOLD : x < 40 ? RED : BLUE))
    const { doc } = vectorize(image)
    expect(doc.shapes).toHaveLength(3)
    const [first, second, square] = doc.shapes
    // The two halves abut: the one painted first is guarded, the one painted second is not.
    expect(first.seamGuard).toBe(true)
    expect(second.seamGuard).toBe(false)
    // The square is painted last, on top of a shape that runs underneath it.
    expect(square.seamGuard).toBe(false)

    const svg = serializeSvg(doc)
    expect(svg).toContain('stroke-width="0.4"')
    expect(svg.match(/ stroke="#/g)).toHaveLength(1)
    const off: VectorDocument = { ...doc, seamGuard: 0 }
    expect(serializeSvg(off)).not.toContain('stroke')
  })
})

describe('colour limit', () => {
  // Four vertical bands: two reds that differ slightly, and two blues that differ slightly.
  const bands = paint(160, 60, (x) => (x < 40 ? [230, 40, 40] : x < 80 ? [200, 30, 30] : x < 120 ? [30, 60, 220] : [40, 80, 250]))

  it('leaves the colours alone when the limit is not reached', () => {
    const { doc } = vectorize(bands, { colors: 8 })
    expect(doc.shapes).toHaveLength(4)
  })

  it('recolours to the nearest of the allowed colours and merges neighbours that end up alike', () => {
    const { doc, stats } = vectorize(bands, { colors: 2 })
    expect(stats.flatColors).toBe(2)
    // The two reds are neighbours and become one shape, as do the two blues.
    expect(doc.shapes).toHaveLength(2)
    const reds = doc.shapes.map((shape) => (shape.fill.kind === 'flat' ? shape.fill.color.r : -1)).sort((a, b) => a - b)
    expect(reds[0]).toBeGreaterThan(25)
    expect(reds[0]).toBeLessThan(45)
    expect(reds[1]).toBeGreaterThan(195)
    expect(reds[1]).toBeLessThan(235)
  })

  it('does not flatten gradients', () => {
    const image = paint(160, 60, (x, y) => (y < 30 ? mix(RED, BLUE, x / 160) : x < 80 ? GOLD : [240, 190, 50]))
    const { doc, stats } = vectorize(image, { colors: 2 })
    expect(stats.gradients).toBe(1)
    expect(doc.shapes.some((shape) => shape.fill.kind === 'gradient')).toBe(true)
  })
})

describe('background', () => {
  it('marks the region lining the image border, and only that one', () => {
    const image = paint(80, 80, (x, y) => (Math.hypot(x - 40, y - 40) < 22 ? RED : GOLD))
    const { doc } = vectorize(image)
    expect(doc.shapes.map((shape) => shape.role)).toEqual(['background', 'artwork'])
  })

  it('marks nothing when no region dominates the border', () => {
    const image = paint(80, 80, (x, y) => (x < 40 ? (y < 40 ? RED : GOLD) : y < 40 ? BLUE : [20, 160, 90]))
    const { doc } = vectorize(image)
    expect(doc.shapes.every((shape) => shape.role === 'artwork')).toBe(true)
  })
})

describe('progress', () => {
  it('reports every stage once, in order', () => {
    const stages: string[] = []
    vectorize(
      paint(40, 40, () => RED),
      {},
      (stage) => stages.push(stage),
    )
    expect(stages).toEqual(['denoise', 'segment', 'fills', 'planarMap', 'fit', 'assemble'])
  })
})
