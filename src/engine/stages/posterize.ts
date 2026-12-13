import type { RasterImage } from '../model/document'
import type { Params } from '../params'
import type { Region, Segmentation } from './segment'

const MAX_SAMPLES = 200_000

/**
 * Segments an image that is made of a few solid colours, such as an ink drawing,
 * by assigning every pixel to the nearest of those colours.
 *
 * The usual segmentation looks for areas of uniform colour and treats everything
 * else as blends between them. A scanned drawing with fine hatching has almost no
 * uniform areas: lines and the gaps between them are each a few soft pixels wide,
 * and averaging them gives grey. But if the image is known to be `count` solid
 * colours, no search is needed. A pixel belongs to whichever colour it is nearer
 * in premultiplied sRGB, which for a blend of two colours is the one covering more
 * than half of it, so region boundaries fall within half a pixel of the true edges
 * and thin lines and gaps both survive.
 *
 * The colours are found by clustering. Each is then taken from the half of its
 * cluster furthest from the other colours, because a cluster's mean is dragged
 * toward its neighbours by the blended pixels along every edge: ink would come
 * out dark grey, and paper off-white.
 */
export function posterize(image: RasterImage, params: Params): Segmentation {
  const { width: w, height: h, data } = image
  const n = w * h
  const count = Math.max(2, Math.round(params.colors))
  const premultiplied = (i: number, out: Float64Array | number[]) => {
    const alpha = data[i + 3] / 255
    out[0] = (data[i] / 255) * alpha
    out[1] = (data[i + 1] / 255) * alpha
    out[2] = (data[i + 2] / 255) * alpha
    out[3] = alpha
  }

  // Sample evenly, and count colours in coarse bins to choose starting centres.
  const step = Math.max(1, Math.floor(Math.sqrt(n / MAX_SAMPLES)))
  const samples: number[] = []
  const bins = new Map<number, number>()
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const p = y * w + x
      samples.push(p)
      const i = p * 4
      const key = ((data[i] >> 4) << 12) | ((data[i + 1] >> 4) << 8) | ((data[i + 2] >> 4) << 4) | (data[i + 3] >> 4)
      bins.set(key, (bins.get(key) ?? 0) + 1)
    }
  }
  const binColour = (key: number): number[] => {
    const alpha = (((key & 15) << 4) + 8) / 255
    return [(((key >> 12) << 4) + 8) / 255, ((((key >> 8) & 15) << 4) + 8) / 255, ((((key >> 4) & 15) << 4) + 8) / 255].map((v) => v * alpha).concat(alpha)
  }
  const distance2 = (a: ArrayLike<number>, b: ArrayLike<number>) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 + (a[3] - b[3]) ** 2
  // Start from the commonest colour, then keep adding the colour that is both common and far from those chosen.
  const entries = [...bins].map(([key, weight]) => ({ colour: binColour(key), weight }))
  const centres: number[][] = [entries.reduce((best, e) => (e.weight > best.weight ? e : best)).colour]
  while (centres.length < count && centres.length < entries.length) {
    let pick = entries[0]
    let pickScore = -1
    for (const entry of entries) {
      const score = Math.min(...centres.map((c) => distance2(entry.colour, c))) * Math.sqrt(entry.weight)
      if (score > pickScore) {
        pickScore = score
        pick = entry
      }
    }
    centres.push([...pick.colour])
  }

  const nearest = (c: ArrayLike<number>): number => {
    let best = 0
    let bestDistance = Infinity
    for (let k = 0; k < centres.length; k++) {
      const d = distance2(c, centres[k])
      if (d < bestDistance) {
        bestDistance = d
        best = k
      }
    }
    return best
  }
  const colour = new Float64Array(4)
  for (let iteration = 0; iteration < 12; iteration++) {
    const sums = centres.map(() => [0, 0, 0, 0, 0])
    for (const p of samples) {
      premultiplied(p * 4, colour)
      const sum = sums[nearest(colour)]
      for (let k = 0; k < 4; k++) sum[k] += colour[k]
      sum[4]++
    }
    sums.forEach((sum, k) => {
      if (sum[4] > 0) centres[k] = sum.slice(0, 4).map((v) => v / sum[4])
    })
  }

  // Purify: keep, for each colour, the half of its pixels with the widest margin over the next nearest colour.
  if (centres.length > 1) {
    const members: { margin: number; c: number[] }[][] = centres.map(() => [])
    for (const p of samples) {
      premultiplied(p * 4, colour)
      const k = nearest(colour)
      let runnerUp = Infinity
      for (let j = 0; j < centres.length; j++) if (j !== k) runnerUp = Math.min(runnerUp, distance2(colour, centres[j]))
      members[k].push({ margin: runnerUp - distance2(colour, centres[k]), c: [colour[0], colour[1], colour[2], colour[3]] })
    }
    members.forEach((list, k) => {
      if (list.length === 0) return
      list.sort((a, b) => b.margin - a.margin)
      const pure = list.slice(0, Math.max(1, list.length >> 1))
      centres[k] = [0, 1, 2, 3].map((ch) => pure.reduce((sum, m) => sum + m.c[ch], 0) / pure.length)
    })
  }

  // Classify every pixel, then take connected areas of one colour as regions.
  const kind = new Uint8Array(n)
  if (centres.length === 2) {
    classifyTwo(kind, w, h, centres, (p) => {
      premultiplied(p * 4, colour)
      return colour
    })
  } else {
    for (let p = 0; p < n; p++) {
      premultiplied(p * 4, colour)
      kind[p] = nearest(colour)
    }
  }
  let labels = components(kind, w, h)
  // Specks below the detail threshold take the colour around them.
  const sizes = new Int32Array(labels.count)
  for (let p = 0; p < n; p++) sizes[labels.of[p]]++
  let frontier: number[] = []
  const open = new Uint8Array(n)
  for (let p = 0; p < n; p++) {
    if (sizes[labels.of[p]] < params.detail) {
      open[p] = 1
      frontier.push(p)
    }
  }
  if (frontier.length > 0 && frontier.length < n) {
    while (frontier.length > 0) {
      const decided: number[] = []
      const rest: number[] = []
      for (const p of frontier) {
        const x = p % w
        const y = (p - x) / w
        let from = -1
        if (x > 0 && !open[p - 1]) from = p - 1
        else if (x + 1 < w && !open[p + 1]) from = p + 1
        else if (y > 0 && !open[p - w]) from = p - w
        else if (y + 1 < h && !open[p + w]) from = p + w
        if (from >= 0) decided.push(p, kind[from])
        else rest.push(p)
      }
      if (decided.length === 0) break
      for (let i = 0; i < decided.length; i += 2) {
        kind[decided[i]] = decided[i + 1]
        open[decided[i]] = 0
      }
      frontier = rest
    }
    labels = components(kind, w, h)
  }

  const regions: Region[] = []
  const kindOf = new Int32Array(labels.count).fill(-1)
  for (let p = 0; p < n; p++) {
    const id = labels.of[p]
    if (kindOf[id] < 0) kindOf[id] = kind[p]
  }
  for (let id = 0; id < labels.count; id++) {
    const c = centres[kindOf[id]]
    const alpha = c[3]
    const transparent = alpha < 0.5 / 255
    regions.push({
      id,
      area: 0,
      mean: [c[0], c[1], c[2], c[3]],
      color: transparent ? { r: 0, g: 0, b: 0, a: 0 } : { r: (c[0] / alpha) * 255, g: (c[1] / alpha) * 255, b: (c[2] / alpha) * 255, a: alpha },
      transparent,
    })
  }
  for (let p = 0; p < n; p++) regions[labels.of[p]].area++
  return { width: w, height: h, labels: labels.of, regions }
}

