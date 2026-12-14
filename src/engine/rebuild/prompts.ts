/**
 * The questions put to the model. Each returns the text that goes with the pictures;
 * the pictures themselves come from `describeShapes` and from rendering a rebuild.
 *
 * The wording was arrived at by experiment. The model says what things are and how
 * many there are; it is never asked where anything is.
 */
import type { Scene } from './answers'

const SYSTEM = 'You describe illustrations for a vector drawing tool. Follow the output format exactly.'

/** The instruction sent as the system prompt with every question. */
export function systemPrompt(): string {
  return SYSTEM
}

/**
 * Objects, their parts, and which object hides which. Shown: `crops` pictures of the
 * original followed by the same `crops` pictures as numbered shapes.
 */
export function scenePrompt(table: string, crops: number): string {
  const pictures =
    crops === 1
      ? 'Image 1 is a drawing. Image 2 is the same drawing'
      : `Images 1 to ${crops} are parts of one drawing. Images ${crops + 1} to ${crops * 2} are the same parts`
  return `${pictures} after a tracing program cut it into flat-colour shapes, each outlined and numbered. The tracing program only sees colour: it knows nothing about which thing is in front of which.

Think of the drawing as solid objects in space, some in front of others: hair lies over a forehead, a sleeve covers the top of an arm, one arm crosses in front of another. An illustrator rebuilds the drawing from such objects, each drawn whole, stacked so that the nearer ones cover the farther ones.

Describe the drawing as a list of elements. Each element has one role:
- "fill": one object's base colour shape. Each object has exactly one fill. If an object is visible in several separate pieces because something crosses in front of it, it is still ONE fill listing all its pieces (a leg and its foot with a sandal strap across them are one object).
- "shadow" or "highlight": a darker or lighter patch on an object.
- "outline": the dark line around the edge of an object.
- "line": a thin line drawn on an object: a crease, a mouth, an eyelid, the line between two fingers.
Every element that is not a fill names its object's fill in "of".

Then list which object hides which, as pairs of fill names [front, back]: "front" covers part of "back", or is painted on its surface (an eye on a face). List every pair where the two objects actually touch or overlap in the picture; you need not list pairs that only follow from others.

One object cannot be both in front of and behind another. Where a real thing does both (a sandal: its sole is under the foot, its strap passes over the foot), describe it as two objects, one behind and one in front. If the tracing program gave both a single numbered shape, put that shape's number in both fills. The same applies to a small highlight the tracing program merged into a neighbouring shape of the same colour: the white shine on a pupil, merged into the white of the eye, is its own object in front of the pupil; put the eye white's shape number in both fills. These are the only cases where a number may appear twice.

Name elements in lower case with underscores, the part first and what it is last: face_fill, face_shadow, face_outline, hair_highlight, eyebrow_left_fill, pupil_left_fill, eyelid_upper_left, nose_line, sleeve_left_fill, pocket_line_left. Left and right are from the viewer's side. Every fill's name ends in "_fill". Each element also has a "group": a short name for the larger part of the subject it belongs to, such as "head", "body", "legs" or "background"; use between one and six groups.

Each line below is one shape: number, average colour, area in pixels, and the x,y of its number label in the full image.

${table}

Reply with JSON only, no prose and no code fence:
{"elements":[{"name":"shirt_fill","role":"fill","of":null,"group":"body","shapes":[4,5]},{"name":"shirt_outline","role":"outline","of":"shirt_fill","group":"body","shapes":[110,102]}],"hides":[["arm_left_fill","shirt_fill"]]}
Every number in the table must appear in an element.`
}

/** What each drawn line is and how many strokes it has. Shown: originals, then numbered shapes. */
export function linesPrompt(scene: Scene, crops: number): string {
  const listing = scene.elements
    .filter((e) => e.role === 'line' || e.role === 'outline')
    .map((e) => `${e.name} (${e.role} of ${e.of}): shapes ${e.shapes.join(', ')}`)
    .join('\n')
  return `The first ${crops === 1 ? 'image is a drawing' : `${crops} images are parts of one drawing`}. The ${crops === 1 ? 'second is' : `next ${crops} are`} the same cut by a tracing program into numbered flat-colour shapes. The shapes have already been grouped into named elements. These are the ones that hold drawn lines:

${listing}

The tracing program does not know what a line is for. It often fuses several pen strokes into one blob, or fuses a detail stroke into a part's outline (a line between two toes running into the outline of the toes). An illustrator knows what each line is and draws it as that: three short strokes between four toes, one long seam down a trouser leg.

Look at the original drawing and list every group of DETAIL lines (not the outlines that run around a part's edge). For each give:
- "name": the element's name from the list above, or a new name in the same style if the strokes are only found inside outline elements.
- "of": the fill of the object the lines are drawn on.
- "kind": "separation" (short strokes that start at a part's edge and run into it: between toes, between fingers), "seam" (a long smooth line across clothing), "arc" (a pocket opening or similar curve), "crease" (a short fold or wrinkle), or "feature" (mouth, eyelid, nose, ear detail, brow line).
- "count": how many separate pen strokes the artist drew for it in the original drawing.
- "shapes": every numbered shape that contains any part of these strokes, including shapes listed above under an outline when a stroke was fused into it.

Reply with JSON only, no prose and no code fence:
{"lines":[{"name":"toe_line_left","of":"leg_left_fill","kind":"separation","count":3,"shapes":[139,144,109]}]}`
}

