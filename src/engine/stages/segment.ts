import { srgbToOklab } from '../metrics/oklab'
import type { RasterImage, RGBA } from '../model/document'
import type { Params } from '../params'

export interface Region {
  id: number
  area: number
  /** Mean colour as premultiplied sRGB with channels 0 to 1: [r*a, g*a, b*a, a]. */
  mean: [number, number, number, number]
  color: RGBA
  /** Fully transparent regions take part in the topology but emit no shape. */
  transparent: boolean
}

export interface Segmentation {
  width: number
  height: number
  /** Region id of every pixel. */
  labels: Int32Array
  regions: Region[]
}

/**
 * Splits the image into flat-colour regions.
 *
 * 1. Pixels are joined to a neighbour when their colours are nearly identical, which
 *    gives one component per flat area.
 * 2. Components thick enough to contain a 2x2 block are "cores". Everything else is
 *    treated as anti-aliasing: blends of neighbouring cores along their boundary.
 * 3. Anti-aliasing pixels are handed, layer by layer, to the adjacent region whose
 *    colour is nearest in premultiplied sRGB. Renderers blend in that space, so
 *    "nearest" means "covers more than half the pixel" and the label boundary lands
 *    within half a pixel of the true edge.
 * 4. Adjacent regions whose mean colours are within `regionMerging` are merged.
 *
 * Known limit: a feature thinner than two pixels has no core and is absorbed.
 */
export function segment(image: RasterImage, params: Params): Segmentation {
  const { width: w, height: h, data } = image
  const n = w * h
  if (n === 0) throw new Error('Cannot segment an empty image')

  // Premultiplied Oklab plus alpha: transparent pixels compare equal whatever their RGB.
  const feat = new Float32Array(n * 4)
  const lab = new Float32Array(3)
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = data[i + 3] / 255
    srgbToOklab(data[i], data[i + 1], data[i + 2], lab, 0)
    feat[i] = lab[0] * a
    feat[i + 1] = lab[1] * a
    feat[i + 2] = lab[2] * a
    feat[i + 3] = a
  }

  // 1. Union-find over nearly identical 4-neighbours.
  const tau = params.regionMerging / 200
  const tau2 = tau * tau
  const parent = new Int32Array(n)
  for (let p = 0; p < n; p++) parent[p] = p
  const find = (p: number): number => {
    while (parent[p] !== p) {
      parent[p] = parent[parent[p]]
      p = parent[p]
    }
    return p
  }
  const close = (i: number, j: number): boolean => {
    const d0 = feat[i] - feat[j]
    const d1 = feat[i + 1] - feat[j + 1]
    const d2 = feat[i + 2] - feat[j + 2]
    const d3 = feat[i + 3] - feat[j + 3]
    return d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 < tau2
  }
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const i = p * 4
      if (x + 1 < w && close(i, i + 4)) {
        const a = find(p)
        const b = find(p + 1)
        if (a !== b) parent[b] = a
      }
      if (y + 1 < h && close(i, i + 4 * w)) {
        const a = find(p)
        const b = find(p + w)
        if (a !== b) parent[b] = a
      }
    }
  }

  // 2. Cores: components with a 2x2 block and enough area.
  const root = new Int32Array(n)
  const area = new Int32Array(n)
  for (let p = 0; p < n; p++) {
    const r = find(p)
    root[p] = r
    area[r]++
  }
  const thick = new Uint8Array(n)
  for (let y = 0; y + 1 < h; y++) {
    for (let x = 0, p = y * w; x + 1 < w; x++, p++) {
      const r = root[p]
      if (r === root[p + 1] && r === root[p + w] && r === root[p + w + 1]) thick[r] = 1
    }
  }
  const coreLabel = new Int32Array(n).fill(-1)
  let count = 0
  let largest = 0
  for (let p = 0; p < n; p++) {
    if (root[p] !== p) continue
    if (area[p] > area[largest] || root[largest] !== largest) largest = p
    if (thick[p] && area[p] >= params.detail) coreLabel[p] = count++
  }
  if (count === 0) coreLabel[largest] = count++ // nothing qualified: keep the biggest component

  const labels = new Int32Array(n)
  const sumPm = new Float64Array(count * 4) // premultiplied sRGB, from core pixels only
  const sumLab = new Float64Array(count * 4)
  const coreArea = new Float64Array(count)
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const l = coreLabel[root[p]]
    labels[p] = l
    if (l < 0) continue
    const a = data[i + 3] / 255
    const k = l * 4
    sumPm[k] += (data[i] / 255) * a
    sumPm[k + 1] += (data[i + 1] / 255) * a
    sumPm[k + 2] += (data[i + 2] / 255) * a
    sumPm[k + 3] += a
    sumLab[k] += feat[i]
    sumLab[k + 1] += feat[i + 1]
    sumLab[k + 2] += feat[i + 2]
    sumLab[k + 3] += feat[i + 3]
    coreArea[l]++
  }

  // 3. Dissolve the rest into the nearest-coloured 4-neighbour, one layer at a time.
  dissolve(image, labels, sumPm, coreArea)

  // 4. Merge adjacent regions of nearly the same colour, most similar pairs first.
  const group = new Int32Array(count)
  for (let l = 0; l < count; l++) group[l] = l
  const findGroup = (l: number): number => {
    while (group[l] !== l) {
      group[l] = group[group[l]]
      l = group[l]
    }
    return l
  }
  const labDistance = (a: number, b: number): number => {
    let s = 0
    for (let k = 0; k < 4; k++) {
      const d = sumLab[a * 4 + k] / coreArea[a] - sumLab[b * 4 + k] / coreArea[b]
      s += d * d
    }
    return Math.sqrt(s)
  }
  const pairKeys = new Set<number>()
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const l = labels[p]
      if (x + 1 < w && labels[p + 1] !== l) pairKeys.add(pairKey(l, labels[p + 1], count))
      if (y + 1 < h && labels[p + w] !== l) pairKeys.add(pairKey(l, labels[p + w], count))
    }
  }
  const mergeLimit = params.regionMerging / 100
  const pairs = [...pairKeys]
    .map((key) => {
      const a = Math.floor(key / count)
      const b = key % count
      return { a, b, d: labDistance(a, b) }
    })
    .filter((pair) => pair.d < mergeLimit)
    .sort((p, q) => p.d - q.d)
  for (const pair of pairs) {
    const a = findGroup(pair.a)
    const b = findGroup(pair.b)
    if (a === b || labDistance(a, b) >= mergeLimit) continue
    group[b] = a
    for (let k = 0; k < 4; k++) {
      sumPm[a * 4 + k] += sumPm[b * 4 + k]
      sumLab[a * 4 + k] += sumLab[b * 4 + k]
    }
    coreArea[a] += coreArea[b]
  }

  // Compact ids and build the region table.
  const finalId = new Int32Array(count).fill(-1)
  const regions: Region[] = []
  for (let l = 0; l < count; l++) {
    const g = findGroup(l)
    if (finalId[g] < 0) {
      finalId[g] = regions.length
      const k = g * 4
      const c = coreArea[g]
      const mean: Region['mean'] = [sumPm[k] / c, sumPm[k + 1] / c, sumPm[k + 2] / c, sumPm[k + 3] / c]
      const alpha = mean[3]
      const transparent = alpha < 0.5 / 255
      regions.push({
        id: regions.length,
        area: 0,
        mean,
        color: transparent
          ? { r: 0, g: 0, b: 0, a: 0 }
          : { r: (mean[0] / alpha) * 255, g: (mean[1] / alpha) * 255, b: (mean[2] / alpha) * 255, a: alpha },
        transparent,
      })
    }
    finalId[l] = finalId[g]
  }
  for (let p = 0; p < n; p++) {
    const id = finalId[labels[p]]
    labels[p] = id
    regions[id].area++
  }
  return { width: w, height: h, labels, regions }
}

