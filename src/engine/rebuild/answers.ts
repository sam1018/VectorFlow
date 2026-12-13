/**
 * What the model is asked for, and reading its answers. A model's reply is text that
 * should hold one JSON object; it is checked entry by entry, and anything unusable is
 * dropped with a note rather than failing the whole run.
 */
import type { Form } from './fit'
import type { Role } from './model'

const ROLES: Role[] = ['fill', 'shadow', 'highlight', 'outline', 'line']

/** One named element: some of the traced shapes, and what they are. */
export interface SceneElement {
  name: string
  role: Role
  /** Name of the fill this belongs to; null for a fill. */
  of: string | null
  /** The larger part of the subject it belongs to, such as "head". */
  group: string
  /** Numbers of the traced shapes that make it up. */
  shapes: number[]
}

/** The picture as objects: its elements, and which object hides which. */
export interface Scene {
  elements: SceneElement[]
  /** Pairs of fill names: the first covers part of the second, or is painted on it. */
  hides: [string, string][]
}

export type LineKind = 'separation' | 'seam' | 'arc' | 'crease' | 'feature'
const LINE_KINDS: LineKind[] = ['separation', 'seam', 'arc', 'crease', 'feature']

/** What one group of detail lines is, and how many strokes the artist drew. */
export interface LineSpec {
  name: string
  of: string
  kind: LineKind
  count: number
  /** Every traced shape holding part of these strokes, outlines included. */
  shapes: number[]
}

export type FixKind = 'free_form' | 'ellipse' | 'delete' | 'in_front_of' | 'behind' | 'thinner' | 'part_of' | 'cannot_fix'
const FIX_KINDS: FixKind[] = ['free_form', 'ellipse', 'delete', 'in_front_of', 'behind', 'thinner', 'part_of', 'cannot_fix']

/** One defect a reviewer found in the rebuilt drawing, as a change that can be applied. */
export interface Fix {
  element: string
  fix: FixKind
  /** The other element, for fixes that relate two. */
  other: string | null
  note: string
}

export interface Parsed<T> {
  value: T
  /** Entries that were dropped or corrected, in plain words. */
  problems: string[]
}

