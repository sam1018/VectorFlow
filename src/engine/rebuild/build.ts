/**
 * Builds the rebuilt drawing from the traced shapes and the model's description.
 *
 * The description says which shapes make up which object, which object hides
 * which, and what the lines are. The geometry is worked out here, from pixels:
 * each object is drawn whole, continuing under whatever hides it; an outline
 * becomes a stroke on its object's own path; detail lines become open strokes.
 */
import type { RGBA, Subpath } from '../model/document'
import type { Fix, LineSpec, Scene, SceneElement } from './answers'
import { area, close, components, convexHull, dilate, distance, erode, fillHoles } from './masks'
import type { RebuildDocument, RebuildElement, Role } from './model'
import type { ShapeMap } from './shapeMap'
import { centreLines, separations, smoothOutline, type Frame, type Stroke } from './trace'

export interface BuildInput {
  map: ShapeMap
  scene: Scene
  lines?: LineSpec[]
  /** Fixes from a review, applied to the description before building. */
  fixes?: Fix[]
  /** Curve-fitting tolerance in pixels. Default 1.2. */
  tolerance?: number
}

export interface BuildResult {
  doc: RebuildDocument
  /** What the builder decided along the way, in plain words. */
  notes: string[]
}

interface Element extends SceneElement {
  /** Colour to use when the element holds no shapes of its own. */
  colorFrom?: string
}

const ROLE_ORDER: Record<Role, number> = { fill: 0, shadow: 1, highlight: 2, outline: 3, line: 4 }

