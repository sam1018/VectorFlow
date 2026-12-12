import type { RasterImage } from '../model/document'
import type { Params } from '../params'
import { allowedResidual, regionNoise, type FillModel } from './fills'
import type { Segmentation } from './segment'

/** Regions smaller than this are left alone even when no fill fits them. */
const MIN_REGION = 200
/** Half-width of the square patch a piece starts from. */
const SEED_RADIUS = 4
const MIN_SEED_PIXELS = 30
const MAX_SEEDS = 200

/**
 * Splits regions that no single fill describes.
 *
 * Segmentation joins neighbouring pixels of nearly the same colour, so two
 * differently shaded shapes whose colours happen to meet somewhere along their
 * shared boundary leak into one region. Such a region is recognizable afterwards:
 * neither a flat colour nor one gradient fits it.
 *
 * Each such region is divided by growing planes. A piece starts from a small smooth
 * patch, fits a plane to its colours (colour as a linear function of position) and
 * spreads to every connected pixel the plane predicts well, refitting as it grows.
 * Where the neighbouring shape's shading departs from the plane, growth stops, even
 * if the colours matched at the point of contact. Pixels no piece claims go to the
 * adjacent piece that predicts them best; borders between pieces are then settled
 * pixel by pixel, and pieces that turn out to share one shading are joined again.
 *
 * Mutates `seg` and returns the ids of the regions that were changed or created.
 */
