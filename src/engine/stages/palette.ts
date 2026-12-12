import { srgbToOklab } from '../metrics/oklab'
import type { FillModel } from './fills'
import type { Segmentation } from './segment'

/**
 * Limits the number of distinct flat colours to `limit`.
 *
 * Flat fills are clustered in Oklab, weighted by area, so that large regions pull
 * the palette toward their colours. Every flat region then takes its cluster's
 * colour, and adjacent regions that end up the same colour are merged into one.
 * Gradient fills are left alone: the limit applies to flat colours only, so it
 * cannot flatten a gradient.
 *
 * Mutates `seg` and returns the fills for its new regions.
 */
export function limitPalette(seg: Segmentation, fills: FillModel[], limit: number): FillModel[] {
  const { width: w, height: h, labels, regions } = seg
  const flat = regions.filter((region) => !region.transparent && fills[region.id].kind === 'flat')
  const distinct = new Set(flat.map((region) => fillKey(fills[region.id])))
  if (limit <= 0 || distinct.size <= limit) return fills

  // Oklab position and area of each flat region.
  const lab = new Float32Array(3)
  const points = flat.map((region) => {
    const c = (fills[region.id] as Extract<FillModel, { kind: 'flat' }>).color
    srgbToOklab(clamp(c[0]), clamp(c[1]), clamp(c[2]), lab, 0)
    return { id: region.id, area: region.area, l: lab[0], a: lab[1], b: lab[2], color: c }
  })
  const distance = (p: { l: number; a: number; b: number }, q: { l: number; a: number; b: number }) =>
    (p.l - q.l) ** 2 + (p.a - q.a) ** 2 + (p.b - q.b) ** 2

  // Start from the largest region's colour, then repeatedly add the colour that is
  // furthest from every centre so far, counting large regions for more.
  const centres = [{ ...points.reduce((best, p) => (p.area > best.area ? p : best)) }]
  while (centres.length < limit) {
    let pick = points[0]
    let pickScore = -1
    for (const p of points) {
      const nearest = Math.min(...centres.map((c) => distance(p, c)))
      const score = nearest * Math.sqrt(p.area)
      if (score > pickScore) {
        pickScore = score
        pick = p
      }
    }
    centres.push({ ...pick })
  }
  const assignment = new Int32Array(points.length)
  for (let iteration = 0; iteration < 16; iteration++) {
    points.forEach((p, i) => {
      let best = 0
      for (let c = 1; c < centres.length; c++) if (distance(p, centres[c]) < distance(p, centres[best])) best = c
      assignment[i] = best
    })
    centres.forEach((centre, c) => {
      let weight = 0
      let l = 0
      let a = 0
      let b = 0
      points.forEach((p, i) => {
        if (assignment[i] !== c) return
        weight += p.area
        l += p.l * p.area
        a += p.a * p.area
        b += p.b * p.area
      })
      if (weight > 0) Object.assign(centre, { l: l / weight, a: a / weight, b: b / weight })
    })
  }
  // Each cluster's colour: the area-weighted mean of its members' sRGB colours.
  const palette = centres.map((_, c) => {
    const sum = [0, 0, 0]
    let weight = 0
    points.forEach((p, i) => {
      if (assignment[i] !== c) return
      weight += p.area
      for (let k = 0; k < 3; k++) sum[k] += p.color[k] * p.area
    })
    return weight > 0 ? sum.map((v) => v / weight) : [0, 0, 0]
  })
  const clusterOf = new Int32Array(regions.length).fill(-1)
  points.forEach((p, i) => (clusterOf[p.id] = assignment[i]))

  // Merge adjacent flat regions that now share a colour and an opacity.
  const group = regions.map((_, id) => id)
  const find = (i: number): number => {
    while (group[i] !== i) {
      group[i] = group[group[i]]
      i = group[i]
    }
    return i
  }
  const sameColour = (p: number, q: number): boolean => {
    if (clusterOf[p] < 0 || clusterOf[p] !== clusterOf[q]) return false
    const cp = (fills[p] as Extract<FillModel, { kind: 'flat' }>).color
    const cq = (fills[q] as Extract<FillModel, { kind: 'flat' }>).color
    return Math.abs(cp[3] - cq[3]) < 1
  }
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const l = labels[p]
      for (const q of [x + 1 < w ? p + 1 : -1, y + 1 < h ? p + w : -1]) {
        if (q < 0 || labels[q] === l) continue
        const a = find(l)
        const b = find(labels[q])
        if (a !== b && sameColour(a, b)) group[b] = a
      }
    }
  }

  // Renumber the regions and rebuild the tables.
  const newId = new Int32Array(regions.length).fill(-1)
  const merged: Segmentation['regions'] = []
  const mergedFills: FillModel[] = []
  regions.forEach((region) => {
    const root = find(region.id)
    if (newId[root] < 0) {
      newId[root] = merged.length
      let fill = fills[root]
      let record = { ...regions[root], id: merged.length, area: 0 }
      if (clusterOf[root] >= 0 && fill.kind === 'flat') {
        const [r, g, b] = palette[clusterOf[root]]
        const alpha = fill.color[3] / 255
        fill = { ...fill, color: [r, g, b, fill.color[3]] }
        record = {
          ...record,
          color: { r, g, b, a: alpha },
          mean: [(r / 255) * alpha, (g / 255) * alpha, (b / 255) * alpha, alpha],
        }
      }
      merged.push(record)
      mergedFills.push(fill)
    }
    newId[region.id] = newId[root]
  })
  for (let p = 0; p < w * h; p++) {
    labels[p] = newId[labels[p]]
    merged[labels[p]].area++
  }
  regions.length = 0
  regions.push(...merged)
  return mergedFills
}

function clamp(v: number): number {
  return Math.min(255, Math.max(0, Math.round(v)))
}

function fillKey(fill: FillModel): string {
  return fill.kind === 'flat' ? fill.color.map(clamp).join(',') : 'gradient'
}
