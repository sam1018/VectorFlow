/**
 * The whole rebuild, start to finish: trace, describe the shapes to a model, build,
 * fit to the picture, and have the model review the result.
 *
 * The engine does not know how a model is reached. The caller supplies `ask`.
 */
import type { RasterImage, VectorDocument } from '../model/document'
import { parseFixes, parseForms, parseLines, parseScene, type Fix, type LineSpec, type Parsed, type Scene } from './answers'
import { buildRebuild } from './build'
import { checkScene } from './check'
import { describeShapes, type Picture } from './describe'
import { fitToPicture, type FitReport, type Form } from './fit'
import { elementsOf, type RebuildDocument } from './model'
import { feedbackPrompt, formsPrompt, linesPrompt, reviewPrompt, scenePrompt, systemPrompt } from './prompts'
import { fillMask, strokeMask, ellipsePath } from './raster'
import { buildShapeMap, splitAtNecks } from './shapeMap'

export interface Question {
  /** Which step is asking, for progress display and for caching answers. */
  step: 'scene' | 'lines' | 'forms' | 'review' | 'feedback'
  /** Unique within a run: the step, plus which attempt and whether it is a second try. For keeping answers. */
  key: string
  system: string
  pictures: Picture[]
  text: string
}

/** Sends one question to a model and returns its reply as text. */
export type Ask = (question: Question) => Promise<string>

export type RebuildStep = 'shapes' | 'scene' | 'lines' | 'forms' | 'build' | 'fit' | 'review' | 'apply'

/** One question's answer as the model gave it, kept so a run can be examined afterwards. */
export interface Reply {
  key: string
  text: string
}

export interface RebuildOptions {
  /** Ask the model to review the result and apply its fixes. Default true. */
  review?: boolean
  /**
   * How many times to describe and build the drawing; the one closest to the picture is
   * kept. The model's description varies from run to run. Default 1.
   */
  attempts?: number
  onStep?: (step: RebuildStep) => void
}

export interface RebuildResult {
  doc: RebuildDocument
  scene: Scene
  lines: LineSpec[]
  forms: Map<string, Form>
  /** Fixes the review asked for; those marked "cannot_fix" were not applied. */
  fixes: Fix[]
  fit: FitReport
  /** Mean absolute colour difference from the picture, per channel, 0 to 255. Lower is closer. */
  difference: number
  /** Decisions and dropped answer entries, in plain words. */
  notes: string[]
  /** Every answer the model gave, in the order asked. */
  replies: Reply[]
}

