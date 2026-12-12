import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import type { RasterImage } from '../../src/engine'

export interface Rendered {
  image: RasterImage
  png: Buffer
}

/**
 * Rasterizes an SVG string with resvg, a renderer independent of any browser,
 * scaled so the output is `width` pixels wide.
 */
export function renderSvg(svg: string, width: number): Rendered {
  const rendered = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render()
  // resvg returns premultiplied RGBA; the engine works on straight alpha.
  const data = new Uint8ClampedArray(rendered.pixels)
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a !== 0 && a !== 255) {
      data[i] = Math.round((data[i] * 255) / a)
      data[i + 1] = Math.round((data[i + 1] * 255) / a)
      data[i + 2] = Math.round((data[i + 2] * 255) / a)
    }
  }
  return {
    image: { width: rendered.width, height: rendered.height, data },
    png: Buffer.from(rendered.asPng()),
  }
}

export function groundTruthSvg(id: string): string {
  const path = fileURLToPath(new URL(`../corpus/ground-truth/${id}.svg`, import.meta.url))
  return readFileSync(path, 'utf8')
}