function pairKey(a: number, b: number, count: number): number {
  return a < b ? a * count + b : b * count + a
}

/**
 * Assigns every unlabelled pixel (label -1) to a region. Each layer is decided from
 * the labels as they stood before the layer, so the result does not depend on scan
 * order. A pixel only ever takes the label of a 4-neighbour, which keeps regions
 * 4-connected.
 */
function dissolve(image: RasterImage, labels: Int32Array, sumPm: Float64Array, coreArea: Float64Array): void {
  const { width: w, height: h, data } = image
  const n = w * h
  const queued = new Uint8Array(n)
  let frontier: number[] = []
  const consider = (q: number) => {
    if (labels[q] < 0 && !queued[q]) {
      queued[q] = 1
      frontier.push(q)
    }
  }
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      if (labels[p] < 0) continue
      if (x > 0) consider(p - 1)
      if (x + 1 < w) consider(p + 1)
      if (y > 0) consider(p - w)
      if (y + 1 < h) consider(p + w)
    }
  }

  const distance = (i: number, label: number): number => {
    const a = data[i + 3] / 255
    const k = label * 4
    const c = coreArea[label]
    const d0 = (data[i] / 255) * a - sumPm[k] / c
    const d1 = (data[i + 1] / 255) * a - sumPm[k + 1] / c
    const d2 = (data[i + 2] / 255) * a - sumPm[k + 2] / c
    const d3 = a - sumPm[k + 3] / c
    return d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3
  }

  while (frontier.length > 0) {
    const current = frontier
    const decided = new Int32Array(current.length)
    for (let f = 0; f < current.length; f++) {
      const p = current[f]
      const x = p % w
      const y = (p - x) / w
      const i = p * 4
      let best = -1
      let bestDistance = Infinity
      const tryLabel = (q: number) => {
        const l = labels[q]
        if (l < 0 || l === best) return
        const d = distance(i, l)
        if (d < bestDistance) {
          bestDistance = d
          best = l
        }
      }
      if (x > 0) tryLabel(p - 1)
      if (x + 1 < w) tryLabel(p + 1)
      if (y > 0) tryLabel(p - w)
      if (y + 1 < h) tryLabel(p + w)
      decided[f] = best
    }
    frontier = []
    for (let f = 0; f < current.length; f++) labels[current[f]] = decided[f]
    for (let f = 0; f < current.length; f++) {
      const p = current[f]
      const x = p % w
      const y = (p - x) / w
      if (x > 0) consider(p - 1)
      if (x + 1 < w) consider(p + 1)
      if (y > 0) consider(p - w)
      if (y + 1 < h) consider(p + w)
    }
  }
}