/** The JSON object in a reply, ignoring a code fence or stray text around it. */
export function extractJson(reply: string): unknown {
  const from = reply.indexOf('{')
  const to = reply.lastIndexOf('}')
  if (from < 0 || to <= from) throw new Error('The reply holds no JSON object')
  try {
    return JSON.parse(reply.slice(from, to + 1))
  } catch (error) {
    throw new Error(`The reply's JSON could not be read: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const name = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

function shapeNumbers(v: unknown, shapeCount: number): number[] {
  const seen = new Set<number>()
  for (const n of list(v)) if (Number.isInteger(n) && (n as number) >= 0 && (n as number) < shapeCount) seen.add(n as number)
  return [...seen]
}

/**
 * Reads the scene. A shape may be listed in two fills (one traced shape holding two
 * objects); otherwise the first element to list a shape keeps it.
 */
export function parseScene(reply: string, shapeCount: number): Parsed<Scene> {
  const raw = extractJson(reply)
  const problems: string[] = []
  const elements: SceneElement[] = []
  const names = new Set<string>()
  for (const item of list(isRecord(raw) ? raw.elements : undefined)) {
    if (!isRecord(item)) continue
    const n = name(item.name)
    const role = ROLES.find((r) => r === item.role)
    if (!n || !role) {
      problems.push(`Dropped an element with no usable name or role: ${JSON.stringify(item).slice(0, 80)}`)
      continue
    }
    if (names.has(n)) {
      problems.push(`Dropped a second element named ${n}`)
      continue
    }
    names.add(n)
    elements.push({ name: n, role, of: role === 'fill' ? null : name(item.of), group: name(item.group) ?? 'main', shapes: shapeNumbers(item.shapes, shapeCount) })
  }
  const fills = new Set(elements.filter((e) => e.role === 'fill').map((e) => e.name))
  const taken = new Map<number, SceneElement>()
  for (const element of elements) {
    if (element.role !== 'fill' && (!element.of || !fills.has(element.of))) {
      problems.push(`${element.name} names no known fill; treated as standing alone`)
      element.of = null
    }
    element.shapes = element.shapes.filter((shape) => {
      const owner = taken.get(shape)
      if (!owner) {
        taken.set(shape, element)
        return true
      }
      if (owner.role === 'fill' && element.role === 'fill') return true
      problems.push(`Shape ${shape} is in ${owner.name} and ${element.name}; kept in ${owner.name}`)
      return false
    })
    // An element takes its fill's group, so a part and its details are never split across groups.
    const parent = element.of ? elements.find((e) => e.name === element.of) : undefined
    if (parent) element.group = parent.group
  }
  const hides: [string, string][] = []
  for (const pair of list(isRecord(raw) ? raw.hides : undefined)) {
    const [front, back] = list(pair).map(name)
    if (front && back && front !== back && fills.has(front) && fills.has(back)) hides.push([front, back])
    else problems.push(`Dropped an unusable "hides" pair: ${JSON.stringify(pair).slice(0, 80)}`)
  }
  if (fills.size === 0) throw new Error('The reply describes no objects')
  return { value: { elements, hides }, problems }
}

export function parseLines(reply: string, scene: Scene, shapeCount: number): Parsed<LineSpec[]> {
  const raw = extractJson(reply)
  const problems: string[] = []
  const fills = new Set(scene.elements.filter((e) => e.role === 'fill').map((e) => e.name))
  const value: LineSpec[] = []
  for (const item of list(isRecord(raw) ? raw.lines : undefined)) {
    if (!isRecord(item)) continue
    const n = name(item.name)
    const of = name(item.of)
    const kind = LINE_KINDS.find((k) => k === item.kind)
    const count = Number(item.count)
    if (!n || !of || !fills.has(of) || !kind || !(count >= 1)) {
      problems.push(`Dropped an unusable line entry: ${JSON.stringify(item).slice(0, 80)}`)
      continue
    }
    value.push({ name: n, of, kind, count: Math.round(count), shapes: shapeNumbers(item.shapes, shapeCount) })
  }
  return { value, problems }
}

export function parseForms(reply: string): Parsed<Map<string, Form>> {
  const raw = extractJson(reply)
  const problems: string[] = []
  const value = new Map<string, Form>()
  for (const item of list(isRecord(raw) ? raw.shapes : undefined)) {
    if (!isRecord(item)) continue
    const n = name(item.name)
    const form = (['ellipse', 'smooth', 'cornered'] as Form[]).find((f) => f === item.form)
    if (n && form) value.set(n, form)
    else problems.push(`Dropped an unusable form entry: ${JSON.stringify(item).slice(0, 80)}`)
  }
  return { value, problems }
}

/** Reads a review. Fixes naming elements that are not in `known` are dropped. */
export function parseFixes(reply: string, known: ReadonlySet<string>): Parsed<Fix[]> {
  const raw = extractJson(reply)
  const problems: string[] = []
  const value: Fix[] = []
  for (const item of list(isRecord(raw) ? raw.fixes : undefined)) {
    if (!isRecord(item)) continue
    const element = name(item.element)
    const fix = FIX_KINDS.find((k) => k === item.fix)
    const other = name(item.other)
    const needsOther = fix === 'in_front_of' || fix === 'behind' || fix === 'part_of'
    if (!element || !fix || !known.has(element) || (needsOther && (!other || !known.has(other)))) {
      problems.push(`Dropped an unusable fix: ${JSON.stringify(item).slice(0, 100)}`)
      continue
    }
    value.push({ element, fix, other: needsOther ? other : null, note: typeof item.note === 'string' ? item.note : '' })
  }
  return { value, problems }
}