/** Half-width of the neighbourhood a doubtful pixel is compared with. */
const LOCAL_RADIUS = 5
const SOLID_ALLOWANCE = 0.08

/**
 * Two-colour classification, as for ink on paper.
 *
 * Each pixel is placed on the line from the first colour (0), the commoner one and
 * so the ground, to the second (1), the ink. A pixel clearly at the ground's end
 * belongs to it. Any other is compared with the average of its neighbourhood:
 * where hatching is fine and soft, lines and gaps are both mid-grey and never
 * reach ink or paper, but a line is still darker than its surroundings and a gap
 * lighter. At an ordinary edge between two large areas the neighbourhood averages
 * one half, so this is the usual rule that a pixel goes to whichever colour covers
 * more of it.
 */
function classifyTwo(kind: Uint8Array, w: number, h: number, centres: number[][], colourAt: (p: number) => ArrayLike<number>): void {
  const [a, b] = centres
  const span2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2 + (b[3] - a[3]) ** 2
  const n = w * h
  const position = new Float32Array(n)
  // Summed-area table of the positions, for fast neighbourhood means.
  const table = new Float64Array((w + 1) * (h + 1))
  for (let y = 0, p = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++, p++) {
      const c = colourAt(p)
      const t = span2 === 0 ? 0 : ((c[0] - a[0]) * (b[0] - a[0]) + (c[1] - a[1]) * (b[1] - a[1]) + (c[2] - a[2]) * (b[2] - a[2]) + (c[3] - a[3]) * (b[3] - a[3])) / span2
      // Not capped at 1: the darker colour found may itself be diluted ink, and capping would skew the averages.
      position[p] = t < 0 ? 0 : t
      row += position[p]
      table[(y + 1) * (w + 1) + x + 1] = table[y * (w + 1) + x + 1] + row
    }
  }
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const t = position[p]
      if (t < 0.3) kind[p] = 0
      else {
        const x0 = Math.max(0, x - LOCAL_RADIUS)
        const y0 = Math.max(0, y - LOCAL_RADIUS)
        const x1 = Math.min(w, x + LOCAL_RADIUS + 1)
        const y1 = Math.min(h, y + LOCAL_RADIUS + 1)
        const sum = table[y1 * (w + 1) + x1] - table[y0 * (w + 1) + x1] - table[y1 * (w + 1) + x0] + table[y0 * (w + 1) + x0]
        // The small allowance keeps a solid area, where every pixel equals the average, solid.
        kind[p] = t > sum / ((x1 - x0) * (y1 - y0)) - SOLID_ALLOWANCE ? 1 : 0
      }
    }
  }
}

/** Labels 4-connected areas of equal value. */
function components(kind: Uint8Array, w: number, h: number): { of: Int32Array; count: number } {
  const n = w * h
  const of = new Int32Array(n).fill(-1)
  const stack: number[] = []
  let count = 0
  for (let start = 0; start < n; start++) {
    if (of[start] >= 0) continue
    const value = kind[start]
    of[start] = count
    stack.push(start)
    while (stack.length > 0) {
      const p = stack.pop()!
      const x = p % w
      const y = (p - x) / w
      if (x > 0 && of[p - 1] < 0 && kind[p - 1] === value) {
        of[p - 1] = count
        stack.push(p - 1)
      }
      if (x + 1 < w && of[p + 1] < 0 && kind[p + 1] === value) {
        of[p + 1] = count
        stack.push(p + 1)
      }
      if (y > 0 && of[p - w] < 0 && kind[p - w] === value) {
        of[p - w] = count
        stack.push(p - w)
      }
      if (y + 1 < h && of[p + w] < 0 && kind[p + w] === value) {
        of[p + w] = count
        stack.push(p + w)
      }
    }
    count++
  }
  return { of, count }
}
