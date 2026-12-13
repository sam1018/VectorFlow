import type { RasterImage, Similarity } from '../engine'
import type { MetricsRequest, MetricsResponse } from '../worker/metrics.worker'

/** Images larger than this are compared at a reduced size, to keep the page responsive. */
const MAX_COMPARE_PIXELS = 1_000_000

/** The source image at comparison size, kept so it is only scaled once per image. */
const scaledSources = new WeakMap<RasterImage, RasterImage>()

function comparisonSource(source: RasterImage): RasterImage {
  const scale = Math.min(1, Math.sqrt(MAX_COMPARE_PIXELS / (source.width * source.height)))
  if (scale === 1) return source
  let scaled = scaledSources.get(source)
  if (!scaled) {
    const full = document.createElement('canvas')
    full.width = source.width
    full.height = source.height
    full.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(source.data), source.width, source.height), 0, 0)
    const small = document.createElement('canvas')
    small.width = Math.max(1, Math.round(source.width * scale))
    small.height = Math.max(1, Math.round(source.height * scale))
    const context = small.getContext('2d', { willReadFrequently: true })!
    context.imageSmoothingQuality = 'high'
    context.drawImage(full, 0, 0, small.width, small.height)
    scaled = { width: small.width, height: small.height, data: context.getImageData(0, 0, small.width, small.height).data }
    scaledSources.set(source, scaled)
  }
  return scaled
}

let worker: Worker | null = null
let latest = 0
const waiting = new Map<number, (similarity: Similarity | null) => void>()

/**
 * Measures how closely an SVG matches the source image.
 *
 * The SVG text is drawn by the browser, so the real export is measured as it will
 * actually appear, and the pixels are compared off the main thread. Both are taken
 * at the source's size, or at about one megapixel if the source is larger: drawing
 * a complex SVG at full size is slow enough to stall the page. Resolves with null when a newer measurement has been started meanwhile.
 */
export async function measureSimilarity(original: RasterImage, svg: string): Promise<Similarity | null> {
  const id = ++latest
  const source = comparisonSource(original)
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  let rendered: Uint8ClampedArray
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (id !== latest) return null
    const canvas = document.createElement('canvas')
    canvas.width = source.width
    canvas.height = source.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('This browser could not draw the SVG for measuring.')
    context.drawImage(image, 0, 0, source.width, source.height)
    rendered = context.getImageData(0, 0, source.width, source.height).data
  } finally {
    URL.revokeObjectURL(url)
  }

  worker ??= start()
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    const request: MetricsRequest = { id, width: source.width, height: source.height, source: source.data, rendered }
    worker!.postMessage(request, [rendered.buffer])
  })
}

function start(): Worker {
  const created = new Worker(new URL('../worker/metrics.worker.ts', import.meta.url), { type: 'module' })
  created.onmessage = (event: MessageEvent<MetricsResponse>) => {
    const resolve = waiting.get(event.data.id)
    waiting.delete(event.data.id)
    resolve?.(event.data.id === latest ? event.data.similarity : null)
  }
  return created
}
