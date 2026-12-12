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
 * Thin features (lines a pixel or two wide) have no 2x2 block. They are found
 * separately: a pixel whose colour cannot be explained as one nearby core, or as a
 * blend of two, belongs to something else. Connected groups of such pixels become
 * regions of their own.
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
  // Per label: colour sums over its defining pixels only, never over blend pixels.
  const sumPm: number[] = new Array(count * 4).fill(0) // premultiplied sRGB
  const sumLab: number[] = new Array(count * 4).fill(0)
  const coreArea: number[] = new Array(count).fill(0)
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

  // Each labelled pixel carries the colour its region has locally. A core pixel
  // refers to itself; a thin feature, which has no clean pixels, to its label's mean.
  const reference = new Int32Array(n)
  for (let p = 0; p < n; p++) reference[p] = p

  // 3. Let cores spread over pixels that plainly match them. An outline with only
  // patches of clean core reaches along its whole length here, before step 4 could
  // mistake the stretches in between for separate features.
  grow(image, labels, reference, sumPm, coreArea, FOREIGN_DISTANCE)

  // 4. Thin features: seed regions from pixels that nothing nearby explains.
  const minThin = Math.max(4, Math.floor(params.detail / 2))
  const firstThin = count
  count = seedThinFeatures(image, feat, labels, sumPm, sumLab, coreArea, count, minThin)
  for (let p = 0; p < n; p++) if (labels[p] >= firstThin) reference[p] = -(labels[p] + 1)
  const thin: boolean[] = Array.from({ length: count }, (_, label) => label >= firstThin)

  // 5. Grow regions over the remaining pixels, best colour match first.
  grow(image, labels, reference, sumPm, coreArea)

  // A label can end up in several pieces. Each piece big enough becomes its own
  // region; the rest are released and grown over again.
  count = splitDisconnected(w, h, labels, sumPm, sumLab, coreArea, thin, count, minThin)
  grow(image, labels, reference, sumPm, coreArea)

  // 6. Merge adjacent regions of nearly the same colour, most similar pairs first.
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
  // A thin feature's colour is only an estimate from diluted pixels, so it is
  // compared more loosely. This is what joins an outline's noisy stretches, found
  // as thin features, to its clean stretches, found as cores.
  const pmDistance = (a: number, b: number): number => {
    let s = 0
    for (let k = 0; k < 4; k++) s += (sumPm[a * 4 + k] / coreArea[a] - sumPm[b * 4 + k] / coreArea[b]) ** 2
    return Math.sqrt(s)
  }
  const mergeable = (a: number, b: number): boolean =>
    labDistance(a, b) < mergeLimit || ((thin[a] || thin[b]) && pmDistance(a, b) < FOREIGN_DISTANCE * 1.5)
  const pairs = [...pairKeys]
    .map((key) => {
      const a = Math.floor(key / count)
      const b = key % count
      return { a, b, d: labDistance(a, b) }
    })
    .filter((pair) => mergeable(pair.a, pair.b))
    .sort((p, q) => p.d - q.d)
  for (const pair of pairs) {
    const a = findGroup(pair.a)
    const b = findGroup(pair.b)
    if (a === b || !mergeable(a, b)) continue
    group[b] = a
    thin[a] = thin[a] && thin[b]
    for (let k = 0; k < 4; k++) {
      sumPm[a * 4 + k] += sumPm[b * 4 + k]
      sumLab[a * 4 + k] += sumLab[b * 4 + k]
    }
    coreArea[a] += coreArea[b]
  }

  // Compact ids and build the region table, from the labels actually in use.
  const used = new Uint8Array(count)
  for (let p = 0; p < n; p++) used[labels[p]] = 1
  const finalId = new Int32Array(count).fill(-1)
  const regions: Region[] = []
  for (let l = 0; l < count; l++) {
    if (!used[l]) continue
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

/** How far, in premultiplied sRGB (channels 0 to 1), a pixel may sit from every blend of nearby cores before it counts as something else. */
const FOREIGN_DISTANCE = 0.09
/** Cores within this many pixels are considered when explaining a pixel. */
const SEED_RADIUS = 2
/** Distance to either side at which a pixel is compared with its surroundings. Features up to about twice this wide are caught. */
const STEADY_REACH = 3
const DIRECTIONS = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
] as const