export function buildRebuild(input: BuildInput): BuildResult {
  const { map } = input
  const tolerance = input.tolerance ?? 1.2
  const notes: string[] = []
  const elements: Element[] = input.scene.elements.map((e) => ({ ...e, shapes: [...e.shapes] }))
  let hides = input.scene.hides.map(([f, b]) => [f, b] as [string, string])
  const find = (name: string | null | undefined) => (name ? elements.find((e) => e.name === name) : undefined)

  // ---- Fixes from a review -------------------------------------------------------
  const thinner = new Set<string>()
  /** Parts to leave out that are not in the description: ones the builder makes itself. */
  const dropped = new Set<string>()
  const inFrontOf: [string, string][] = []
  for (const fix of input.fixes ?? []) {
    const e = find(fix.element)
    const other = find(fix.other)
    if (!e) {
      if (fix.fix === 'delete') dropped.add(fix.element)
      if (fix.fix === 'thinner') thinner.add(fix.element)
      continue
    }
    if (fix.fix === 'part_of' && other && e.role === 'fill' && other.role === 'fill') {
      for (const child of elements) {
        if (child.of !== e.name) continue
        child.of = other.name
        child.group = other.group
      }
      e.role = 'shadow'
      e.of = other.name
      e.group = other.group
      hides = hides.filter((pair) => !pair.includes(e.name))
      notes.push(`${e.name} and its details are drawn on ${other.name}`)
    } else if (fix.fix === 'delete') {
      const parent = find(e.of)
      if (parent) parent.shapes.push(...e.shapes)
      for (const child of elements) if (child.of === e.name) child.of = parent?.name ?? null
      elements.splice(elements.indexOf(e), 1)
      notes.push(`${e.name} deleted`)
    } else if ((fix.fix === 'in_front_of' || fix.fix === 'behind') && other) {
      const [front, back] = fix.fix === 'in_front_of' ? [e, other] : [other, e]
      if (front.role === 'fill' && back.role === 'fill') {
        hides = hides.filter(([f, b]) => !(f === back.name && b === front.name))
        hides.push([front.name, back.name])
      } else {
        inFrontOf.push([front.name, back.name])
      }
    } else if (fix.fix === 'thinner') {
      thinner.add(e.name)
    }
  }

  const fills = () => elements.filter((e) => e.role === 'fill')
  const hidesSet = new Set(hides.map(([f, b]) => `${f}>${b}`))
  const doesHide = (front: string, back: string) => hidesSet.has(`${front}>${back}`)

  // ---- A shape listed in two fills ----------------------------------------------
  // One traced shape holding two objects, one behind and one in front of whatever lies
  // between them. It starts with the object behind; it is split once pixels are known.
  const shared: { front: string; back: string; between: string[] }[] = []
  {
    const owners = new Map<number, string[]>()
    for (const e of fills()) for (const shape of e.shapes) owners.set(shape, [...(owners.get(shape) ?? []), e.name])
    const done = new Set<string>()
    for (const [shape, names] of owners) {
      if (names.length < 2) continue
      const [a, b] = names
      if (done.has(a + '|' + b)) continue
      done.add(a + '|' + b)
      const between = (front: string, back: string) => fills().map((e) => e.name).filter((x) => doesHide(front, x) && doesHide(x, back))
      const ab = between(a, b)
      const ba = between(b, a)
      if (!ab.length && !ba.length) {
        notes.push(`Shape ${shape} is in ${a} and ${b}, but nothing lies between them; kept in ${a}`)
        find(b)!.shapes = find(b)!.shapes.filter((n) => !find(a)!.shapes.includes(n))
        continue
      }
      const [front, back, mids] = ab.length >= ba.length ? [a, b, ab] : [b, a, ba]
      shared.push({ front, back, between: mids })
      find(front)!.shapes = find(front)!.shapes.filter((n) => !find(back)!.shapes.includes(n))
    }
  }

  // ---- Which element each shape belongs to ---------------------------------------
  const owner: (string | undefined)[] = new Array(map.shapes.length)
  for (const e of elements) for (const shape of e.shapes) owner[shape] ??= e.name
  const artwork = map.shapes.filter((s) => s.role === 'artwork' && s.area > 0)
  // Shapes too small to be numbered follow the neighbour they share most edge with.
  for (let pass = 0; pass < 5; pass++) {
    for (const s of artwork) {
      if (owner[s.index]) continue
      const near = s.neighbours.find(([j]) => map.shapes[j].role === 'artwork' && owner[j])
      if (near) owner[s.index] = owner[near[0]]
    }
  }
  const elementOf = (shape: number) => find(owner[shape])
  const add = (e: Element) => {
    elements.push(e)
    return e
  }

  // ---- What each detail line is --------------------------------------------------
  const lineSpec = new Map<string, LineSpec>()
  /** Outline shapes that also hold detail strokes: shared out by depth once pixels are known. */
  const borrowed: { line: string; shape: number; fill: string }[] = []
  for (const spec of input.lines ?? []) {
    const fill = find(spec.of)
    if (!fill || fill.role !== 'fill') continue
    let line = find(spec.name)
    if (line && line.role !== 'line') continue
    line ??= add({ name: spec.name, role: 'line', of: fill.name, group: fill.group, shapes: [] })
    for (const shape of spec.shapes) {
      const current = elementOf(shape)
      if (!current || current === line) continue
      if (current.role === 'line') owner[shape] = line.name
      else if (current.role === 'outline') borrowed.push({ line: line.name, shape, fill: fill.name })
    }
    lineSpec.set(line.name, spec)
  }

  // ---- Stacking order ------------------------------------------------------------
  // Objects: each above everything it hides; ties keep the order they were listed in.
  const objectOrder: string[] = []
  {
    const left = new Set(fills().map((e) => e.name))
    while (left.size) {
      const names = fills().map((e) => e.name).filter((n) => left.has(n))
      const pick = names.find((n) => ![...left].some((m) => m !== n && doesHide(n, m))) ?? names[0]
      if (!names.includes(pick) || [...left].some((m) => m !== pick && doesHide(pick, m))) notes.push(`"Hides" pairs contradict each other around ${pick}; placed by listing order`)
      objectOrder.push(pick)
      left.delete(pick)
    }
  }
  // Groups: a group goes above any group holding an object that one of its objects hides.
  const groupOrder: string[] = []
  {
    const groups = [...new Set(objectOrder.map((n) => find(n)!.group))]
    const above = (a: string, b: string) => hides.some(([f, k]) => find(f)?.group === a && find(k)?.group === b)
    const left = new Set(groups)
    while (left.size) {
      const names = groups.filter((g) => left.has(g))
      // Pick the group that hides the fewest groups still unplaced; ties by first appearance.
      names.sort((a, b) => [...left].filter((g) => g !== a && above(a, g) && !above(g, a)).length - [...left].filter((g) => g !== b && above(b, g) && !above(g, b)).length)
      groupOrder.push(names[0])
      left.delete(names[0])
    }
  }
  const groupRank = (g: string) => groupOrder.indexOf(g)

  // ---- Shapes the description put on the wrong object ----------------------------
  const family = (name: string | undefined): string | null => {
    const e = find(name)
    if (!e) return null
    if (e.role === 'fill') return e.name
    return (e.role === 'shadow' || e.role === 'highlight') && find(e.of)?.role === 'fill' ? e.of : null
  }
  for (const s of artwork) {
    const e = elementOf(s.index)
    if (!e) continue
    const edge = new Map<string, number>()
    for (const [j, length] of s.neighbours) {
      if (owner[j] === e.name) continue
      const f = family(owner[j])
      if (f) edge.set(f, (edge.get(f) ?? 0) + length)
    }
    const best = [...edge].sort((a, b) => b[1] - a[1])[0]
    if (!best) continue
    if ((e.role === 'shadow' || e.role === 'highlight') && e.of && !shared.some((x) => x.front === e.of)) {
      // Shading belongs to the object it lies on, if it barely touches the one it was given to.
      if (best[0] === e.of || (edge.get(e.of) ?? 0) > 0.25 * best[1] || find(best[0])!.group !== e.group) continue
      const target = elements.find((o) => o.role === e.role && o.of === best[0]) ?? add({ name: `${stem(best[0])}_${e.role}`, role: e.role, of: best[0], group: e.group, shapes: [] })
      owner[s.index] = target.name
      notes.push(`Shape ${s.index} moved from ${e.name} to ${target.name}: it lies on ${best[0]}`)
    } else if (e.role === 'line') {
      // A line that mostly runs along an object of a group in front is that object's outline.
      if (groupRank(find(best[0])!.group) <= groupRank(e.group)) continue
      const target = elements.find((o) => o.role === 'outline' && o.of === best[0])
      if (!target) continue
      owner[s.index] = target.name
      notes.push(`Shape ${s.index} moved from ${e.name} to ${target.name}: it runs along ${best[0]}`)
    }
  }

  // ---- Pixels --------------------------------------------------------------------
  let x0 = map.width
  let y0 = map.height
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
  x1 = Math.min(map.width - 1, x1 + 12)
  y1 = Math.min(map.height - 1, y1 + 12)
  const frame: Frame = { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }
  const w = frame.width
  const N = frame.width * frame.height
  const shapeAt = (p: number) => map.ids[(y0 + Math.floor(p / w)) * map.width + x0 + (p % w)]
  /** Element at each pixel, by name; undefined outside the artwork. */
  const at: (string | undefined)[] = new Array(N)
  for (let p = 0; p < N; p++) {
    const shape = shapeAt(p)
    if (shape >= 0 && map.shapes[shape].role === 'artwork') at[p] = owner[shape]
  }
  const maskOf = (name: string) => {
    const m = new Uint8Array(N)
    for (let p = 0; p < N; p++) if (at[p] === name) m[p] = 1
    return m
  }
  const maskOfAll = (names: string[]) => {
    const set = new Set(names)
    const m = new Uint8Array(N)
    for (let p = 0; p < N; p++) if (at[p] !== undefined && set.has(at[p]!)) m[p] = 1
    return m
  }
  const childrenOf = (fill: string, withOutline: boolean) => elements.filter((e) => e.of === fill && (withOutline || e.role !== 'outline')).map((e) => e.name)
  const around = (p: number): number[] => {
    const x = p % w
    return [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w].filter((q) => q >= 0 && q < N)
  }
  const lineWidth = (m: Uint8Array) => {
    const d = distance(m, frame)
    let sum = 0
    let count = 0
    for (let p = 0; p < N; p++) {
      if (!m[p]) continue
      sum += d[p]
      count++
    }
    return count ? Math.max(1, 4 * (sum / count - 0.5)) : 0
  }
  const colorOf = (e: Element): RGBA => {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (const s of artwork) {
      if (owner[s.index] !== e.name) continue
      r += s.color.r * s.area
      g += s.color.g * s.area
      b += s.color.b * s.area
      n += s.area
    }
    if (n) return { r: r / n, g: g / n, b: b / n, a: 1 }
    const from = find(e.colorFrom)
    return from && from !== e ? colorOf(from) : { r: 0, g: 0, b: 0, a: 1 }
  }

  // An outline shape that also holds detail strokes is shared out by depth: what lies well
  // inside the object is the detail line, what runs along its edge stays outline.
  // How heavy the drawing's outlines are. Several distances below are judged against it.
  const typical = lineWidth(maskOfAll(elements.filter((e) => e.role === 'outline').map((e) => e.name)))
  // "Well inside" means further in than an outline is wide: the inner half of a heavy
  // outline is still outline.
  const inside = Math.max(6, typical * 1.25)
  for (const fill of new Set(borrowed.map((b) => b.fill))) {
    const depth = distance(maskOfAll([fill, ...childrenOf(fill, true)]), frame)
    const wanted = new Map(borrowed.filter((b) => b.fill === fill).map((b) => [b.shape, b.line]))
    for (let p = 0; p < N; p++) {
      const line = wanted.get(shapeAt(p))
      if (!line || depth[p] <= inside || find(at[p])?.role !== 'outline') continue
      find(line)!.colorFrom ??= at[p]
      at[p] = line
    }
  }

  // An outline pixel far from the object it was labelled for runs along some other object.
  // One traced shape can follow the edge of two crossed arms, or, where every outline in a
  // drawing is one colour, hold the outlines of everything. Such a pixel goes to the
  // nearest object; between objects equally near, to the one in front.
  {
    const objects = fills().filter((e) => area(maskOf(e.name)) > 0)
    const stacking = (name: string) => groupRank(find(name)!.group) * 10000 + objectOrder.indexOf(name)
    const far = objects.map((o) => {
      const outside = new Uint8Array(N).fill(1)
      const surface = maskOfAll([o.name, ...childrenOf(o.name, false)])
      for (let p = 0; p < N; p++) if (surface[p]) outside[p] = 0
      return distance(outside, frame, false)
    })
    // How close counts as "running along" depends on how heavy the drawing's outlines are:
    // a pixel in the far half of a thick outline is still that outline.
    const slack = Math.max(5, typical + 1)
    const reach = Math.max(6, typical * 1.5)
    const made = new Map<string, Element>()
    for (let p = 0; p < N && objects.length > 1; p++) {
      const e = find(at[p])
      if (!e || e.role !== 'outline' || !e.of) continue
      const own = objects.findIndex((o) => o.name === e.of)
      if (own < 0) continue
      let nearest = Infinity
      for (const d of far) nearest = Math.min(nearest, d[p])
      if (far[own][p] <= nearest + slack || nearest > reach) continue
      let best = -1
      for (let k = 0; k < objects.length; k++) {
        if (far[k][p] > nearest + slack) continue
        if (best < 0 || stacking(objects[k].name) > stacking(objects[best].name)) best = k
      }
      const to = objects[best]
      let target = made.get(to.name) ?? elements.find((o) => o.role === 'outline' && o.of === to.name)
      if (!target) target = add({ name: `${stem(to.name)}_outline`, role: 'outline', of: to.name, group: to.group, shapes: [], colorFrom: e.name })
      made.set(to.name, target)
      at[p] = target.name
    }
    if (made.size) notes.push(`Outline pixels shared out among ${made.size} objects they run along`)
  }

  // Splitting a traced shape that holds two objects. The objects between them show as
  // separate pieces (a leg and its foot, between sole and strap): the front object is the
  // part of the shared shape in the gap between those pieces, and the outline pixels in
  // the gap are its edges. Where the object between is in one piece (a pupil, between the
  // eye white and its shine), the front object is what the shared shape holds inside that
  // object's hull.
  for (const { front, back, between } of shared) {
    const middle = maskOfAll(between.flatMap((f) => [f, ...childrenOf(f, false)]))
    const frontElement = find(front)!
    frontElement.colorFrom ??= back
    const pieces = components(middle, frame, 30)
    let gap = Infinity
    for (let a = 0; a < pieces.length; a++) {
      const outside = new Uint8Array(N)
      for (let p = 0; p < N; p++) outside[p] = pieces[a][p] ? 0 : 1
      const d = distance(outside, frame, false)
      for (let b = a + 1; b < pieces.length; b++) for (let p = 0; p < N; p++) if (pieces[b][p] && d[p] >= 3) gap = Math.min(gap, d[p])
    }
    if (pieces.length < 2 || gap > 60) {
      const hull = convexHull(middle, frame)
      let moved = 0
      for (let p = 0; p < N; p++) {
        if (!hull[p] || middle[p] || at[p] !== back) continue
        at[p] = front
        moved++
      }
      notes.push(`${front} cut from ${back}: ${moved} pixels inside ${between.join(', ')}`)
      continue
    }
    const radius = gap * 0.65 + 1.5
    const bridged = close(middle, frame, radius)
    const outlines = elements.filter((o) => o.role === 'outline' && (o.of === front || o.of === back))
    let backOutline = outlines.find((o) => o.of === back)
    if (!backOutline && outlines.length) backOutline = add({ name: `${stem(back)}_outline`, role: 'outline', of: back, group: find(back)!.group, shapes: [], colorFrom: outlines[0].name })
    const edge = add({ name: `${stem(front)}_edge`, role: 'line', of: front, group: frontElement.group, shapes: [], colorFrom: outlines[0]?.name })
    const outlineNames = new Set(outlines.map((o) => o.name))
    let moved = 0
    for (let p = 0; p < N; p++) {
      const inGap = bridged[p] && !middle[p]
      if (at[p] === back && inGap) {
        at[p] = front
        moved++
      } else if (at[p] !== undefined && outlineNames.has(at[p]!)) {
        at[p] = inGap ? edge.name : backOutline!.name
      }
    }
    // Any outline left outside the gap belongs to the object behind.
    for (const o of outlines) {
      if (o.of !== front) continue
      if (backOutline && backOutline !== o) backOutline.colorFrom ??= o.name
      o.of = back
    }
    notes.push(`${front} cut from ${back}: ${moved} pixels in the ${Math.round(gap)} pixel gap between pieces of ${between.join(', ')}`)
  }

  // ---- Final order of all elements -----------------------------------------------
  let order: string[] = []
  for (const group of groupOrder) {
    for (const object of objectOrder) {
      if (find(object)!.group !== group) continue
      const block = elements.filter((e) => e.of === object).sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])
      order.push(object, ...block.map((e) => e.name))
    }
    for (const e of elements) if (e.group === group && e.role !== 'fill' && !find(e.of) && !order.includes(e.name)) order.push(e.name)
  }
  for (const e of elements) if (!order.includes(e.name)) order.push(e.name)
  // A detail the review wants in front of an object goes above it and everything that hides it.
  for (const [front, back] of inFrontOf) {
    const base = find(back)?.role === 'fill' ? back : find(back)?.of
    if (!base || !order.includes(front)) continue
    const above = new Set([base])
    for (let again = true; again; ) {
      again = false
      for (const f of objectOrder) {
        if (above.has(f) || ![...above].some((x) => doesHide(f, x))) continue
        above.add(f)
        again = true
      }
    }
    order = order.filter((n) => n !== front)
    let last = -1
    order.forEach((n, k) => {
      if (above.has(n) || above.has(find(n)?.of ?? '')) last = k
    })
    order.splice(last + 1, 0, front)
  }
  const rank = new Map(order.map((n, k) => [n, k]))
  const later = (name: string) => {
    const mine = rank.get(name)!
    const m = new Uint8Array(N)
    for (let p = 0; p < N; p++) if (at[p] !== undefined && (rank.get(at[p]!) ?? -1) > mine) m[p] = 1
    return m
  }

  // ---- Geometry ------------------------------------------------------------------
  interface Drawn {
    element: RebuildElement
    group: string
    anchors: number
  }
  const drawn: Drawn[] = []
  const fillPath = new Map<string, Subpath[]>()
  const fillMaskOf = new Map<string, Uint8Array>()
  const partial = new Set<string>()
  const stroked = new Set<string>()
  const innerLines = new Map<string, Stroke[]>()
  const anchors = (paths: Subpath[]) => paths.reduce((sum, sp) => sum + sp.segs.length + (sp.closed === false ? 1 : 0), 0)
  const push = (e: Element, id: string, role: Role, paths: Subpath[], strokeWidth?: number, shares?: string, color?: RGBA) => {
    const element: RebuildElement = { id, role, of: role === 'fill' ? null : e.role === 'fill' ? e.name : e.of, color: color ?? colorOf(e), geometry: { kind: 'path', subpaths: paths } }
    if (dropped.has(id)) return
    if (strokeWidth !== undefined) element.stroke = { width: strokeWidth }
    if (shares) element.shares = shares
    drawn.push({ element, group: e.group, anchors: anchors(paths) })
  }

  for (const name of order) {
    const e = find(name)!
    const own = maskOf(name)
    if (area(own) === 0) continue

    if (e.role === 'fill') {
      const outline = maskOfAll(elements.filter((o) => o.role === 'outline' && o.of === name).map((o) => o.name))
      const hasOutline = area(outline) > 0
      // The object's surface: itself, and the shading and lines drawn on it.
      const inner = maskOfAll([name, ...childrenOf(name, false)])
      const all = new Uint8Array(N)
      for (let p = 0; p < N; p++) all[p] = inner[p] | outline[p]
      const inFront = later(name)
      // The object continues under what is in front of it, inside its hull.
      const hull = convexHull(all, frame)
      const more = new Uint8Array(N)
      for (let p = 0; p < N; p++) more[p] = hull[p] && inFront[p] ? 1 : 0
      const strokeGuess = hasOutline ? lineWidth(outline) : 0
      if (hasOutline) {
        // Under a part in front, the hidden edge is kept clear of that part's own edge, so
        // this object's stroke cannot show along it.
        const cover = new Uint8Array(N)
        for (let p = 0; p < N; p++) cover[p] = inFront[p] | all[p]
        const safe = erode(cover, frame, strokeGuess / 2 + 1.5)
        for (let p = 0; p < N; p++) if (!safe[p]) more[p] = 0
      }
      {
        // If continuing would ring-fence visible pixels of something behind (a shirt reaching
        // round the neck by way of the chin), only what lies close to the object is taken.
        const trial = new Uint8Array(N)
        for (let p = 0; p < N; p++) trial[p] = all[p] | more[p]
        const solid = fillHoles(close(trial, frame, 1.5), frame)
        const mine = rank.get(name)!
        let trapped = 0
        for (let p = 0; p < N; p++) if (solid[p] && !trial[p] && at[p] !== undefined && (rank.get(at[p]!) ?? Infinity) < mine) trapped++
        if (trapped > 30) {
          const near = dilate(all, frame, 6)
          for (let p = 0; p < N; p++) if (!near[p]) more[p] = 0
          notes.push(`${name} would enclose parts behind it; continued only close by`)
        }
      }
      for (let p = 0; p < N; p++) {
        if (more[p]) inner[p] = all[p] = 1
        if (outline[p]) inner[p] = 0
      }
      // Pieces that do not connect to the object itself are dropped.
      for (const piece of components(inner, frame)) {
        let touches = false
        for (let p = 0; p < N && !touches; p++) if (piece[p] && own[p]) touches = true
        if (touches) continue
        for (let p = 0; p < N; p++) {
          if (!piece[p]) continue
          inner[p] = 0
          if (!outline[p]) all[p] = 0
        }
      }
      // The stroke runs half an outline width outside the surface. Where a long stretch of
      // edge has no outline beside it and faces nothing, or an object of another group
      // behind (a chin against a neck), the surface is grown by one outline width, so the
      // path does not step inward there.
      let full = all
      if (hasOutline) {
        const bare = new Uint8Array(N)
        const mine = rank.get(name)!
        for (let p = 0; p < N; p++) {
          if (!inner[p]) continue
          for (const q of around(p)) {
            if (inner[q] || outline[q]) continue
            const beside = find(at[q])
            if (!beside || (beside.group !== e.group && (rank.get(beside.name) ?? Infinity) < mine)) bare[p] = 1
          }
        }
        const long = new Uint8Array(N)
        for (const piece of components(bare, frame, 30)) for (let p = 0; p < N; p++) if (piece[p]) long[p] = 1
        const grown = dilate(long, frame, strokeGuess)
        full = new Uint8Array(N)
        for (let p = 0; p < N; p++) full[p] = all[p] | grown[p]
      }
      const closed = close(full, frame, 1.5)
      const fitMask = hasOutline ? erode(closed, frame, strokeGuess / 2) : closed
      // An object can show as separate pieces that nothing hidden joins (a hand listed with
      // its arm, the rest of the arm behind another); each piece gets its own loop.
      const paths: Subpath[] = []
      for (const piece of components(fitMask, frame, 40)) {
        const path = smoothOutline(piece, frame, tolerance)
        if (path) paths.push(path)
      }
      if (!paths.length) continue
      fillPath.set(name, paths)
      fillMaskOf.set(name, fitMask)
      push(e, name, 'fill', paths)

      if (hasOutline) {
        // An outline that follows only part of the visible edge is not a stroke on the whole
        // path; it is drawn as lines where it is.
        const nearOutline = dilate(outline, frame, strokeGuess * 1.5)
        let visible = 0
        let covered = 0
        for (let p = 0; p < N; p++) {
          if (!fitMask[p] || (inFront[p] && !outline[p])) continue
          if (around(p).length === 4 && around(p).every((q) => fitMask[q])) continue
          const hidden = [p - 2 * w, p + 2 * w, p - 2, p + 2].some((q) => q >= 0 && q < N && !fitMask[q] && inFront[q] && !outline[q])
          if (hidden) continue
          visible++
          if (nearOutline[p]) covered++
        }
        if (visible && covered / visible < 0.6) {
          partial.add(name)
          notes.push(`${name}: its outline follows only ${Math.round((100 * covered) / visible)}% of the visible edge, so it is drawn as lines`)
        } else {
          // Outline pixels well inside the object are lines drawn on it (between fingers,
          // where one arm crosses the other).
          const deep = erode(closed, frame, strokeGuess * 1.25)
          const inside = new Uint8Array(N)
          for (let p = 0; p < N; p++) inside[p] = outline[p] && deep[p] ? 1 : 0
          const strokes = centreLines(inside, frame, Math.max(0.8, tolerance * 0.7), Math.round(strokeGuess * 4)).filter((s) => s.length >= strokeGuess * 3)
          if (strokes.length) innerLines.set(name, strokes)
        }
      }
    } else if (e.role === 'outline' && e.of && fillPath.has(e.of) && !partial.has(e.of)) {
      // One stroke per object, on the object's own path.
      if (stroked.has(e.of)) continue
      stroked.add(e.of)
      const width = lineWidth(maskOfAll(elements.filter((o) => o.role === 'outline' && o.of === e.of).map((o) => o.name)))
      push(e, name, 'outline', fillPath.get(e.of)!, width, e.of)
      const inside = innerLines.get(e.of)
      if (inside) push(e, `${stem(e.of)}_line_inner`, 'line', inside.map((s) => s.path), width)
    } else if (e.role === 'line' || e.role === 'outline') {
      const spec = lineSpec.get(name)
      const width = lineWidth(own)
      let strokes: Stroke[]
      if (spec?.kind === 'separation' && e.of) {
        const depth = distance(maskOfAll([e.of, ...childrenOf(e.of, true)]), frame)
        const found = separations(own, frame, spec.count, depth)
        strokes = found.main
        if (found.rest.length) push(e, `${name}_edge`, 'line', found.rest.map((s) => s.path), width)
      } else {
        const smooth = spec && (spec.kind === 'seam' || spec.kind === 'arc')
        strokes = centreLines(own, frame, smooth ? 2 : Math.max(0.8, tolerance * 0.7), spec ? 4 : 6)
        if (spec) strokes = strokes.slice(0, spec.count)
      }
      if (spec && strokes.length !== spec.count) notes.push(`${name}: ${spec.count} strokes expected, ${strokes.length} found`)
      if (strokes.length) push(e, name, 'line', strokes.map((s) => s.path), width)
    } else {
      // Shadow or highlight: tucked slightly under what is drawn later, and kept inside its
      // object so it cannot show past the object's outline.
      const inFront = later(name)
      const near = dilate(own, frame, 4)
      const full = new Uint8Array(N)
      const parent = e.of ? fillMaskOf.get(e.of) : undefined
      for (let p = 0; p < N; p++) full[p] = (own[p] || (near[p] && inFront[p])) && (!parent || parent[p]) ? 1 : 0
      const paths: Subpath[] = []
      for (const piece of components(full, frame, 12)) {
        const path = smoothOutline(piece, frame, tolerance)
        if (path) paths.push(path)
      }
      if (paths.length) push(e, name, e.role, paths)
    }
  }

  // ---- Line weights and colours --------------------------------------------------
  // A drawing uses a few line weights and a few line colours on purpose; measured per
  // element they wander. Weights snap to a main weight and, where clearly thinner, a fine
  // one. Colours close to each other become one.
  const strokes = drawn.filter((d) => d.element.stroke)
  if (strokes.length) {
    const median = (v: number[]) => v.slice().sort((a, b) => a - b)[v.length >> 1]
    const outlines = strokes.filter((d) => d.element.role === 'outline')
    // The main weight is the outlines' weight measured over the whole drawing, before they were
    // shared out among objects: a part's share of an outline is often narrower than the outline.
    const main = Math.round((typical > 0 ? typical : median((outlines.length ? outlines : strokes).map((d) => d.element.stroke!.width))) * 2) / 2
    // Only detail lines can be fine. An object's outline is the main weight by definition.
    const isFine = (d: Drawn) => d.element.role !== 'outline' && d.element.stroke!.width < 0.72 * main
    const fineOnes = strokes.filter(isFine)
    const fine = fineOnes.length ? Math.round(median(fineOnes.map((d) => d.element.stroke!.width)) * 2) / 2 : Math.round(main * 0.6 * 2) / 2
    const clusters: { sum: number[]; weight: number; members: Drawn[] }[] = []
    for (const d of strokes.slice().sort((a, b) => b.anchors - a.anchors)) {
      const c = d.element.color
      let best = -1
      let bestDistance = 30
      clusters.forEach((cluster, k) => {
        const distanceTo = Math.hypot(cluster.sum[0] / cluster.weight - c.r, cluster.sum[1] / cluster.weight - c.g, cluster.sum[2] / cluster.weight - c.b)
        if (distanceTo < bestDistance) {
          bestDistance = distanceTo
          best = k
        }
      })
      const weight = Math.max(1, d.anchors)
      if (best < 0) clusters.push({ sum: [c.r * weight, c.g * weight, c.b * weight], weight, members: [d] })
      else {
        const cluster = clusters[best]
        cluster.sum = [cluster.sum[0] + c.r * weight, cluster.sum[1] + c.g * weight, cluster.sum[2] + c.b * weight]
        cluster.weight += weight
        cluster.members.push(d)
      }
    }
    for (const cluster of clusters) {
      const color = { r: cluster.sum[0] / cluster.weight, g: cluster.sum[1] / cluster.weight, b: cluster.sum[2] / cluster.weight, a: 1 }
      for (const d of cluster.members) d.element.color = color
    }
    for (const d of strokes) {
      const wantsFine = thinner.has(d.element.id) || thinner.has(d.element.id.replace(/_edge$/, ''))
      d.element.stroke = { width: wantsFine || isFine(d) ? fine : main }
    }
  }

  const doc: RebuildDocument = {
    width: map.width,
    height: map.height,
    groups: groupOrder.map((id) => ({ id, elements: drawn.filter((d) => d.group === id).map((d) => d.element) })).filter((g) => g.elements.length > 0),
  }
  return { doc, notes }
}

/** An object's name without its "_fill" ending. */
function stem(fill: string): string {
  return fill.replace(/_fill$/, '')
}