export function splitUnfitRegions(image: RasterImage, seg: Segmentation, fills: FillModel[], params: Params): Set<number> {
  const { width: w, height: h, labels, regions } = seg
  const { data } = image
  const changed = new Set<number>()
  const unfit = regions.filter((region) => fills[region.id].approximated && region.area >= MIN_REGION)
  if (unfit.length === 0) return changed

  const minPiece = Math.max(MIN_SEED_PIXELS, params.detail * 2)

  const members: number[][] = regions.map(() => [])
  const wanted = new Uint8Array(regions.length)
  for (const region of unfit) wanted[region.id] = 1
  for (let p = 0; p < w * h; p++) if (wanted[labels[p]]) members[labels[p]].push(p)

  const piece = new Int32Array(w * h).fill(-1)
  const component = new Int32Array(w * h).fill(-1)

  for (const region of unfit) {
    const id = region.id
    const pixels = members[id]
    const planes: Plane[] = []
    // A pixel joins a piece when the piece's plane predicts its colour this closely
    // (distance over all channels, 8-bit levels). Loose enough to ride over noise.
    const inside = pixels.filter((p) => {
      const x = p % w
      const y = (p - x) / w
      return x > 0 && y > 0 && x + 1 < w && y + 1 < h && labels[p - 1] === id && labels[p + 1] === id && labels[p - w] === id && labels[p + w] === id
    })
    const tolerance = allowedResidual(params, regionNoise(data, w, inside)) * 2.5

    for (let attempt = 0; attempt < Math.min(MAX_SEEDS, pixels.length); attempt++) {
      const seed = pixels[Math.floor(((attempt * 0.6180339887498949) % 1) * pixels.length)]
      if (piece[seed] >= 0) continue
      const sx = seed % w
      const sy = (seed - sx) / w

      // The starting patch: unclaimed pixels of this region around the seed.
      const patch: number[] = []
      for (let y = Math.max(0, sy - SEED_RADIUS); y <= Math.min(h - 1, sy + SEED_RADIUS); y++) {
        for (let x = Math.max(0, sx - SEED_RADIUS); x <= Math.min(w - 1, sx + SEED_RADIUS); x++) {
          const q = y * w + x
          if (labels[q] === id && piece[q] < 0) patch.push(q)
        }
      }
      if (patch.length < MIN_SEED_PIXELS) continue
      const plane = new Plane(sx, sy)
      for (const q of patch) plane.add(q % w, Math.floor(q / w), data, q * 4)
      plane.fit()
      // A patch that straddles an edge is no place to start.
      let worst = 0
      for (const q of patch) worst = Math.max(worst, plane.error(q % w, Math.floor(q / w), data, q * 4))
      if (worst > tolerance) continue

      const index = planes.length
      const claimed: number[] = [...patch]
      for (const q of patch) piece[q] = index
      let rejected: number[] = []
      let nextRefit = claimed.length * 2
      let head = 0
      const consider = (q: number) => {
        if (labels[q] !== id || piece[q] >= 0) return
        if (plane.error(q % w, Math.floor(q / w), data, q * 4) <= tolerance) {
          piece[q] = index
          plane.add(q % w, Math.floor(q / w), data, q * 4)
          claimed.push(q)
        } else {
          rejected.push(q)
        }
      }
      for (let round = 0; round < 4; round++) {
        while (head < claimed.length) {
          const p = claimed[head++]
          const x = p % w
          const y = (p - x) / w
          if (x > 0) consider(p - 1)
          if (x + 1 < w) consider(p + 1)
          if (y > 0) consider(p - w)
          if (y + 1 < h) consider(p + w)
          if (claimed.length >= nextRefit) {
            // The plane is better known now; pixels turned away earlier may fit.
            plane.fit()
            nextRefit = claimed.length * 2
            const retry = rejected
            rejected = []
            for (const q of retry) consider(q)
          }
        }
        plane.fit()
        const before = claimed.length
        const retry = rejected
        rejected = []
        for (const q of retry) consider(q)
        if (claimed.length === before) break
      }

      if (claimed.length < minPiece) {
        for (const q of claimed) piece[q] = -1
        continue
      }
      planes.push(plane)
    }

    if (planes.length < 2) {
      for (const p of pixels) piece[p] = -1
      continue
    }

    const neighbours = (p: number): number[] => {
      const x = p % w
      const y = (p - x) / w
      const out: number[] = []
      if (x > 0 && labels[p - 1] === id) out.push(p - 1)
      if (x + 1 < w && labels[p + 1] === id) out.push(p + 1)
      if (y > 0 && labels[p - w] === id) out.push(p - w)
      if (y + 1 < h && labels[p + w] === id) out.push(p + w)
      return out
    }
    /** Hands unclaimed pixels to the adjacent owner whose plane predicts them best, layer by layer. */
    const adopt = (owner: Int32Array, planeOf: (o: number) => Plane) => {
      let frontier = pixels.filter((p) => owner[p] < 0)
      while (frontier.length > 0) {
        const decided: number[] = []
        const rest: number[] = []
        for (const p of frontier) {
          let best = -1
          let bestError = Infinity
          for (const q of neighbours(p)) {
            if (owner[q] < 0) continue
            const error = planeOf(owner[q]).error(p % w, Math.floor(p / w), data, p * 4)
            if (error < bestError) {
              bestError = error
              best = owner[q]
            }
          }
          if (best >= 0) decided.push(p, best)
          else rest.push(p)
        }
        if (decided.length === 0) break
        for (let i = 0; i < decided.length; i += 2) owner[decided[i]] = decided[i + 1]
        frontier = rest
      }
    }
    adopt(piece, (k) => planes[k])

    // Settle the borders. A piece that grew first may have pushed a wedge into its
    // neighbour where their colours meet; now that every piece has a plane, each
    // border pixel goes to whichever adjacent plane predicts it better.
    // Only pixels on a border between pieces can move, and a move only puts its
    // neighbours on a border, so each pass looks at a short list, not the region.
    let border = pixels.filter((p) => neighbours(p).some((q) => piece[q] !== piece[p]))
    const queued = new Set<number>()
    for (let pass = 0; pass < 64 && border.length > 0; pass++) {
      const next: number[] = []
      queued.clear()
      for (const p of border) {
        const own = piece[p]
        const x = p % w
        const y = (p - x) / w
        const around = neighbours(p)
        let best = own
        let bestError = planes[own].error(x, y, data, p * 4) - 1 // must be clearly better to move
        for (const q of around) {
          if (piece[q] === own || piece[q] === best) continue
          const error = planes[piece[q]].error(x, y, data, p * 4)
          if (error < bestError) {
            bestError = error
            best = piece[q]
          }
        }
        if (best !== own) {
          piece[p] = best
          for (const q of around) {
            if (!queued.has(q)) {
              queued.add(q)
              next.push(q)
            }
          }
        }
      }
      border = next
    }

    // Settling can cut a piece in two. Take connected parts as the units from here on.
    const part = component
    const parts: { plane: Plane; pixels: number[]; x0: number; y0: number; x1: number; y1: number }[] = []
    for (const start of pixels) {
      if (part[start] >= 0) continue
      const k = piece[start]
      const index = parts.length
      const list: number[] = [start]
      part[start] = index
      let x0 = w
      let y0 = h
      let x1 = 0
      let y1 = 0
      for (let head = 0; head < list.length; head++) {
        const p = list[head]
        const x = p % w
        const y = (p - x) / w
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
        y0 = Math.min(y0, y)
        y1 = Math.max(y1, y)
        for (const q of neighbours(p)) {
          if (part[q] < 0 && piece[q] === k) {
            part[q] = index
            list.push(q)
          }
        }
      }
      parts.push({ plane: planes[k], pixels: list, x0, y0, x1, y1 })
    }
    // Parts too small to stand alone are released and adopted by a neighbour.
    const alive = parts.map((entry) => entry.pixels.length >= minPiece)
    if (alive.some((ok) => ok)) {
      parts.forEach((entry, index) => {
        if (!alive[index]) for (const p of entry.pixels) part[p] = -1
      })
      adopt(part, (index) => parts[index].plane)
    }

    // Join adjacent parts whose planes agree across both of them: the same shading,
    // cut apart only by the order in which pieces happened to grow.
    const group = parts.map((_, index) => index)
    const find = (i: number): number => {
      while (group[i] !== i) {
        group[i] = group[group[i]]
        i = group[i]
      }
      return i
    }
    const agree = (a: number, b: number): boolean => {
      for (const entry of [parts[a], parts[b]]) {
        for (const [x, y] of [
          [entry.x0, entry.y0],
          [entry.x1, entry.y0],
          [entry.x0, entry.y1],
          [entry.x1, entry.y1],
          [(entry.x0 + entry.x1) / 2, (entry.y0 + entry.y1) / 2],
        ]) {
          if (parts[a].plane.distanceTo(parts[b].plane, x, y) > tolerance / 2) return false
        }
      }
      return true
    }
    for (const p of pixels) {
      for (const q of neighbours(p)) {
        if (q < p || part[q] === part[p]) continue
        const a = find(part[p])
        const b = find(part[q])
        if (a !== b && (parts[a].plane === parts[b].plane || agree(a, b))) group[b] = a
      }
    }

    const roots = [...new Set(pixels.map((p) => find(part[p])))]
    if (roots.length < 2) {
      for (const p of pixels) {
        piece[p] = -1
        part[p] = -1
      }
      continue
    }

    // The first group keeps the region's id; the others become new regions.
    const ids = new Map<number, number>()
    roots.forEach((root, index) => ids.set(root, index === 0 ? id : regions.length + index - 1))
    const sums = new Map<number, number[]>()
    for (const root of roots) sums.set(root, [0, 0, 0, 0, 0])
    for (const p of pixels) {
      const root = find(part[p])
      labels[p] = ids.get(root)!
      const sum = sums.get(root)!
      const alpha = data[p * 4 + 3] / 255
      sum[0] += (data[p * 4] / 255) * alpha
      sum[1] += (data[p * 4 + 1] / 255) * alpha
      sum[2] += (data[p * 4 + 2] / 255) * alpha
      sum[3] += alpha
      sum[4]++
      piece[p] = -1
      part[p] = -1
    }
    roots.forEach((root, index) => {
      const [r, g, b, a, area] = sums.get(root)!
      const alpha = a / area
      const record = {
        id: ids.get(root)!,
        area,
        mean: [r / area, g / area, b / area, alpha] as [number, number, number, number],
        color: { r: (r / a) * 255, g: (g / a) * 255, b: (b / a) * 255, a: alpha },
        transparent: false,
      }
      if (index === 0) regions[id] = record
      else regions.push(record)
      changed.add(record.id)
    })
  }
  return changed
}