/**
 * Finds features too thin to contain a core and gives each a label.
 *
 * An unlabelled pixel is "foreign" when neither of two explanations fits it:
 *
 * - It is a nearby core's colour, or a blend of two nearby cores. Anti-aliasing
 *   between two regions always lies on the line between their colours.
 * - Along each of four directions, it is a blend of the pixels a few steps away on
 *   either side. That covers a soft edge wider than the reach of the first test,
 *   where the colour changes steadily from one side to the other.
 *
 * A dark outline between two light areas fails both: it is not between its
 * neighbours' colours. Foreign pixels are grouped (8-connected, so a diagonal
 * hairline holds together) and groups smaller than `minSize` are ignored. Each
 * remaining group becomes a label whose colour is the mean of its most foreign
 * quarter, the pixels least diluted by anti-aliasing. Group pixels that are closer
 * to their surroundings than to that colour are handed back, so the label keeps
 * only the pixels the feature covers by more than half.
 *
 * Returns the new label count.
 */
function seedThinFeatures(
  image: RasterImage,
  feat: Float32Array,
  labels: Int32Array,
  sumPm: number[],
  sumLab: number[],
  coreArea: number[],
  count: number,
  minSize: number,
): number {
  const { width: w, height: h, data } = image
  const n = w * h
  const foreign = new Uint8Array(n)
  const strangeness = new Float32Array(n)
  const near = new Int32Array(4)
  // Colour of each nearby core, averaged over its pixels inside the window only. A
  // region's overall mean would be wrong wherever its colour varies, as in shading.
  const local = new Float64Array(16)
  const localCount = new Int32Array(4)
  const c = new Float64Array(4)

  const toMean = (a: number): number => {
    let s = 0
    for (let k = 0; k < 4; k++) s += (c[k] - local[a * 4 + k]) ** 2
    return Math.sqrt(s)
  }
  const toBlend = (a: number, b: number): number => {
    let dot = 0
    let len2 = 0
    for (let k = 0; k < 4; k++) {
      const d = local[b * 4 + k] - local[a * 4 + k]
      dot += (c[k] - local[a * 4 + k]) * d
      len2 += d * d
    }
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, dot / len2))
    let s = 0
    for (let k = 0; k < 4; k++) s += (c[k] - (local[a * 4 + k] + t * (local[b * 4 + k] - local[a * 4 + k]))) ** 2
    return Math.sqrt(s)
  }

  /** Premultiplied colour of the pixel at (x, y), clamped to the image. */
  const colourAt = (x: number, y: number, out: Float64Array): void => {
    const i = (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4
    const alpha = data[i + 3] / 255
    out[0] = (data[i] / 255) * alpha
    out[1] = (data[i + 1] / 255) * alpha
    out[2] = (data[i + 2] / 255) * alpha
    out[3] = alpha
  }
  const sideA = new Float64Array(4)
  const sideB = new Float64Array(4)
  /** True when, along every direction, pixel `c` at (x, y) is a blend of the pixels STEADY_REACH away on either side. */
  const steady = (x: number, y: number): boolean => {
    for (const [dx, dy] of DIRECTIONS) {
      colourAt(x - dx * STEADY_REACH, y - dy * STEADY_REACH, sideA)
      colourAt(x + dx * STEADY_REACH, y + dy * STEADY_REACH, sideB)
      let dot = 0
      let len2 = 0
      for (let k = 0; k < 4; k++) {
        dot += (c[k] - sideA[k]) * (sideB[k] - sideA[k])
        len2 += (sideB[k] - sideA[k]) ** 2
      }
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, dot / len2))
      let d2 = 0
      for (let k = 0; k < 4; k++) d2 += (c[k] - (sideA[k] + t * (sideB[k] - sideA[k]))) ** 2
      if (d2 > FOREIGN_DISTANCE * FOREIGN_DISTANCE) return false
    }
    return true
  }

  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      if (labels[p] >= 0) continue
      let found = 0
      for (let dy = -SEED_RADIUS; dy <= SEED_RADIUS; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -SEED_RADIUS; dx <= SEED_RADIUS; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          const q = yy * w + xx
          const l = labels[q]
          if (l < 0) continue
          let slot = -1
          for (let k = 0; k < found; k++) if (near[k] === l) slot = k
          if (slot < 0) {
            if (found === 4) continue
            slot = found++
            near[slot] = l
            localCount[slot] = 0
            local.fill(0, slot * 4, slot * 4 + 4)
          }
          const j = q * 4
          const qa = data[j + 3] / 255
          local[slot * 4] += (data[j] / 255) * qa
          local[slot * 4 + 1] += (data[j + 1] / 255) * qa
          local[slot * 4 + 2] += (data[j + 2] / 255) * qa
          local[slot * 4 + 3] += qa
          localCount[slot]++
        }
      }
      for (let k = 0; k < found; k++) for (let ch = 0; ch < 4; ch++) local[k * 4 + ch] /= localCount[k]
      const i = p * 4
      const alpha = data[i + 3] / 255
      c[0] = (data[i] / 255) * alpha
      c[1] = (data[i + 1] / 255) * alpha
      c[2] = (data[i + 2] / 255) * alpha
      c[3] = alpha
      let best = 1
      for (let a = 0; a < found; a++) {
        best = Math.min(best, toMean(a))
        for (let b = a + 1; b < found; b++) best = Math.min(best, toBlend(a, b))
      }
      strangeness[p] = best
      if (best > FOREIGN_DISTANCE && !steady(x, y)) foreign[p] = 1
    }
  }

  // Group foreign pixels, 8-connected.
  const seen = new Uint8Array(n)
  for (let start = 0; start < n; start++) {
    if (!foreign[start] || seen[start]) continue
    const group: number[] = [start]
    seen[start] = 1
    for (let head = 0; head < group.length; head++) {
      const p = group[head]
      const x = p % w
      const y = (p - x) / w
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          const q = yy * w + xx
          if (foreign[q] && !seen[q]) {
            seen[q] = 1
            group.push(q)
          }
        }
      }
    }
    if (group.length < minSize) continue

    const label = count++
    const purest = [...group].sort((a, b) => strangeness[b] - strangeness[a]).slice(0, Math.ceil(group.length / 4))
    sumPm.push(0, 0, 0, 0)
    sumLab.push(0, 0, 0, 0)
    coreArea.push(purest.length)
    for (const p of purest) {
      const i = p * 4
      const alpha = data[i + 3] / 255
      sumPm[label * 4] += (data[i] / 255) * alpha
      sumPm[label * 4 + 1] += (data[i + 1] / 255) * alpha
      sumPm[label * 4 + 2] += (data[i + 2] / 255) * alpha
      sumPm[label * 4 + 3] += alpha
      for (let k = 0; k < 4; k++) sumLab[label * 4 + k] += feat[i + k]
    }

    // Keep the pixels that are nearer the feature's colour than to their
    // surroundings; the diluted fringe is left for the growing step to share out.
    for (const p of group) {
      const i = p * 4
      const alpha = data[i + 3] / 255
      const d0 = (data[i] / 255) * alpha - sumPm[label * 4] / purest.length
      const d1 = (data[i + 1] / 255) * alpha - sumPm[label * 4 + 1] / purest.length
      const d2 = (data[i + 2] / 255) * alpha - sumPm[label * 4 + 2] / purest.length
      const d3 = alpha - sumPm[label * 4 + 3] / purest.length
      if (Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3) <= strangeness[p]) labels[p] = label
    }

    // Nothing kept: every pixel was nearer its surroundings. Not a feature after all.
    if (!group.some((p) => labels[p] === label)) {
      count--
      sumPm.length -= 4
      sumLab.length -= 4
      coreArea.length -= 1
      continue
    }

    // Where the kept pixels only connect diagonally, claim one of the two pixels in
    // between, so that the region is 4-connected like every other.
    for (const p of group) {
      if (labels[p] !== label) continue
      const x = p % w
      const y = (p - x) / w
      if (y + 1 >= h) continue
      for (const dx of [-1, 1]) {
        const xx = x + dx
        if (xx < 0 || xx >= w || labels[p + w + dx] !== label) continue
        const beside = p + dx
        const below = p + w
        if (labels[beside] === label || labels[below] === label) continue
        const pick =
          labels[beside] < 0 && (labels[below] >= 0 || strangeness[beside] >= strangeness[below]) ? beside : labels[below] < 0 ? below : -1
        if (pick >= 0) labels[pick] = label
      }
    }
  }
  return count
}

