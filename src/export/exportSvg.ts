import { serializeRebuild, serializeSvg, type RebuildDocument, type VectorDocument } from '../engine'

export interface ExportOptions {
  /** Readable: indented, one element per line. Minified: as small as it can be made without changing the picture or its structure. */
  format: 'readable' | 'minified'
  /** Decimal places kept in coordinates, 0 to 3. */
  precision: number
}

export const DEFAULT_EXPORT: ExportOptions = { format: 'readable', precision: 2 }

/**
 * Produces the SVG text for a document.
 *
 * Minifying uses SVGO, loaded only when asked for, with three of its default
 * steps turned off so that the file stays editable: shape ids are kept, the
 * artwork group is kept, and separate shapes are not merged into one path.
 */
export async function exportSvg(doc: VectorDocument, options: ExportOptions): Promise<string> {
  const precision = Math.min(3, Math.max(0, Math.round(options.precision)))
  if (options.format === 'readable') return serializeSvg(doc, { precision, pretty: true })
  const { optimize } = await import('svgo/browser')
  const result = optimize(serializeSvg(doc, { precision, pretty: false }), {
    multipass: true,
    floatPrecision: precision,
    plugins: [
      {
        name: 'preset-default',
        params: { overrides: { cleanupIds: false, collapseGroups: false, mergePaths: false } },
      },
    ],
  })
  return result.data
}

/**
 * Produces the SVG text for a rebuilt document: named groups, named elements, and
 * ellipses kept as ellipses. Minifying keeps ids and groups, as above.
 */
export async function exportRebuildSvg(doc: RebuildDocument, options: ExportOptions): Promise<string> {
  const precision = Math.min(3, Math.max(0, Math.round(options.precision)))
  const text = serializeRebuild(doc, { precision })
  if (options.format === 'readable') return text
  const { optimize } = await import('svgo/browser')
  const result = optimize(text, {
    multipass: true,
    floatPrecision: precision,
    plugins: [
      {
        name: 'preset-default',
        params: { overrides: { cleanupIds: false, collapseGroups: false, mergePaths: false, convertShapeToPath: false } },
      },
    ],
  })
  return result.data
}