/** Rebuilds `image` from its trace `traced`, asking a model through `ask`. */
export async function rebuild(image: RasterImage, traced: VectorDocument, ask: Ask, options: RebuildOptions = {}): Promise<RebuildResult> {
  const notes: string[] = []
  const step = (s: RebuildStep) => options.onStep?.(s)
  const system = systemPrompt()

  step('shapes')
  const map = buildShapeMap(traced, image)
  const pieces = splitAtNecks(map, image)
  if (pieces) notes.push(`${pieces} pieces cut from one-colour shapes at narrow necks`)
  const described = describeShapes(map, image)
  const crops = described.sources.length
  const both = [...described.sources, ...described.maps]

  const replies: Reply[] = []
  const put = async (question: Question) => {
    const text = await ask(question)
    replies.push({ key: question.key, text })
    return text
  }

  /** Describes the picture, builds it and fits it, once. `tag` marks which attempt is asking. */
  const attempt = async (tag: string) => {
    const log: string[] = []
    step('scene')
    const prompt = scenePrompt(described.table, crops)
    let scene = parseScene(await put({ step: 'scene', key: `${tag}scene`, system, pictures: both, text: prompt }), map.shapes.length)
    let check = checkScene(map, scene.value)
    if (check.problems.length) {
      // Ask once more, saying what was wrong, and keep whichever answer has fewer problems.
      log.push(`The first description had problems: ${check.problems.join(' ')}`)
      try {
        const again = `${prompt}\n\nAn earlier answer to this had the problems below. Give a complete new answer that avoids them.\n${check.problems.map((p) => `- ${p}`).join('\n')}`
        const second = parseScene(await put({ step: 'scene', key: `${tag}scene-again`, system, pictures: both, text: again }), map.shapes.length)
        const recheck = checkScene(map, second.value)
        if (recheck.problems.length < check.problems.length) {
          scene = second
          check = recheck
          log.push(recheck.problems.length ? `Asked again; the second description still had problems: ${recheck.problems.join(' ')}` : 'Asked again; the second description passed.')
        } else {
          log.push('Asked again; the second description was no better, so the first was kept.')
        }
      } catch (error) {
        log.push(`Asking again failed: ${message(error)}`)
      }
    }
    log.push(...scene.problems)

    step('lines')
    let lines: LineSpec[] = []
    try {
      const parsed = parseLines(await put({ step: 'lines', key: `${tag}lines`, system, pictures: both, text: linesPrompt(scene.value, crops) }), scene.value, map.shapes.length)
      lines = parsed.value
      log.push(...parsed.problems)
    } catch (error) {
      log.push(`Line details skipped: ${message(error)}`)
    }

    step('forms')
    let forms = new Map<string, Form>()
    try {
      const parsed = parseForms(await put({ step: 'forms', key: `${tag}forms`, system, pictures: described.sources, text: formsPrompt(scene.value, crops) }))
      forms = parsed.value
      log.push(...parsed.problems)
    } catch (error) {
      log.push(`Expected forms skipped: ${message(error)}`)
    }

    const make = (fixes: Fix[]) => {
      step('build')
      const built = buildRebuild({ map, scene: scene.value, lines, fixes })
      step('fit')
      const forced = new Set(fixes.filter((f) => f.fix === 'ellipse').map((f) => f.element))
      const adjusted = new Map(forms)
      for (const f of fixes) if (f.fix === 'free_form') adjusted.set(f.element, 'cornered')
      const fitted = fitToPicture(built.doc, image, { forms: adjusted, forceEllipse: forced })
      return { built, fitted, difference: pictureDifference(fitted.doc, image) }
    }
    return { scene: scene.value, lines, forms, make, log, tag, ...make([]) }
  }

  const attempts = Math.max(1, Math.round(options.attempts ?? 1))
  let best = await attempt(attempts > 1 ? 'try1-' : '')
  for (let k = 2; k <= attempts; k++) {
    try {
      const other = await attempt(`try${k}-`)
      notes.push(`Attempt ${k} differs from the picture by ${other.difference.toFixed(2)}, against ${best.difference.toFixed(2)}; kept the ${other.difference < best.difference ? 'new' : 'earlier'} one.`)
      if (other.difference < best.difference) best = other
    } catch (error) {
      notes.push(`Attempt ${k} failed: ${message(error)}`)
    }
  }
  notes.push(...best.log)
  let { built, fitted, difference } = best
  let fixes: Fix[] = []

  if (options.review !== false) {
    step('review')
    try {
      const known = new Set(elementsOf(fitted.doc).map((e) => e.id))
      const parsed = parseFixes(await put({ step: 'review', key: `${best.tag}review`, system, pictures: reviewPictures(fitted.doc, image), text: reviewPrompt(elementListing(fitted.doc), crops) }), known)
      fixes = parsed.value
      notes.push(...parsed.problems)
      if (fixes.some((f) => f.fix !== 'cannot_fix')) {
        step('apply')
        const revised = best.make(fixes)
        // A review can make things worse; its changes are kept only if the drawing is no further from the picture.
        if (revised.difference <= difference * 1.05) ({ built, fitted, difference } = revised)
        else {
          notes.push(`The review's changes moved the drawing away from the picture (${revised.difference.toFixed(2)} against ${difference.toFixed(2)}), so they were not kept.`)
          fixes = fixes.map((f) => (f.fix === 'cannot_fix' ? f : { ...f, fix: 'cannot_fix' as const, note: `${f.note} (Tried; it made the drawing worse.)` }))
        }
      }
    } catch (error) {
      notes.push(`Review skipped: ${message(error)}`)
    }
  }
  notes.push(...built.notes)
  return { doc: fitted.doc, scene: best.scene, lines: best.lines, forms: best.forms, fixes, fit: fitted.report, difference, notes, replies }
}

/** Mean absolute colour difference between the rebuilt drawing and the picture, per channel. */
export function pictureDifference(doc: RebuildDocument, image: RasterImage): number {
  const drawn = renderRebuild(doc, 1)
  let sum = 0
  const n = Math.min(drawn.data.length, image.data.length)
  for (let p = 0; p < n; p += 4) {
    const alpha = image.data[p + 3] / 255
    for (let c = 0; c < 3; c++) sum += Math.abs(drawn.data[p + c] - (image.data[p + c] * alpha + 255 * (1 - alpha)))
  }
  return n ? sum / ((n / 4) * 3) : 0
}

/** The answers a rebuild was built from: enough to build it again with corrections, without asking anew. */
export interface Answers {
  scene: Scene
  lines: LineSpec[]
  forms: ReadonlyMap<string, Form>
}

export interface Rebuilt {
  doc: RebuildDocument
  fit: FitReport
  difference: number
  notes: string[]
}

/**
 * Builds the drawing again from answers already given, with corrections applied. No
 * model is asked. `fixes` is every correction wanted, not just the new ones.
 */
export function rebuildWithFixes(image: RasterImage, traced: VectorDocument, answers: Answers, fixes: Fix[], onStep?: (step: RebuildStep) => void): Rebuilt {
  onStep?.('shapes')
  const map = buildShapeMap(traced, image)
  splitAtNecks(map, image)
  onStep?.('build')
  const built = buildRebuild({ map, scene: answers.scene, lines: answers.lines, fixes })
  onStep?.('fit')
  const forms = new Map(answers.forms)
  for (const f of fixes) if (f.fix === 'free_form') forms.set(f.element, 'cornered')
  const fitted = fitToPicture(built.doc, image, { forms, forceEllipse: new Set(fixes.filter((f) => f.fix === 'ellipse').map((f) => f.element)) })
  return { doc: fitted.doc, fit: fitted.report, difference: pictureDifference(fitted.doc, image), notes: built.notes }
}