/** Costs are bucketed at this resolution; premultiplied sRGB distances run from 0 to 2. */
const BUCKETS_PER_UNIT = 256
const BUCKET_COUNT = 2 * BUCKETS_PER_UNIT + 1

/**
 * Assigns every unlabelled pixel (label -1) to a region by seeded region growing.
 *
 * Each candidate is "pixel p could join the region of its neighbour", at a cost equal
 * to the distance, in premultiplied sRGB, between the pixel's colour and the colour
 * that region has nearby. That local colour is carried in `reference`: the index of
 * the core pixel the growth started from, or -(label + 1) for the label's mean. Candidates are taken cheapest first. So a region spreads
 * through pixels that match it before any region is forced onto pixels that do
 * not: a thin dark outline is claimed along its length by its own colour before the
 * light areas on either side can eat into it.
 *
 * For a blend pixel on an edge, the cheaper of its two neighbours is the one that
 * covers more than half of it, since renderers blend in this colour space. That
 * puts the label boundary within half a pixel of the true edge. A pixel only ever
 * takes the label of a 4-neighbour, which keeps regions 4-connected.
 *
 * With `maxCost`, only matches at least that good are made and other pixels stay
 * unlabelled.
 */
function grow(
  image: RasterImage,
  labels: Int32Array,
  reference: Int32Array,
  sumPm: number[],
  coreArea: number[],
  maxCost = Infinity,
): void {
  const { width: w, height: h, data } = image
  const buckets: number[][] = Array.from({ length: BUCKET_COUNT }, () => [])

  const cost = (p: number, ref: number): number => {
    const i = p * 4
    const a = data[i + 3] / 255
    let r0: number
    let r1: number
    let r2: number
    let r3: number
    if (ref >= 0) {
      const j = ref * 4
      r3 = data[j + 3] / 255
      r0 = (data[j] / 255) * r3
      r1 = (data[j + 1] / 255) * r3
      r2 = (data[j + 2] / 255) * r3
    } else {
      const label = -ref - 1
      const c = coreArea[label]
      r0 = sumPm[label * 4] / c
      r1 = sumPm[label * 4 + 1] / c
      r2 = sumPm[label * 4 + 2] / c
      r3 = sumPm[label * 4 + 3] / c
    }
    const d0 = (data[i] / 255) * a - r0
    const d1 = (data[i + 1] / 255) * a - r1
    const d2 = (data[i + 2] / 255) * a - r2
    const d3 = a - r3
    return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3)
  }
  const offer = (q: number, from: number, floor: number) => {
    if (labels[q] >= 0) return
    const c = cost(q, reference[from])
    if (c > maxCost) return
    const bucket = Math.max(floor, Math.min(BUCKET_COUNT - 1, Math.floor(c * BUCKETS_PER_UNIT)))
    buckets[bucket].push(q, from)
  }
  const offerNeighbours = (p: number, floor: number) => {
    const x = p % w
    const y = (p - x) / w
    if (x > 0) offer(p - 1, p, floor)
    if (x + 1 < w) offer(p + 1, p, floor)
    if (y > 0) offer(p - w, p, floor)
    if (y + 1 < h) offer(p + w, p, floor)
  }

  let pending = false
  for (let p = 0; p < w * h; p++) {
    if (labels[p] < 0) pending = true
    else offerNeighbours(p, 0)
  }
  if (!pending) return

  for (let b = 0; b < BUCKET_COUNT; b++) {
    const bucket = buckets[b]
    // The bucket can grow while it is being read: a newly claimed pixel may offer
    // its neighbours at a cost no higher than the current one.
    for (let i = 0; i < bucket.length; i += 2) {
      const q = bucket[i]
      if (labels[q] >= 0) continue
      const from = bucket[i + 1]
      labels[q] = labels[from]
      reference[q] = reference[from]
      offerNeighbours(q, b)
    }
    buckets[b] = []
  }
}

