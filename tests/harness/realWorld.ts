import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { vectorize as vtracerVectorize } from '@neplex/vectorizer'
import sharp from 'sharp'
import { compareImages, PRESETS, recommend, serializeSvg, vectorize, type Params, type RasterImage } from '../../src/engine'
import { renderSvg } from './render'
import { svgStats } from './svgStats'

const MAX_PIXELS = 4_000_000
const DATA_DIR = fileURLToPath(new URL('../../data/', import.meta.url))

interface Contender {
  name: string
  run(image: RasterImage, png: Buffer): Promise<string>
}

const engine = (name: string, params: Partial<Params>): Contender => ({
  name,
  run: async (image) => serializeSvg(vectorize(image, params).doc),
})

const CONTENDERS: Contender[] = [
  engine('VectorFlow', {}),
  { name: 'VectorFlow (Auto)', run: async (image) => serializeSvg(vectorize(image, recommend(image).params).doc) },
  engine('VectorFlow (Line art)', PRESETS.find((p) => p.id === 'line-art')!.params),
  { name: 'VTracer (default)', run: async (_image, png) => vtracerVectorize(png) },
]

/**
 * Contributed images in data/ have no ground truth, so there are no targets here:
 * only similarity to the source and the complexity of the output, side by side.
 */
export async function realWorldReport(): Promise<string> {
  // data/local/ holds images that may be tested with but not published; it is not in git.
  const list = (dir: string, prefix: string): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
          .sort()
          .map((name) => prefix + name)
      : []
  const files = [...list(DATA_DIR, ''), ...list(DATA_DIR + 'local/', 'local/')]
  if (files.length === 0) return ''

  let md = `\n## Real-world images\n\nImages from \`data/\` (and \`data/local/\`, which is not in the repository), at their own resolution. No targets apply; similarity is against the source image.\n\n`
  md += `| Image | Size | Tracer | SSIM | Mean ΔE | Visibly different | Shapes | Anchors | Bytes | ms |\n|---|---|---|---|---|---|---|---|---|---|\n`
  for (const file of files) {
    // Like the app, trace very large images at about 4 megapixels.
    const meta = await sharp(DATA_DIR + file).metadata()
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (meta.width * meta.height)))
    const sized = () => sharp(DATA_DIR + file).resize(Math.round(meta.width * scale))
    const { data, info } = await sized().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const image: RasterImage = { width: info.width, height: info.height, data: new Uint8ClampedArray(data) }
    const png = await sized().png().toBuffer()
    for (const contender of CONTENDERS) {
      try {
        const started = performance.now()
        const svg = await contender.run(image, png)
        const milliseconds = performance.now() - started
        const similarity = compareImages(image, renderSvg(svg, image.width).image)
        const stats = svgStats(svg)
        md += `| ${file} | ${info.width}×${info.height} | ${contender.name} | ${similarity.ssim.toFixed(4)} | ${similarity.meanDeltaE.toFixed(2)} | ${(similarity.fractionOver * 100).toFixed(2)}% | ${stats.shapes} | ${stats.anchors} | ${stats.bytes} | ${milliseconds.toFixed(0)} |\n`
      } catch (error) {
        md += `| ${file} | ${info.width}×${info.height} | ${contender.name} | error: ${(error as Error).message} | | | | | | |\n`
      }
    }
  }
  return md
}
