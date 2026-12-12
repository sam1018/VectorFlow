import type { RasterImage, Similarity } from '../engine'
import type { MetricsRequest, MetricsResponse } from '../worker/metrics.worker'

let worker: Worker | null = null
let latest = 0
const waiting = new Map<number, (similarity: Similarity | null) => void>()

/**
 * Measures how closely an SVG matches the source image.
 *
 * The SVG text is drawn by the browser at the source's size, so the real export is
 * measured as it will actually appear, and the pixels are compared off the main
 * thread. Resolves with null when a newer measurement has been started meanwhile.
 */
export async function measureSimilarity(source: RasterImage, svg: string): Promise<Similarity | null> {
  const id = ++latest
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