/**
 * Makes every label 4-connected. Where a label is in several pieces, the largest
 * keeps the label, other pieces of at least `minSize` pixels get labels of their
 * own with the same colour, and smaller pieces are released (label -1) for growing
 * over. Returns the new label count.
 */
function splitDisconnected(
  w: number,
  h: number,
  labels: Int32Array,
  sumPm: number[],
  sumLab: number[],
  coreArea: number[],
  thin: boolean[],
  count: number,
  minSize: number,
): number {
  const n = w * h
  const piece = new Int32Array(n).fill(-1)
  const pieces: { label: number; pixels: number[] }[] = []
  for (let start = 0; start < n; start++) {
    if (piece[start] >= 0 || labels[start] < 0) continue
    const label = labels[start]
    const pixels: number[] = [start]
    piece[start] = pieces.length
    for (let head = 0; head < pixels.length; head++) {
      const p = pixels[head]
      const x = p % w
      const y = (p - x) / w
      const visit = (q: number) => {
        if (piece[q] < 0 && labels[q] === label) {
          piece[q] = pieces.length
          pixels.push(q)
        }
      }
      if (x > 0) visit(p - 1)
      if (x + 1 < w) visit(p + 1)
      if (y > 0) visit(p - w)
      if (y + 1 < h) visit(p + w)
    }
    pieces.push({ label, pixels })
  }

  const largest = new Map<number, number>()
  pieces.forEach((pc, index) => {
    const current = largest.get(pc.label)
    if (current === undefined || pc.pixels.length > pieces[current].pixels.length) largest.set(pc.label, index)
  })
  pieces.forEach((pc, index) => {
    if (largest.get(pc.label) === index) return
    if (pc.pixels.length >= minSize) {
      const label = count++
      for (let k = 0; k < 4; k++) {
        sumPm.push(sumPm[pc.label * 4 + k])
        sumLab.push(sumLab[pc.label * 4 + k])
      }
      coreArea.push(coreArea[pc.label])
      thin.push(thin[pc.label])
      for (const p of pc.pixels) labels[p] = label
    } else {
      for (const p of pc.pixels) labels[p] = -1
    }
  })
  return count
}
