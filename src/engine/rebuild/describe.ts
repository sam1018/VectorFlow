/**
 * The pictures and tables a model is shown: crops of the original, and the same
 * crops as flat-colour traced shapes with a number on each.
 */
import type { RasterImage } from '../model/document'
import type { ShapeMap } from './shapeMap'

/** RGBA pixels, ready to be encoded as a PNG by whoever sends them. */
export interface Picture {
  kind: 'source' | 'map'
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface DescribeOptions {
  /** Shapes smaller than this get no number; they follow a neighbour later. Default 30. */
  minArea?: number
  /** Longest side of a crop, in output pixels. Default 1100. */
  maxSide?: number
}

export interface Description {
  /** Crops of the original, then the matching numbered crops, in the same order. */
  sources: Picture[]
  maps: Picture[]
  /** Indices of the shapes that carry a number. */
  numbered: number[]
  /** One line per numbered shape: number, colour, area, and where its number is drawn. */
  table: string
}

/** Digits 0 to 9, five cells wide and seven tall, row by row. */
const DIGITS = [
  '.###.#...##..###.#.###..##...#.###.',
  '..#...##....#....#....#....#...###.',
  '.###.#...#....#...#...#...#...#####',
  '.###.#...#....#..##.....##...#.###.',
  '...#...##..#.#.#..#.#####...#....#.',
  '######....####.....#....##...#.###.',
  '..##..#...#....####.#...##...#.###.',
  '#####....#...#...#...#....#....#...',
  '.###.#...##...#.###.#...##...#.###.',
  '.###.#...##...#.####....#...#..##..',
]

export function describeShapes(map: ShapeMap, image: RasterImage, options: DescribeOptions = {}): Description {
  const minArea = options.minArea ?? 30
  const maxSide = options.maxSide ?? 1100
  const { width: W, height: H, shapes } = map
  const artwork = shapes.filter((s) => s.role === 'artwork' && s.area > 0)
  if (artwork.length === 0) throw new Error('The trace holds no artwork shapes')
  const numbered = artwork.filter((s) => s.area >= minArea)

  // The area to show: every artwork shape, with a small margin.
  let x0 = W
  let y0 = H
  let x1 = 0
  let y1 = 0
  for (const s of artwork) {
    x0 = Math.min(x0, s.bbox[0])
    y0 = Math.min(y0, s.bbox[1])
    x1 = Math.max(x1, s.bbox[2])
    y1 = Math.max(y1, s.bbox[3])
  }
  x0 = Math.max(0, x0 - 12)
  y0 = Math.max(0, y0 - 12)
  x1 = Math.min(W - 1, x1 + 12)
  y1 = Math.min(H - 1, y1 + 12)
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  // Small pictures are enlarged more, so numbers fit inside small shapes.
  const longest = Math.max(w, h)
  const scale = longest <= 500 ? 4 : longest <= 800 ? 3 : 2
  const columns = Math.ceil((w * scale) / maxSide)
  const rows = Math.ceil((h * scale) / maxSide)
  const overlap = 14

  const sources: Picture[] = []
  const maps: Picture[] = []
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const left = Math.max(x0, Math.round(x0 + (column * w) / columns - overlap))
      const right = Math.min(x1, Math.round(x0 + ((column + 1) * w) / columns + overlap))
      const top = Math.max(y0, Math.round(y0 + (row * h) / rows - overlap))
      const bottom = Math.min(y1, Math.round(y0 + ((row + 1) * h) / rows + overlap))
      sources.push(sourceCrop(image, left, top, right, bottom, Math.min(scale, 2)))
      maps.push(mapCrop(map, left, top, right, bottom, scale, numbered.map((s) => s.index)))
    }
  }
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0')
  const table = numbered.map((s) => `${s.index} #${hex(s.color.r)}${hex(s.color.g)}${hex(s.color.b)} ${s.area} ${s.label[0]},${s.label[1]}`).join('\n')
  return { sources, maps, numbered: numbered.map((s) => s.index), table }
}

/** A crop of the original, enlarged by whole pixels, transparency shown over white. */
function sourceCrop(image: RasterImage, left: number, top: number, right: number, bottom: number, scale: number): Picture {
  const cw = (right - left + 1) * scale
  const ch = (bottom - top + 1) * scale
  const data = new Uint8ClampedArray(cw * ch * 4)
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      const p = ((top + Math.floor(j / scale)) * image.width + left + Math.floor(i / scale)) * 4
      const alpha = image.data[p + 3] / 255
      const q = (j * cw + i) * 4
      for (let c = 0; c < 3; c++) data[q + c] = image.data[p + c] * alpha + 255 * (1 - alpha)
      data[q + 3] = 255
    }
  }
  return { kind: 'source', width: cw, height: ch, data }
}

/** The same crop as flat shapes in their mean colours, edged in magenta, each numbered shape tagged. */
function mapCrop(map: ShapeMap, left: number, top: number, right: number, bottom: number, scale: number, numbered: number[]): Picture {
  const cw = (right - left + 1) * scale
  const ch = (bottom - top + 1) * scale
  const data = new Uint8ClampedArray(cw * ch * 4)
  const idAt = (i: number, j: number) => map.ids[(top + Math.floor(j / scale)) * map.width + left + Math.floor(i / scale)]
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      const id = idAt(i, j)
      const q = (j * cw + i) * 4
      const edge = (i + 1 < cw && idAt(i + 1, j) !== id) || (j + 1 < ch && idAt(i, j + 1) !== id)
      const c = id >= 0 ? map.shapes[id].color : { r: 255, g: 255, b: 255 }
      data[q] = edge ? 255 : c.r
      data[q + 1] = edge ? 0 : c.g
      data[q + 2] = edge ? 255 : c.b
      data[q + 3] = 255
    }
  }
  const put = (x: number, y: number, v: number) => {
    if (x < 0 || y < 0 || x >= cw || y >= ch) return
    const q = (y * cw + x) * 4
    data[q] = data[q + 1] = data[q + 2] = v
  }
  // Number tags: black digits two output pixels per cell, on a white plate with a dark rim.
  const cell = 2
  for (const index of numbered) {
    const [lx, ly] = map.shapes[index].label
    if (lx < left || lx > right || ly < top || ly > bottom) continue
    const text = String(index)
    const tw = text.length * 6 * cell - cell
    const th = 7 * cell
    const ox = Math.round((lx - left + 0.5) * scale - tw / 2)
    const oy = Math.round((ly - top + 0.5) * scale - th / 2)
    for (let y = -3; y < th + 3; y++) {
      for (let x = -3; x < tw + 3; x++) put(ox + x, oy + y, x === -3 || y === -3 || x === tw + 2 || y === th + 2 ? 60 : 255)
    }
    for (let k = 0; k < text.length; k++) {
      const glyph = DIGITS[Number(text[k])]
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (glyph[gy * 5 + gx] !== '#') continue
          for (let dy = 0; dy < cell; dy++) for (let dx = 0; dx < cell; dx++) put(ox + (k * 6 + gx) * cell + dx, oy + gy * cell + dy, 0)
        }
      }
    }
  }
  return { kind: 'map', width: cw, height: ch, data }
}