/** The basic form of each filled element. Shown: the originals only. */
export function formsPrompt(scene: Scene, crops: number): string {
  const names = scene.elements
    .filter((e) => e.role === 'fill' || e.role === 'shadow' || e.role === 'highlight')
    .map((e) => `${e.name} (${e.role}${e.of ? ' on ' + e.of : ''})`)
    .join('\n')
  return `The ${crops === 1 ? 'image is a drawing' : `${crops} images are parts of one drawing`}. It has been broken down into these filled elements:

${names}

An illustrator redrawing this in a vector editor starts each element from a basic form. For every element above, say which form fits it as the whole object would look with nothing in front of it (a pupil partly under an eyelid is still round):
- "ellipse": a circle or oval, possibly tilted (a pupil, a round cheek blush, a small shine).
- "smooth": a closed curve with no sharp corners anywhere along its visible edge (a face, a forearm, a leg).
- "cornered": a form with real corners or points that must be kept (hair with pointed tufts, a collar, a hem, an eyebrow).
If unsure between smooth and cornered, say cornered.

Reply with JSON only, no prose and no code fence:
{"shapes":[{"name":"pupil_left_fill","form":"ellipse"},{"name":"hair_fill","form":"cornered"}]}`
}

/**
 * Turning what a person says about the result into fixes. Shown: the same side-by-side
 * pictures as a review.
 */
export function feedbackPrompt(listing: string, note: string, crops: number): string {
  return `${crops === 1 ? 'The image shows a drawing' : `Each of the ${crops} images shows part of a drawing`} twice: the ORIGINAL on the left and a vector REBUILT version on the right. The rebuilt version is made of these named elements, listed from back to front:

${listing}

The person using the tool has looked at the rebuilt version and says:

"${note.replace(/"/g, "'")}"

Work out which elements they mean and report what should change, as fixes. Report only what addresses their words; do not add defects of your own. Choose "fix" from this list only:
- "free_form": the element was drawn as an ellipse (or forced smooth) but should follow its real outline.
- "ellipse": the element should be a plain ellipse.
- "delete": the element should not be drawn at all.
- "in_front_of": the element should be stacked in front of the element named in "other".
- "behind": the element should be stacked behind the element named in "other".
- "thinner": the stroke should be the finer line weight.
- "part_of": the element is not a separate object; it and its details should be drawn on the object named in "other" and share that object's outline. Give the fill element of the part.
- "cannot_fix": what they ask for cannot be done with the fixes above; say why in "note".
Use element names exactly as listed. "note" is one short sentence saying what the fix does, in plain words.

Reply with JSON only, no prose and no code fence:
{"fixes":[{"element":"ear_fill","fix":"part_of","other":"face_fill","note":"..."}]}`
}

/**
 * A review of the rebuilt drawing. Shown: `crops` pictures, each with the original on
 * the left and the rebuilt version on the right. `listing` is one line per element,
 * back to front.
 */
export function reviewPrompt(listing: string, crops: number): string {
  return `${crops === 1 ? 'The image shows a drawing' : `Each of the ${crops} images shows part of a drawing`} twice: the ORIGINAL on the left and a vector REBUILT version on the right. The rebuilt version is made of these named elements, listed from back to front:

${listing}

You are reviewing the rebuilt version as an illustrator would. Find the places where it is visibly wrong compared with the original: a part with the wrong shape, something drawn that should not be there, something stacked the wrong way, a line that is too heavy. Ignore soft shading and gradients; the rebuilt version uses flat colours on purpose. Ignore differences too small to notice at normal size.

Report each defect as one fix, choosing "fix" from this list only:
- "free_form": the element was drawn as an ellipse (or forced smooth) but should follow its real outline.
- "ellipse": the element should be a plain ellipse.
- "delete": the element should not be drawn at all; it is an artefact.
- "in_front_of": the element should be stacked in front of the element named in "other".
- "behind": the element should be stacked behind the element named in "other".
- "thinner": the stroke should be the finer line weight.
- "part_of": the element is not a separate object. Its skin or material is continuous with the object named in "other", so it and its details should be drawn on that object and share that object's outline (an ear whose skin runs into the face). Give the fill element of the part.
- "cannot_fix": something is wrong or missing that none of the fixes above would repair; say what in "note".
Use element names exactly as listed. Give at most 15 fixes, most visible first. "note" is one short sentence saying what you see.

Reply with JSON only, no prose and no code fence:
{"fixes":[{"element":"pupil_right_fill","fix":"cannot_fix","other":null,"note":"..."}]}`
}