/** Asks the model to turn a person's note about the result into fixes. */
export async function fixesFromNote(image: RasterImage, doc: RebuildDocument, note: string, ask: Ask): Promise<Parsed<Fix[]>> {
  const pictures = reviewPictures(doc, image)
  const reply = await ask({ step: 'feedback', key: 'feedback', system: systemPrompt(), pictures, text: feedbackPrompt(elementListing(doc), note, pictures.length) })
  return parseFixes(reply, new Set(elementsOf(doc).map((e) => e.id)))
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** One line per element, back to front, saying what it was drawn as. */
export function elementListing(doc: RebuildDocument): string {
  return doc.groups
    .flatMap((group) =>
      group.elements.map((e) => {
        const kind = e.geometry.kind === 'ellipse' ? 'ellipse' : e.stroke ? `stroke ${e.stroke.width}px` : 'filled path'
        return `${e.id} [${group.id}] ${kind}`
      }),
    )
    .join('\n')
}

/** The rebuilt document drawn as RGBA pixels at `scale` pixels per unit, over white. */
export function renderRebuild(doc: RebuildDocument, scale: number): Picture {
  const width = Math.round(doc.width * scale)
  const height = Math.round(doc.height * scale)
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const win = { x: 0, y: 0, width, height, scale }
  const mask = new Uint8Array(width * height)
  for (const e of elementsOf(doc)) {
    const g = e.geometry
    const subpaths = g.kind === 'ellipse' ? [ellipsePath(g.cx, g.cy, g.rx, g.ry, g.rotation)] : g.subpaths
    if (e.stroke) strokeMask(subpaths, e.stroke.width, win, mask)
    else fillMask(subpaths, win, mask)
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue
      data[p * 4] = e.color.r
      data[p * 4 + 1] = e.color.g
      data[p * 4 + 2] = e.color.b
    }
  }
  return { kind: 'map', width, height, data }
}

/** Crops showing the original on the left and the rebuilt drawing on the right. */
export function reviewPictures(doc: RebuildDocument, image: RasterImage, maxSide = 1100): Picture[] {
  // The area the drawing covers, with a margin.
  let x0 = doc.width
  let y0 = doc.height
  let x1 = 0
  let y1 = 0
  for (const e of elementsOf(doc)) {
    const g = e.geometry
    const points = g.kind === 'ellipse' ? [{ x: g.cx - Math.max(g.rx, g.ry), y: g.cy - Math.max(g.rx, g.ry) }, { x: g.cx + Math.max(g.rx, g.ry), y: g.cy + Math.max(g.rx, g.ry) }] : g.subpaths.flatMap((sp) => [sp.start, ...sp.segs])
    for (const p of points) {
      x0 = Math.min(x0, p.x)
      x1 = Math.max(x1, p.x)
      y0 = Math.min(y0, p.y)
      y1 = Math.max(y1, p.y)
    }
  }
  x0 = Math.max(0, Math.floor(x0 - 12))
  y0 = Math.max(0, Math.floor(y0 - 12))
  x1 = Math.min(doc.width - 1, Math.ceil(x1 + 12))
  y1 = Math.min(doc.height - 1, Math.ceil(y1 + 12))
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  const scale = Math.max(w, h) <= 500 ? 3 : 2
  const drawn = renderRebuild(doc, scale)
  const gap = 20
  const rows = Math.ceil((h * scale) / maxSide)
  const out: Picture[] = []
  for (let row = 0; row < rows; row++) {
    const top = Math.max(y0, Math.round(y0 + (row * h) / rows - 14))
    const bottom = Math.min(y1, Math.round(y0 + ((row + 1) * h) / rows + 14))
    const cw = w * scale
    const ch = (bottom - top + 1) * scale
    const data = new Uint8ClampedArray((cw * 2 + gap) * ch * 4).fill(255)
    for (let j = 0; j < ch; j++) {
      for (let i = 0; i < cw; i++) {
        const src = ((top + Math.floor(j / scale)) * image.width + x0 + Math.floor(i / scale)) * 4
        const alpha = image.data[src + 3] / 255
        const left = (j * (cw * 2 + gap) + i) * 4
        for (let c = 0; c < 3; c++) data[left + c] = image.data[src + c] * alpha + 255 * (1 - alpha)
        const from = ((top * scale + j) * drawn.width + x0 * scale + i) * 4
        const right = (j * (cw * 2 + gap) + cw + gap + i) * 4
        for (let c = 0; c < 3; c++) data[right + c] = drawn.data[from + c]
      }
    }
    out.push({ kind: 'source', width: cw * 2 + gap, height: ch, data })
  }
  return out
}