/** Colour as a linear function of position, one plane per channel, fitted by least squares from running sums. */
class Plane {
  private n = 0
  private sx = 0
  private sy = 0
  private sxx = 0
  private sxy = 0
  private syy = 0
  private sc = new Float64Array(4)
  private sxc = new Float64Array(4)
  private syc = new Float64Array(4)
  /** Per channel: value at the origin, slope in x, slope in y. */
  private coefficients = new Float64Array(12)

  constructor(
    private ox: number,
    private oy: number,
  ) {}

  add(x: number, y: number, data: Uint8ClampedArray, i: number): void {
    const dx = x - this.ox
    const dy = y - this.oy
    this.n++
    this.sx += dx
    this.sy += dy
    this.sxx += dx * dx
    this.sxy += dx * dy
    this.syy += dy * dy
    for (let ch = 0; ch < 4; ch++) {
      const c = data[i + ch]
      this.sc[ch] += c
      this.sxc[ch] += dx * c
      this.syc[ch] += dy * c
    }
  }

  fit(): void {
    const { n, sx, sy, sxx, sxy, syy } = this
    // Inverse of the symmetric 3x3 normal matrix by cofactors.
    const c00 = sxx * syy - sxy * sxy
    const c01 = sy * sxy - sx * syy
    const c02 = sx * sxy - sy * sxx
    const det = n * c00 + sx * c01 + sy * c02
    if (Math.abs(det) < 1e-9) {
      for (let ch = 0; ch < 4; ch++) this.coefficients.set([this.sc[ch] / n, 0, 0], ch * 3)
      return
    }
    const c11 = n * syy - sy * sy
    const c12 = sx * sy - n * sxy
    const c22 = n * sxx - sx * sx
    for (let ch = 0; ch < 4; ch++) {
      const b0 = this.sc[ch]
      const b1 = this.sxc[ch]
      const b2 = this.syc[ch]
      this.coefficients[ch * 3] = (c00 * b0 + c01 * b1 + c02 * b2) / det
      this.coefficients[ch * 3 + 1] = (c01 * b0 + c11 * b1 + c12 * b2) / det
      this.coefficients[ch * 3 + 2] = (c02 * b0 + c12 * b1 + c22 * b2) / det
    }
  }

  /** Distance between this plane's prediction and another's at a point, over all channels. */
  distanceTo(other: Plane, x: number, y: number): number {
    let squares = 0
    for (let ch = 0; ch < 4; ch++) {
      const mine = this.coefficients[ch * 3] + this.coefficients[ch * 3 + 1] * (x - this.ox) + this.coefficients[ch * 3 + 2] * (y - this.oy)
      const theirs =
        other.coefficients[ch * 3] + other.coefficients[ch * 3 + 1] * (x - other.ox) + other.coefficients[ch * 3 + 2] * (y - other.oy)
      squares += (mine - theirs) ** 2
    }
    return Math.sqrt(squares)
  }

  /** Distance between the pixel's colour and the plane's prediction, over all channels. */
  error(x: number, y: number, data: Uint8ClampedArray, i: number): number {
    const dx = x - this.ox
    const dy = y - this.oy
    let squares = 0
    for (let ch = 0; ch < 4; ch++) {
      const predicted = this.coefficients[ch * 3] + this.coefficients[ch * 3 + 1] * dx + this.coefficients[ch * 3 + 2] * dy
      squares += (data[i + ch] - predicted) ** 2
    }
    return Math.sqrt(squares)
  }
}
