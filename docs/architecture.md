# VectorFlow Studio: Architecture

This document turns the [design brief](design-brief.md) into concrete engineering decisions. The brief says what the product should do; this says how v1 will be built, what is deferred, and how we will know it works.

Status: all six milestones (0 to 5) are implemented; section 13 records what was built, what changed from this plan, and what is still missing. The rest is proposed. Numeric targets are starting points to be tuned against the test corpus.

## 1. Decisions at a glance

| Topic | Decision |
|---|---|
| v1 scope | Flat and gradient-aware reconstruction with an Auto mode. Line-art centrelines, AI mode and layer editing are deferred (section 11). |
| Engine | Pure TypeScript on typed arrays, no DOM access, runs unchanged in a Web Worker and in Node. No WebAssembly in v1. |
| Engine output | A typed `VectorDocument`, not an SVG string. The serializer, X-Ray view, statistics and inspector all read the same document. |
| Segmentation | Piecewise-smooth: regions are grown by local colour continuity, so a gradient is one region from the start. |
| Topology | Planar map. Every boundary between two regions is traced and curve-fitted exactly once and shared by both. |
| Curve fitting | In-house corner detection plus Schneider cubic fitting. |
| Third-party code | The core pipeline (segmentation, boundary tracing, curve and fill fitting) is owned in-house. Libraries are used around it, and existing tracers serve as test baselines (section 2.1). |
| Gradients | Linear (multi-stop) and concentric radial, fitted in sRGB because that is the space SVG interpolates in. |
| Colour distances | Oklab for all perceptual comparisons. |
| Testing | Ground-truth corpus: hand-written SVGs rasterized to PNG, vectorized, then compared. Built first, before the engine. |
| Cancellation | Cooperative yielding inside the worker, with terminate-and-respawn as the fallback. |

## 2. Repository layout

```
src/
  engine/        pure pipeline: no DOM, no React, no worker APIs
    stages/      one file per pipeline stage
    model/       VectorDocument types, params, presets
    svg/         serializer
    metrics/     similarity and geometric error
    rebuild/     AI rebuild: shape map, questions, builder, fitting (added after v1)
  ai/            reaching Claude: local server client, API-key client, models
  worker/        message protocol, job runner, stage cache
  ui/            React app: panels, canvas, store
server/          dev and preview server endpoints that pass questions to Claude Code
tests/
  corpus/        ground-truth SVGs and real-world rasters
  engine/        stage unit tests and corpus acceptance tests
docs/
```

`src/engine` gets its own `tsconfig` with `lib: ["ES2022"]` and no DOM types, so an accidental DOM dependency fails to compile. This is what keeps the engine independently testable.

Tooling: Vite, React, TypeScript, Tailwind CSS, Zustand for state, Vitest for tests, `@resvg/resvg-js` (dev only) to rasterize SVGs in Node, SVGO for minified export, and, since the AI rebuild, `@anthropic-ai/sdk` for the API-key route to Claude.

### 2.1 Third-party library policy

**Own the core pipeline.** An existing tracer is a sealed pipeline: pixels in, finished paths out. The three things meant to set VectorFlow apart all happen inside that pipeline, so they cannot be added from outside:

- Gradient-aware segmentation. Tracers that cluster by colour first have already banded the gradient by the time any later step runs.
- Shared boundaries. Tracers that outline each shape independently never give neighbours the same geometry.
- Corner and tangent constraints at junctions, which need access to the curve fitter's internals.

Candidates considered for the core, and why each is not used there:

| Library | Reason |
|---|---|
| Potrace | Two-colour only; GPL, which would force this project's licence |
| VTracer | Capable colour tracer, but no gradient fitting and no shared edges |
| imagetracerjs | Unmaintained; traces each colour layer independently |
| OpenCV.js | Primitives, not a tracer; multi-megabyte download; its contour finder works per region |
| Paper.js | Has curve simplification, but expects a canvas and exposes no junction-tangent control |

**Use libraries everywhere else.** Anything that is not a differentiator should come from a maintained dependency: SVGO for minified export, resvg for rendering in tests, and the usual UI and build tooling. A small, well-scoped library for a primitive inside the pipeline is acceptable when it is maintained, permissively licensed, runs in a worker, and does not hide a step we need to control.

**Use existing tracers as baselines.** The brief claims better results than conventional tracers, so that claim is measured (section 8). Baseline tools run only as development-time external programs. They are never bundled or linked into the app, so their licences do not affect it.

This is a v1 position, not a permanent rule. If a stage proves hard to get right and a library does it well, that stage can be swapped, since every stage is a pure function behind a typed interface.

## 3. Engine contract

```ts
interface RasterImage { width: number; height: number; data: Uint8ClampedArray } // RGBA, not premultiplied

function vectorize(
  image: RasterImage,
  params: Params,
  ctl: { signal: AbortSignal; onProgress(stage: StageId, fraction: number): void }
): Promise<VectorResult>

interface VectorResult {
  doc: VectorDocument
  stats: Stats            // anchors, paths, gradients, flat colours, byte size
  fit: FitReport          // per-shape geometric error, shapes flagged as approximated
  timings: Record<StageId, number>
}
```

`VectorDocument`:

```ts
interface VectorDocument {
  width: number; height: number
  gradients: Gradient[]          // linear | radial, absolute coordinates, sRGB stops with opacity
  shapes: Shape[]                // in paint order, back to front
}
interface Shape {
  id: string                     // stable within one run
  fill: { kind: 'flat'; color: RGBA } | { kind: 'gradient'; ref: number }
  subpaths: Segment[][]          // first is the outer loop, the rest are holes (even-odd)
  role: 'artwork' | 'background'
  visible: boolean
  approximated: boolean          // true when no clean model fit and a fallback was used
  fitError: { max: number; rms: number }   // px
}
type Segment = { t: 'L'; x: number; y: number } | { t: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
```

Because the document holds only numbers and enums, there is no injection surface in generated SVG. The UI renders it as React SVG elements, never through `innerHTML`.

## 4. Pipeline

Each stage is a pure function from the previous stage's output and a subset of `Params`. Long loops check the abort signal and yield roughly every 16 ms.

### S0. Decode and normalize (main thread)

- Decode with `createImageBitmap`, read pixels through an `OffscreenCanvas`.
- Working resolution is capped at 4 megapixels. Larger images are downscaled for processing and the UI says so. Files over 50 MB or 64 megapixels are rejected with a clear message.
- The original file and decoded bitmap are kept untouched for the whole session.

### S1. Preprocess

- Convert to Oklab once and keep both sRGB and Oklab buffers.
- Optional edge-preserving denoise (bilateral filter), strength set by the Denoise control. Off by default for clean artwork; Auto turns it on when it detects JPEG-style noise.
- Alpha is carried as a fourth channel throughout. White is never treated as transparent.

### S2. Analysis (Auto mode)

Rule-based and inspectable, not a black box. It measures: distinct colours after coarse quantization, the share of pixels in smooth but non-constant areas, edge density, noise level, and whether alpha is present. From these it picks a preset and reports why (for example "62% of pixels lie in smooth colour ramps, so Smooth Gradient Art").

### S3. Segmentation

The goal is regions that are each either flat or one smooth colour ramp.

1. **Smooth components.** Union-find over 4-connected neighbours: two pixels join when their Oklab difference is under a small local threshold. A flat area and a gradient both come out as a single component, because a gradient changes slowly between neighbours while a real edge jumps. This is what removes the circular dependency in the brief, where colour clustering would band a gradient before gradient detection sees it.
2. **Region adjacency graph.** Each region carries moment sums (position, colour and their products), so the least-squares fit of a colour model to any union of regions is computed in constant time.
3. **Merging.** A priority queue merges adjacent regions while the merged region still fits a single model within the threshold set by Region Merging. This reunites flat areas split by noise and gradients that arrived pre-banded.
4. **Anti-aliasing cleanup.** Boundary pixels are blends of their two neighbours and show up as thin sliver regions. They are dissolved into the neighbour they are closer to, and the blend ratio is kept as a coverage estimate for sub-pixel boundary placement in S5.
5. **Small regions.** Anything under the Detail threshold is merged into its most similar neighbour.
6. **Palette limit.** The mean colours of flat regions are clustered in Oklab, weighted by area, down to the Colours limit. Gradient regions are exempt, so the limit cannot destroy gradients.

Output: a label map (`Int32Array`) and a region table. Fully transparent pixels form real regions that later emit no path.

### S4. Planar map

- Boundaries are traced along the cracks between pixels. Junctions are pixel corners where three or more regions meet.
- An **edge** is the chain of crack segments between two junctions, or a closed loop with none. Each edge knows its left and right region.
- A **face** is a region's outer loop plus hole loops, each a sequence of edges used forwards or reversed.

Since both neighbours reference the same edge, they get identical geometry after fitting. Gaps and overlaps between adjacent shapes cannot occur by construction.

### S5. Curve fitting

Per edge, once:

1. **Sample points.** Use the midpoints of crack segments instead of pixel corners. A 45° staircase becomes exactly collinear and other slopes lose most of their jaggedness. In Balanced and Maximum quality, points are then shifted by the coverage estimates from S3 for sub-pixel accuracy.
2. **Corners.** A point is a corner when the turning angle over a short window exceeds Corner Threshold. Junctions are always corners.
3. **Fit between corners.** Try a straight line first. Otherwise fit cubics with Schneider's algorithm, splitting at the point of maximum error until every piece is within Tolerance. Joins that are not corners share a tangent (G1).
4. **Topology check.** Fitted edges that share a face are tested for intersection. Offenders are refitted at half the tolerance, up to three times, then fall back to their polyline. Aggressive simplification can therefore never break holes or make shapes cross.

The maximum and RMS deviation of each fit are recorded; they are the geometric error shown in the quality report.

### S6. Fill fitting

Per region, choose the simplest model whose residual is within the Gradient Sensitivity threshold:

1. **Flat.** Mean colour.
2. **Linear.** The gradient axis is the dominant eigenvector of the region's colour structure tensor (the sum of local colour-gradient outer products). A second eigenvalue near zero confirms that colour varies along one axis only. Pixels are projected onto the axis into a 1-D colour profile, which is simplified to at most Gradient Complexity stops.
3. **Radial.** Each pixel's local colour gradient points along a line through the centre, so the centre is the least-squares intersection of those lines, a 2×2 linear solve. The colour profile over radius gives the stops. Maximum quality refines the centre numerically.
4. **No fit.** Split the region in two by colour and position and retry, to a depth of three. If it still fails, emit flat bands and set `approximated`, which the quality report surfaces. Nothing is substituted silently.

Fitting is done in gamma-encoded sRGB, since SVG interpolates stops there. Gradients use `gradientUnits="userSpaceOnUse"` with absolute coordinates, and identical definitions are shared. Alpha is fitted as a fourth channel and written as `stop-opacity` or `fill-opacity`.

Not representable in SVG and out of scope: mesh-like gradients whose direction changes within one shape. They go through step 4.

### S7. Assembly and paint order

- One shape per region, holes as even-odd subpaths. Transparent regions emit nothing, so the counter of a letter O stays a real hole.
- **Stacked output (default).** When a hole is completely covered by opaque shapes, the parent drops that hole and is painted underneath. This removes the hairline seams renderers draw between abutting anti-aliased shapes. Holes under semi-transparent shapes are kept, because the parent would show through.
- **Seam guard.** Side-by-side neighbours cannot underlap, so they get a 0.4 px stroke in their own fill. On by default; a Cutout export option turns off both stacking and strokes for users who want pure abutting geometry. The default will be revisited once the corpus metrics show how visible the seams are.
- **Background.** The region or regions covering most of the image border are marked `role: 'background'`. Background Removal and Ignore White only toggle `visible` on shapes, so they are instant and reversible without rerunning the pipeline.

### S8. Serialization

- In-house serializer from `VectorDocument`: clean `viewBox`, correct dimensions, gradients in `<defs>`, shapes in paint order with stable ids, configurable precision (default two decimals).
- Formatted export comes straight from the serializer.
- Minified export runs SVGO with a pinned configuration that keeps ids, groups and the `viewBox` and does not merge paths. The exact plugin names are to be checked against the installed SVGO version.
- No raster data is ever embedded.

## 5. Controls

The brief lists several controls that would drive the same underlying quantity. v1 exposes seven sliders and three toggles, each mapped to one parameter.

| v1 control | Parameter | Stage | Replaces in the brief |
|---|---|---|---|
| Detail | minimum region area | S3 | Minimum Shape Size, Minimum Region Area, Speckle Filter |
| Tolerance | maximum curve deviation, px | S5 | Node Reduction, Curve Accuracy, Path Smoothness |
| Corner Threshold | turning angle, degrees | S5 | Corner Threshold |
| Colours | flat palette size, 2 to 32 | S3 | Colour Palette Limit |
| Region Merging | merge residual threshold | S3 | Region Merging, Edge Preservation |
| Gradient Sensitivity | residual allowed for a gradient model; zero disables gradients | S6 | Gradient Sensitivity |
| Gradient Complexity | maximum stops, 2 to 8 | S6 | Gradient Complexity |
| Denoise (toggle + strength) | bilateral filter | S1 | Noise Filter |
| Remove Background (toggle) | hide background shapes | S7 | Background Removal, Ignore White |
| Preserve Transparency (toggle) | keep alpha channel | S1 to S7 | Preserve Transparency, Preserve Alpha Gradients |

Presets are parameter bundles: Flat Logo, Minimal Icon, Smooth Gradient Art, High-Fidelity Illustration. Any control can be changed afterwards. Line art in v1 is traced as filled outlines through the flat path; a centreline preset is deferred.

Quality levels: Fast Preview (half resolution, no sub-pixel step), Balanced (default), Maximum (sub-pixel boundaries, numerical refinement of radial fits, tighter internal thresholds).

## 6. Worker and job model

One dedicated module worker owns the engine.

| Direction | Message |
|---|---|
| to worker | `load {imageId, pixels}` (transferred), `run {jobId, params, quality}`, `cancel {jobId}` |
| from worker | `progress {jobId, stage, fraction}`, `result {jobId, result}`, `error {jobId, code, message}` |

- **Stage cache.** Each stage's output is cached under a hash of the parameters it depends on. Changing Tolerance reruns S5 onward only; toggling background visibility reruns nothing.
- **Cancellation.** The engine yields regularly, so a `cancel` message is seen within a frame or so and aborts cleanly, keeping the cache. If the worker has not acknowledged within 500 ms it is terminated and respawned, and the image is sent again.
- **Superseding.** A new `run` cancels the one in flight. Slider drags are debounced and use Fast Preview until release.
- **Errors.** Typed codes (`decode-failed`, `too-large`, `out-of-memory`, `internal`) with user-facing messages. A failed run never discards the previous result.

## 7. Quality measurement

Reported in the app and asserted in tests.

- **Visual similarity.** The exported SVG string is rendered through an `<img>` onto a canvas on the main thread, so the real output is measured, not a second renderer's interpretation. Metrics: SSIM on luminance, mean Oklab ΔE, and the share of pixels whose ΔE exceeds a just-noticeable threshold.
- **Geometric error.** Maximum and RMS distance in pixels from boundary samples to fitted curves, from S5.
- **Complexity.** Anchors, paths, gradients, flat colours, byte size.

The UI labels similarity as measured at source resolution in the current browser, not as an absolute. The last several runs are kept as snapshots with their settings and metrics for the fidelity versus complexity comparison.

## 8. Test corpus and acceptance criteria

Built in milestone 0, before any engine stage.

**Ground-truth set.** Hand-written SVGs rendered to PNG with resvg at 256 px and 1024 px: rectangle, circle, rounded icon, flat multi-colour logo, letter O on transparency, nested shapes, anti-aliased diagonals, two-stop linear gradient, multi-stop linear gradient, radial gradient, gradient shape over flat background, semi-transparent overlay.

**Real-world set.** A handful of JPEG and PNG artworks with compression noise. No ground truth; similarity and complexity are tracked for regressions only.

**Starting targets for the ground-truth set at 1024 px, Balanced:**

| Property | Target |
|---|---|
| Visual similarity | SSIM at least 0.97, and at most 2% of pixels over the ΔE threshold |
| Anchor count | at most 1.5× ground truth; rectangle exactly 4; circle at most 8 |
| Shape count | equal to ground truth, so no banding and no slivers |
| Gradients | same count and type as ground truth; linear angle within 2° |
| Topology | holes preserved; no self-intersections |
| Independent render | exported SVG rasterized by resvg in Node matches the browser-measured similarity within a small margin |
| Speed | 1024×1024 in under 3 s Balanced and under 0.5 s Fast Preview on a mid-range laptop. For reference, VTracer takes about 35 ms and Potrace about 40 ms per image natively |

**Baselines.** The same corpus is run through VTracer (default and photo presets) and Potrace (two-colour cases only, default settings), and the same metrics are recorded: similarity, anchors, shapes and byte size. They run from npm packages as development dependencies: `@neplex/vectorizer` for VTracer and `potrace`, a JavaScript port. Results are reported side by side, including the cases where a baseline wins.

First measurements at 1024 px (M0):

- **Flat artwork.** The baselines already meet the similarity target on every flat case. Their weakness is anchor count: VTracer uses 55 anchors for a circle and 147 for a ten-point star, against a ground truth of 8 and 14. Potrace is far leaner (13 and 24) but still over the target on three of its four cases.
- **Gradients.** VTracer does not band clean gradients as expected; it collapses each one into a single flat fill, at every colour-layer setting tried. Similarity then fails badly, with 35% to 100% of pixels visibly wrong.

So the bar for VectorFlow is: match the baselines' similarity on flat artwork with several times fewer anchors, and pass the gradient cases, which no baseline does.

Corpus tests run in Vitest under Node and in CI on every push. A metrics table is written per run so regressions are visible in review.

## 9. User interface

- **State.** One Zustand store: source image, params, job state, current document, snapshots, selection, and view state (zoom, pan, compare mode, X-Ray toggles).
- **Viewport.** The raster (canvas) and the vector (inline SVG rendered from the document) sit in one transformed container, so zoom and pan are identical by construction. Compare modes: side by side, draggable slider (clip path), onion skin (opacity).
- **X-Ray.** An overlay drawn from the same `VectorDocument` segments: outlines, anchors, control handles, each toggleable, with non-scaling strokes. Above roughly five thousand anchors the overlay switches to canvas drawing.
- **Layout.** As in the brief: top toolbar, controls on the left, canvas in the centre, and shapes, palette, gradient inspector, statistics and quality report on the right. Dark theme, desktop first.
- **Inspector in v1.** Select and highlight a shape, view its fill or gradient, change a fill colour, hide or show it. These edits live in an overlay on the document and are reset, with a warning, when the pipeline reruns upstream of S7.
- **Undo and redo.** Parameter changes and inspector edits, as snapshots.

## 10. Deviations from the brief

| Brief | v1 | Reason |
|---|---|---|
| Five strategies | Flat, Gradient-aware, Auto; High-Fidelity is a preset | The pipeline is one adaptive path; separate strategies would duplicate it |
| Line-art strategy | Filled outlines only | Centreline tracing is a separate algorithm (skeletonization and stroke fitting) |
| AI reconstruction producing geometry | Not in v1. Built afterwards as the AI rebuild, in which the model names and orders the traced shapes and the engine works out all geometry; see "After v1: AI rebuild" | Model-generated paths are approximate and cannot meet the fidelity targets |
| Anthropic requests through a secure backend | No backend. Claude is reached through the Claude Code login on the machine serving the app, or directly with the user's own API key | The app is used locally for now, and neither route puts a credential of the project's in the frontend |
| Overlapping controls | Seven sliders, three toggles | One control per parameter, so each has a visible, distinct effect |
| Rename, reorder, merge colours, lock colours | Deferred | Needs stable shape identity across reruns, which v1 does not have |
| Meaningful `<g>` groups | Single artwork group in paint order for a trace; named groups and named parts in an AI rebuild | Semantic grouping needs a model's reading of the picture |
| OpenCV.js, Potrace, Paper.js as candidate dependencies | Not used in the core pipeline; VTracer and Potrace are used as test baselines | None of them supports gradient fitting or shared boundaries, and those cannot be added from outside (section 2.1) |
| WebAssembly | Not in v1 | Decide from profiling, not in advance |
| Testing in the last phase | First milestone | The engine is the product and needs a measurable target from day one |

## 11. Milestones

| | Deliverable | Done when |
|---|---|---|
| M0 (done) | Scaffold, corpus, metrics harness, baseline runs, CI | Corpus renders, metrics run, baseline numbers are recorded, and a trivial tracer fails the targets visibly |
| M1 (done) | Flat pipeline: S1, S3 without gradients, S4, S5, S7, S8 | Flat corpus meets similarity, anchor and topology targets |
| M2 (done) | Gradients and alpha: S6, stacked output, seam guard | Gradient corpus meets count, type and angle targets |
| M3 (done) | Studio: import, worker, controls, compare modes, X-Ray, statistics | Every control changes real output; the UI stays responsive during runs |
| M4 (done) | Export, quality inspector, run snapshots | Exports pass the independent render check |
| M5 (done) | Auto mode, presets, large-image and performance hardening | Speed targets met; Auto picks the expected preset across the corpus |
| Later | Centreline line art and AI assistance (both since built; see section 13), layer editing, elliptical and focal radial gradients, WebAssembly | |

## 12. Risks

- **Soft edges.** Blurry boundaries can let smooth-component growth leak between regions. Mitigation: an edge-strength barrier in S3 step 1, tested with deliberately blurred corpus images.
- **Noisy sources.** JPEG noise produces very many initial regions and slows merging. Mitigation: denoise in S1 and a coarse pre-quantization cap on region count.
- **Seams.** The stacked and seam-guard defaults are judgement calls until measured.
- **Radial fits.** Off-centre and elliptical gradients will land in the fallback path in v1 and be flagged as approximated.
- **JavaScript performance.** If segmentation misses the speed targets, S3 is the first candidate for WebAssembly.

## 13. Implementation status

### Milestone 1: flat pipeline

Built: denoise (S1), flat segmentation (S3), planar map (S4), sub-pixel sampling and curve fitting (S5), assembly with hole dropping (S7), on top of the serializer from M0. The engine is `vectorize(image, params)` in `src/engine`.

**Result on the flat corpus.** All eight flat cases meet every target at both 256 px and 1024 px, and CI enforces this. At 1024 px the anchor count equals the ground truth on all eight.

| Case at 1024 px | Ground truth | VectorFlow | VTracer | Potrace |
|---|---|---|---|---|
| rect | 8 | 8 | 8 | 12 |
| circle | 8 | 8 | 55 | 13 |
| rounded-icon | 12 | 12 | 87 | 18 |
| star | 14 | 14 | 147 | 24 |
| flat-logo | 15 | 15 | 109 | n/a |
| nested | 20 | 20 | 173 | n/a |
| letter-o | 8 | 8 | 74 | n/a |
| alpha-overlay | 12 | 12 | 159 | n/a |

Similarity (SSIM 0.997 to 1.000) is above VTracer on every flat case and level with Potrace on the four cases Potrace can attempt. The gradient cases still fail, as expected before M2: gradients come out as flat fills.

The thresholds behind these numbers were tuned on this corpus, which is small and geometric. Matching it exactly shows the approach works on clean artwork; it does not show how it generalizes.

**Result on real images.** See "Thin features" below for current numbers; at the end of milestone 1 the engine lost thin outlines and trailed VTracer on the one image then available.

**Speed.** About 0.1 s for a 1024×1024 corpus image and 0.15 s for the cartoon (0.35 s with denoising), in Node on an Apple-silicon laptop. That is well inside the 3 s target, and slower than the native baselines.

### What changed from the plan

- **Default tolerance is 0.4 px, not tighter.** Renderers quantize anti-aliasing coverage (resvg to quarter-pixel steps on shallow edges), which puts about ±0.125 px of noise on the boundary samples. A tolerance below that noise splits curves needlessly. Straight-run detection allows 0.15 px for the same reason.
- **Join tangents come from the fitted curves, not from the samples.** Estimating a tangent from a few noisy samples tilts it enough to ruin a long arc. Each cubic is fitted with a free far end and the next one continues in its direction.
- **Corners are placed by intersecting their two sides**, each side fitted over its whole length. Samples next to a corner are discarded, more of them the sharper the corner.
- **Junction handling is new (not in the original plan).** Edges a few pixels long between two junctions are collapsed, so four regions meeting at a point share one vertex; each junction is then moved to where its incoming edges intersect.
- **Hole dropping moved from M2 to M1**, because the anchor targets for nested shapes need it.
- **Smooth closed loops get at least four curves**, starting from their rightmost point, so a circle has anchors on its extremes.
- **Straight runs give a few samples back to the neighbouring curve** when that lets the curve fit in fewer pieces. A run found by "straight within tolerance" overshoots slightly into the curve.
- **`vectorize` is synchronous.** The asynchronous, cancellable contract in section 3 arrives with the worker in M3.
- **`sharp` is a development dependency**, to decode the images in `data/`.

### Not done yet

- **Thin features as strokes.** Hairlines are now kept (see below), but as filled outlines. A line a pixel wide would be better as a stroked centreline, which is the deferred line-art work.
- **Small text and tiny details.** Letters a few pixels tall are only partly recovered.
- **Intersection check (S5 step 4).** Fitted edges are not yet tested against each other, so a very loose tolerance could make neighbouring shapes cross.
- **Quality levels**: only the Balanced behaviour exists.
- **More real images.** Four images are a start, not a test set, and only one of them can be published.


### Thin features (after milestone 1)

Milestone 1 required every region to contain a 2×2 block of near-identical pixels, so lines a pixel or two wide vanished and noisy outlines broke into dashes. Segmentation now works in these steps:

1. **Cores**, as before: components of near-identical pixels that contain a 2×2 block.
2. **Capped growth.** Cores spread over pixels that plainly match them. An outline with only patches of clean core reaches along its length here.
3. **Thin-feature seeding.** A remaining pixel is foreign when it is neither a blend of nearby cores nor, along each of four directions, a blend of the pixels three steps away on either side. Anti-aliasing and soft edges pass one of those tests; a dark line between two light areas passes neither. Connected groups of foreign pixels become regions, coloured from their least diluted quarter.
4. **Seeded region growing.** Every remaining pixel joins a neighbouring region, cheapest colour match first. Regions therefore spread through pixels that match them before any region is forced onto pixels that do not. Matching is against the region's local colour, carried along as it grows, not its overall mean, so shaded regions behave.
5. **Connectivity repair and merging.** Labels left in several pieces are split or regrown. A thin feature merges with a neighbour of similar colour under a looser threshold, because its colour is only an estimate.

Boundary sampling changed to match: where a region is only one or two pixels thick, both of its edges fall inside the pixels being read, so its width and centre are taken together from the coverage across its whole cross-section.

Curve fitting gained one rule: a span is priced both with its straight runs as lines and as curves alone, and lines are kept only when they do not cost more segments. Nearly straight stretches of a gentle curve were otherwise chopped into alternating lines and curves.

**Corpus.** A ninth flat case, `thin-lines` (strokes about 1.25 px wide at 256 px), is enforced. VectorFlow reproduces its 22 anchors exactly at 1024 px and meets every target at 256 px, where VTracer loses most of the lines (SSIM 0.917).

**Real images** as they stood at that point (current numbers are under milestone 2), each at its own resolution, VectorFlow with denoise 16 against VTracer at its defaults. Only the first is in the repository; the other three are examples held locally in the git-ignored `data/local/` because they cannot be redistributed:

| Image | VectorFlow SSIM | VectorFlow anchors | VTracer SSIM | VTracer anchors |
|---|---|---|---|---|
| cartoon-boy-arms-crossed | 0.986 | 1,836 | 0.986 | 9,592 |
| gradient-bird-logo | 0.962 | 752 | 0.956 | 5,490 |
| interior-woman-plants | 0.931 | 3,381 | 0.927 | 15,832 |
| logo-designing-banner | 0.955 | 2,578 | 0.958 | 20,024 |

Fidelity is now level with VTracer, slightly ahead on three images and slightly behind on one, with roughly a fifth to an eighth of the anchors. Without denoising VectorFlow is a little lower (0.984, 0.961, 0.923, 0.953). SSIM rewards reproducing a JPEG's soft edges, which a clean vector deliberately does not do, so these numbers understate both tracers.

Seen by eye, the largest remaining loss at that point was gradients: in the bird logo, a wing of separately shaded feathers came out as one flat shape.

### Milestone 2: gradients

Built: fill fitting (S6), splitting of regions that mix several shadings, gradient-aware edge location, and the seam guard.

**Fill fitting.** Each region gets the simplest fill that fits: flat, linear gradient, or radial gradient. Fitting uses interior pixels only, in gamma-encoded sRGB, the space SVG interpolates stops in.

- *Linear.* The direction is found by search, not from local colour differences: for a trial direction, pixels are binned by their position along it, and the direction that makes colour most nearly a function of that position alone wins. This makes no assumption about the profile, so it handles any number of stops, and it is not thrown off by 8-bit quantization the way local differences are.
- *Radial.* The same test, with distance from a trial centre in place of position along a line. The centre starts at the middle of the region and walks downhill.
- *Stops.* The binned colour profile is simplified to its corners, as a polyline, up to the Gradient Complexity limit. Stop colours are then solved by least squares over every sample.
- *Choice.* A gradient is used only if its residual is within Gradient Sensitivity and under 60% of the flat residual. Linear is preferred unless radial is clearly better.

**Noise allowance.** Residuals are judged against each region's own noise level, measured as the typical difference between a pixel and the mean of its four neighbours, which is zero for flat colour and smooth gradients alike. It is per region because JPEG noise is uneven: strong around detail, absent in open background. A whole-image estimate came out as zero on an image that was mostly clean background.

**Splitting mixed regions.** Segmentation joins neighbouring pixels of nearly the same colour, so two differently shaded shapes whose colours meet somewhere along their boundary leak into one region; in the bird logo a whole wing of feathers did. Such a region is recognizable afterwards because no fill fits it. It is divided by growing planes: a piece starts from a smooth patch, fits colour as a linear function of position, and spreads to every connected pixel that function predicts, refitting as it grows. Borders between pieces are then settled pixel by pixel, and pieces that turn out to share one shading are rejoined.

**Edges of gradient shapes.** Locating an edge means reading a boundary pixel as a blend of the two regions' colours. Those colours now come from each region's fill evaluated at that pixel, not from the region's mean, which is wrong everywhere in a gradient but its middle. This is what brought the radial case from hundreds of anchors down to 8.

**Seam guard.** Renderers leave a hairline between two abutting anti-aliased shapes, through which whatever lies beneath shows. A shape now gets a 0.4 px stroke in its own fill when, and only when, an opaque shape painted later lies alongside it. The stroke reaches under the neighbour and closes the gap. Applied to every shape it made clean artwork slightly worse, by fattening shapes that had no seam to hide; applied selectively it leaves the corpus unchanged and lifts every real image (the interior illustration from SSIM 0.931 to 0.949). `seamGuard: 0` gives pure abutting geometry.

**Corpus.** All 13 cases, flat and gradient, meet every target at both sizes, and CI enforces all of them. At 1024 px every case reproduces its ground-truth anchor count, and each gradient case comes out as the right type with the right direction.

**Real images**, each at its own resolution, both tracers at default settings:

| Image | VectorFlow SSIM | Anchors | Shapes | SVG size | VTracer SSIM | Anchors | Shapes | SVG size |
|---|---|---|---|---|---|---|---|---|
| cartoon-boy-arms-crossed | 0.989 | 2,344 | 209 | 110 KB | 0.986 | 9,592 | 883 | 348 KB |
| gradient-bird-logo | 0.969 | 1,184 | 146 | 50 KB | 0.956 | 5,490 | 474 | 196 KB |
| interior-woman-plants | 0.942 | 3,605 | 414 | 142 KB | 0.927 | 15,832 | 1,244 | 562 KB |
| logo-designing-banner | 0.960 | 4,216 | 393 | 208 KB | 0.958 | 20,024 | 1,779 | 688 KB |

VectorFlow is now ahead of VTracer on fidelity for all four, with about a quarter of the anchors and a third of the file size. With denoise 16 it scores 0.990, 0.969, 0.949 and 0.964. Four images, three of them held locally, is still a small sample.

**Speed.** About 0.3 s for a 1024×1024 corpus image and 0.5 to 0.7 s for the real images, in Node on an Apple-silicon laptop. Fill fitting is the largest new cost.

**Deviations and limits.**

- General stacking, where a shape extends under any later-painted neighbour, was not built. Hole dropping covers nested shapes and the seam guard covers side-by-side ones. The stroke does widen a guarded shape by 0.2 px along its other edges.
- Splitting uses planes, so a region that mixes several multi-stop or radial gradients is cut into more pieces than it should be.
- Borders between split pieces follow noisy pixel boundaries and can be ragged.
- A gradient whose direction changes within one shape has no SVG equivalent and is approximated by pieces.
- Elliptical and off-centre-focus radial gradients are not fitted.

### Milestone 3: the studio

Built: the application around the engine. `npm run dev` starts it.

**What it does.**

- *Import.* Drag and drop or a file picker. Files that are not images, are over 50 MB or over 64 megapixels are refused with a message saying why. Images over 4 megapixels are scaled down for tracing, and the Image panel says so.
- *Worker.* The engine runs in a Web Worker and reports each stage as it starts, shown in a status line under the canvas with a Cancel button. A failed or cancelled run leaves the previous result in place.
- *Controls.* Nine sliders and three toggles, plus five presets. Each slider is bound to one engine parameter. Changing a control retraces after a short pause.
- *Comparison.* Side by side, a draggable slider, and onion skin with adjustable opacity. Original and vector share one zoom and pan, so they are always at the same place and scale. Scroll pans; pinch or Ctrl-scroll zooms about the pointer.
- *X-Ray.* Outlines, anchor points and control handles, each switchable, drawn at a constant size on screen at any zoom.
- *Inspector.* Image details, live statistics, and the list of shapes front to back. A shape can be selected (it is outlined on the canvas), hidden, and, if its fill is flat, recoloured.
- *Download.* The SVG as shown, including any inspector changes. The fuller export options are milestone 4.

**Engine additions.** A colour limit (flat fills clustered in Oklab by area, neighbours that end up alike merged, gradients untouched), detection of the background as the region lining most of the image border, parameter presets, and a per-stage progress callback. Shapes whose outline collapses to a single segment are now dropped.

**How "what is displayed is what is exported" holds.** The vector on the canvas is the serialized SVG itself, shown as an image; the download is that same string. X-Ray and the statistics are computed from the same document. A browser test checks that the number of anchors X-Ray draws equals the number the statistics report.

**Verification.** `tests/ui/studio.test.ts` drives the real app in headless Chromium, 21 checks in all. Each slider, toggle and preset must change the SVG shown; turning gradients off must leave none; a colour limit of 3 must leave at most 3 flat colours; hiding the background or a shape must change the output without a retrace; cancelling must keep the previous result; the longest gap between animation frames during a trace must stay under a quarter of a second. All pass, and CI runs them.

**Design.** Graphite panels with hairline separators, IBM Plex Sans, and a single accent: the magenta that vector tools use for guides, which marks what is active and draws the X-Ray overlay. The artwork is the only colourful thing on screen.

**Deviations and what is not built.**

- *Cancellation* terminates the worker instead of asking the engine to stop, which was the plan's fallback. Traces take under two seconds, so nothing worth keeping is lost. The engine is still one synchronous call, and there is no cache of intermediate stages: every change reruns the whole pipeline.
- *Undo and redo* were not built in this milestone. They were added afterwards; see "After v1".
- *Quality levels* (Fast Preview, Balanced, Maximum) are not built; there is one behaviour.
- *Shapes cannot be selected by clicking the canvas*, only from the list, and cannot be renamed or reordered.
- *Inspector changes are lost on the next trace*, because shape identity does not survive one. At this milestone the interface did not warn about it; it now does, and undo recovers them (see "After v1").
- *The shapes list is not virtualized.* It is fine at a few hundred shapes and will be slow at several thousand.
- *Narrow screens* get a stacked layout that works but is not designed for touch.
- *Not checked in other browsers.* Only Chromium was tested.

### Milestone 4: export and quality

Built: export options, the quality report, and snapshots for comparing results.

**Export.** An export dialog offers two formats and a choice of 0 to 3 decimal places, shows the resulting file size and the code itself, and can copy the code or download it. The toolbar's one-click download uses whatever was last chosen there.

- *Readable* is the engine's own serializer: indented, one shape per line.
- *Minified* runs SVGO, loaded only when asked for (about 560 KB, in its own chunk). Three of its default steps are turned off so the file stays editable: shape ids are kept, the artwork group is kept, and separate shapes are not merged into one path.
- Gradients that come out identical at the chosen precision now share one definition.
- No export contains raster data, scripts or external references; a test checks this.

**Independent render check.** For every corpus case, the minified export is rendered by resvg and compared with the readable one: SSIM above 0.999 and under 0.2% of pixels different, with the same number of shapes and gradients, in fewer bytes. Both are also compared with the original. This is the milestone's "done when", and it passes for all 13 cases.

**Quality report.** The Quality panel shows similarity (SSIM), average colour difference, the share of pixels visibly off, and the largest and typical curve error. Similarity is measured on the real export: the SVG text is drawn by the browser at the source's size and compared with the source in a second worker. The panel states that these are measurements in this browser, and that a soft or noisy original lowers them even when the trace is good. While a new measurement is running it says so; it never shows the figure for a previous picture.

**Snapshots.** "Keep this result" stores the current result with its settings, anchor count, similarity and size, up to eight per image. Clicking a kept result brings back its picture and its settings without tracing again. On the cartoon, three kept results read 2,342 anchors at 0.989, 1,553 at 0.986 and 699 at 0.977, which is the fidelity-against-complexity trade the brief asks the interface to make visible.

**Verification.** 19 new engine tests and 3 new browser tests. The browser tests check that the similarity figure responds when the picture changes, that the copied text, the dialog's download and the toolbar's download are byte-for-byte the same, and that restoring a snapshot restores both picture and settings.

**Deviations and limits.**

- The canvas preview is always the readable export at two decimals. A file exported at 0 decimals differs from the preview by up to half a pixel per point; the quality figures describe the preview.
- Snapshots are a list, not a chart. With at most eight results, three numbers per row read faster than a plot.
- Snapshots live in memory only and are cleared when another image is opened or the page is reloaded.
- There is no difference view that highlights where vector and original disagree.
- SVGO's remaining default steps are trusted to preserve the picture; the render check covers the corpus, not every possible document.

### Milestone 5: Auto mode and hardening

Built: Auto mode, a large speed-up at full image size, and limits that keep the interface usable on very complex traces.

**Auto mode.** Auto is the default entry in the preset list. When an image is opened, the engine measures three things from a grid of sample points and chooses settings from them:

- *Shading:* the share of the artwork where colour changes steadily with no edge. It is measured across a span that grows with the image, because a gradient across a large image changes very little from one pixel to the next. A span counts only if its middle sits halfway between its ends; beside an edge the ends differ too, but the middle sides with one of them. If one colour fills 30% or more of the image it is treated as background and left out, so a small shaded drawing on a blank page still counts as shaded.
- *Main colours:* how many colours each cover a meaningful part of the image, and how much they cover together.
- *Noise:* pixel-to-pixel roughness within the artwork, away from edges.

The rules are deliberately few and readable. Shading of 8% or more selects Smooth gradient art. Twelve or fewer main colours covering 90% with under 2% shading selects Flat logo. Anything else gets Balanced. Noise reduction is turned on when roughness is 0.9 or more, and off otherwise. The panel states what was chosen and the measurements behind it, the sliders move to the chosen values, and moving any slider takes over from Auto for that image.

**Auto on the corpus.** It chooses Flat logo for all nine flat cases and Smooth gradient art for all four gradient cases, at both render sizes, and never turns noise reduction on for rendered artwork. With the settings it chooses, every case still meets every target. Both facts are tests, and CI's strict corpus gate now covers Auto as well as the defaults.

**Auto on real images.** Compression noise is detected on all four, and all four score higher than with the default settings:

| Image | Auto chose | Default SSIM | Auto SSIM | VTracer SSIM |
|---|---|---|---|---|
| cartoon-boy-arms-crossed | Balanced, noise reduction on | 0.989 | 0.990 | 0.986 |
| gradient-bird-logo | Smooth gradient art, noise reduction on | 0.969 | 0.970 | 0.956 |
| interior-woman-plants | Balanced, noise reduction on | 0.942 | 0.945 | 0.927 |
| logo-designing-banner | Smooth gradient art, noise reduction on | 0.959 | 0.965 | 0.958 |

The gains are small, and the thresholds were set with only these four images and the corpus to go on.

**Speed.** The first measurement at the 4-megapixel working limit found a serious problem: two of the real images, upscaled to that size, took 14 and 19 seconds. Nearly all of it was the border-settling step of region splitting, which rescanned every pixel of a region on each of up to 64 passes. It now visits only pixels on a border between pieces. Gradient fitting was also made cheaper (fewer samples, a coarse first pass, no radial search when a linear fit is already at the noise floor), and pixel lists are gathered only for regions being fitted.

| Image | Size | Before | After |
|---|---|---|---|
| cartoon | 1.1 MP (as supplied) | 0.64 s | 0.51 s |
| cartoon, upscaled | 4 MP | 2.9 s | 1.9 s |
| interior, upscaled | 4 MP | 14.2 s | 4.0 s |
| banner, upscaled | 4 MP | 18.9 s | 3.8 s |

Output quality was unchanged by this. The plan's targets were stated for 1024×1024, where a trace takes about 0.3 s against a target of 3 s. At the 4-megapixel limit, detailed images still take around 4 s. Times are from Node on an Apple-silicon laptop; Auto adds the analysis and, usually, noise reduction, roughly doubling the time on the real images to about 1 s.

**Hardening.**

- The shapes list shows the front 400 shapes and says how many there are in all. A photo-like texture produces thousands, and listing them all stalled the page.
- Pure noise and low-amplitude noise were tried at 1 megapixel: both complete in under half a second and come out as one or two flat shapes.
- A photo-like synthetic texture at 4 megapixels completes in about 6 s with 8,000 shapes and 216,000 anchors. It works, but photographs are outside what this tool is for.
- Parameters that are not finite, non-negative numbers are rejected with a message naming the parameter.

**Deviations and limits.**

- *Quality levels were not built.* Fast Preview existed in the plan to keep slider drags responsive. At the sizes where the 3 s target applies a trace takes a third of a second, so a lower-quality preview would add a second code path for no visible gain. At 4 megapixels a preview would still help.
- *Auto chooses among three presets.* A branch that selected High-fidelity illustration for images with many colours made the one image it fired on worse (0.939 against 0.942, with two-thirds more anchors), so it was removed. Minimal icon is never chosen automatically either, since it trades accuracy away on purpose.
- *No line-art strategy at this milestone.* Thin lines were traced as filled outlines. Strokes along centrelines were added afterwards; see "After v1: line art".
- *The noise measure does not predict how much noise reduction helps.* It separates JPEGs from rendered artwork reliably in what was tried, but the image that gains most from noise reduction measures lowest of the four.
- *No WebAssembly.* The plan was to decide from profiling; profiling pointed at an algorithmic problem, which was fixed in TypeScript.

### Where v1 stands

All six milestones are done. Deferred from the start and still not built: renaming and reordering shapes. Centreline line art, AI assistance and semantic grouping were deferred too and have since been built; see "After v1: line art" and "After v1: AI rebuild". Planned and dropped or not reached, each noted under its milestone: quality levels, general stacking, a crossing check between fitted edges, selecting shapes by clicking the canvas, a difference view, and testing in browsers other than Chromium. The largest weakness in the evidence is the test set: thirteen synthetic cases and four real images, three of which cannot be published.

### After v1: undo, redo and shape-change warnings

**Undo and redo.** The toolbar has Undo and Redo, also on Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y), with ⌘ on a Mac. They work wherever the focus is, sliders included.

- A step is one change to the picture: a finished trace after settings were moved, a shape hidden, shown or recoloured, the background hidden or shown, or a snapshot brought back. Several slider movements that end in one trace are one step, and a drag in the colour picker is one step.
- Each step keeps the whole result, so stepping back or forward shows it at once without tracing again. Up to 50 steps are kept per image; opening another image clears them.
- If a setting has been moved but its trace was cancelled, failed or is still running, undo puts the settings back to match the picture on screen.
- Zoom, pan, the comparison view and export options are not part of history.

**Warnings about shape changes.** A trace builds its shapes from scratch, so changes made in the shapes list cannot be carried across one. That used to happen silently. Now:

- While any shape has been changed, a note at the top of the controls says how many, and that changing a setting will trace again and remove them.
- After a trace that removed some, the status line says how many and offers Undo, which brings back both the changes and the settings they were made under.

Matching shapes across traces, so that changes could survive one, is still not attempted.

**Verification.** Three browser tests: undo and redo of a settings change by button and by keyboard, restoring both picture and slider; the warning before and the notice after a retrace, with Undo restoring the changed shape; and undo of a setting whose trace had not finished.

### After v1: line art

Thin lines of even width can now be drawn as strokes along their centreline, with one editable width, in place of filled outlines. It is off by default and turned on by the new Line art preset, or by "Draw thin lines as strokes" in the controls with a width limit.

**Why a stroke.** A filled outline of a line needs anchors down both sides and round both ends. A stroke needs them down the middle only. The sketch test drawing takes 20 anchors as strokes and more than half again as many as fills, and its SVG is about 1 KB.

**Method**, in `stages/strokes.ts`, after fills are fitted and before boundaries are traced:

1. *Rejoin diluted pieces.* A line a pixel or two wide has few pixels it covers completely, so the colour found for it is its ink diluted by the background, and diluted differently wherever its position against the pixel grid changes. Segmentation cuts such a line into pieces of different colour. Thin regions that touch are joined when the paler colour lies on the line between their shared background and the darker colour, and the joined region takes the darker.
2. *Candidates.* Flat, opaque regions whose area divided by half their boundary length, a rough width, is within the limit.
3. *Skeleton.* The region is thinned (Zhang-Suen) to one pixel wide, and the skeleton traced into paths between its ends and junctions, or round closed loops. Short spurs are pruned.
4. *Centre and width.* At each skeleton pixel the line's cross-section is read from the image: the coverage the line has in each pixel across it sums to its width, and their centroid is its centre. Points near ends, junctions and sharp bends are set aside, as are points whose width is far from the line's own, since there the cross-section caught something else.
5. *Acceptance.* The region becomes a stroke only if its widths are even (60% within 35% of the median), the median is within the limit, and it is at least three widths long. Everything else stays a fill.
6. *Junctions and corners.* Each junction moves to the point nearest the lines that meet there. Two lines that run straight through a junction are joined into one, so an X is two lines and a T is a bar and a stem, and the junction costs no anchors. Corners are placed by the same side-intersection logic as boundaries, allowed to move further because thinning rounds the inside of a bend.
7. *Fitting.* Centre points go through the same line and curve fitter as boundaries.
8. *Underneath.* A stroke's pixels are handed to the neighbouring regions, so fills run on beneath the line, and neighbours of the same colour that the line had separated are merged. Strokes are painted last.

Strokes are written with round ends and joins. The document model gained an optional `stroke` on a shape and open subpaths; statistics, X-Ray and the inspector count an anchor at both ends of an open line.

**Results.**

| Drawing | Size | Shapes | Anchors | Similarity | Stroke widths found (true) |
|---|---|---|---|---|---|
| thin-lines | 1024 px | 4 | 12 | 0.999 | 4.97, 5.03, 6.00 (5, 5, 6) |
| thin-lines | 256 px | 4 | 12 | 0.997 | 1.38, 1.40, 1.56 (1.25, 1.25, 1.5) |
| sketch | 1024 px | 5 | 21 | 0.9996 | 5.84 to 6.04 (6) |
| sketch | 256 px | 5 | 19 | 0.996 | 1.57 to 1.61 (1.5) |

The sketch is a new ground-truth drawing in `tests/corpus/line-art/`: an X, a T, a V and an ellipse. The same hairline drawing as filled outlines took 22 anchors.

**Verification.** Twelve engine tests cover both drawings at both sizes (stroke count, widths within 15% of true, the X and T as two lines each, the V's corner within 1.5 px of where it was drawn, the ellipse as one closed loop), that shapes which are not lines stay fills with identical output, the width limit, and the written SVG. One browser test traces the sketch in the studio and checks that X-Ray's anchor count still matches.

**Limits.**

- *Only tested on synthetic drawings.* There is no real line-art image in the test set. On the one real image tried, an outlined cartoon whose brush lines vary in width, turning strokes on converted 64 regions but lowered similarity from 0.989 to 0.980 and did not reduce anchors; some stroke ends overshoot there. That image is not line art, which is why this is a preset and not a default, but it shows how the feature behaves outside its intended input.
- *Lines must be even.* Calligraphic or tapering lines fail the evenness test and stay fills.
- *Ends are round.* A line drawn with square ends gets round ones; at a few pixels wide the difference is small.
- *Very thin lines keep a diluted colour and a slightly generous width.* At about 1.3 px the width found is roughly a tenth over, with a paler colour, so the amount of ink is about right.
- *Auto mode does not choose Line art.* It has no measure of how much of an image is thin lines.
- *Fills under a stroke are not simplified.* Where a line separated two colours, the boundary between them now runs beneath the stroke and is traced like any other, without using the freedom the stroke's cover gives it.

### After v1: test images found online

Seven images from Wikimedia Commons were added, all CC0 or public domain. Six are in `data/` with sources in `data/README.md`. The seventh, kitefoiling-line-art, is kept in the git-ignored `data/local/` because the drawing includes an organisation's logo. Three are vector originals (their SVGs are kept beside a 1024 px render), two are scanned pen-and-ink drawings, one is a clean technical line drawing, and one is an edge-detected photograph. Images over 4 megapixels are traced at that size, as in the app.

| Image | Kind | VectorFlow SSIM | Anchors | VTracer SSIM | Anchors |
|---|---|---|---|---|---|
| kawaii-robot | flat vector render | 0.996 | 125 | 0.984 | 440 |
| cartoon-cloud | outlined vector render | 0.996 | 95 | 0.973 | 302 |
| chibi-girl | outlined cartoon with gradients | 0.981 | 2,559 | 0.950 | 8,568 |
| kitefoiling-line-art | clean line drawing | 0.995 | 2,329 | 0.934 | 17,940 |
| rose-ink-drawing | scanned ink, hatching | 0.770 | 35,609 | 0.790 | 168,468 |
| tarantula-ink-drawing | scanned ink, dense hatching | 0.578 | 58,315 | 0.725 | 367,266 |
| acropolis-line-drawing | edge-detected photo | 0.685 | 21,496 | 0.574 | 47,906 |

What these show:

- **Clean artwork, vector or drawn:** VectorFlow is more faithful than VTracer with a quarter to an eighth of the anchors. This matches the earlier four images.
- **Scanned ink drawings:** neither tracer does well, and VTracer is the more faithful of the two. Paper texture and dense hatching produce thousands of shapes and similarity far below anything else in the set. This is a real weakness, and it is the first found by images the thresholds were not tuned on. The tarantula also takes 6.9 s at default settings.
- **Line art preset on a real line drawing:** on kitefoiling it cuts shapes from 129 to 52 and anchors from 2,329 to 1,566, with the whole mesh as strokes, but similarity drops from 0.995 to 0.980. A connected network of lines becomes one stroke with one width, and this drawing has heavier outer lines and lighter inner ones.
- **Line art preset on other artwork:** worse than the default wherever tried. On the outlined cloud it gives 526 anchors against 95.

### After v1: scanned ink drawings

The two scanned pen-and-ink drawings were the engine's worst results. Looking at the output showed why: the drawings are two colours, ink and paper, but dense hatching came out as patches of muddy grey. The general segmentation looks for areas of uniform colour and treats the rest as blends between them. A scan of fine hatching has almost no uniform areas, since lines and the gaps between them are each a few soft pixels wide, so thin black lines and thin white gaps were averaged together.

**Solid-colour segmentation** (`stages/posterize.ts`). When gradients are off and a colour limit is set, the image is taken to be exactly that many solid colours, and every pixel is given to the nearest one. For a blend of two colours that is the one covering more than half the pixel, so boundaries still fall within half a pixel of the true edges, and the existing sub-pixel edge location then refines them.

- *Finding the colours.* Pixels are clustered, and each colour is then taken from the half of its cluster furthest from the other colours. A cluster's plain mean is dragged toward its neighbours by the blended pixels along every edge: ink came out dark grey and paper off-white.
- *Two colours.* A pixel that is not clearly paper is compared with the average of its neighbourhood, not with a fixed midpoint. Where hatching is so fine and soft that no pixel reaches ink or paper, a line is still darker than its surroundings and a gap lighter.
- *Specks* below the Detail threshold take the colour around them, which removes paper dirt.
- *Fine hatching and edge location.* Where both sides of an edge are only a pixel or two thick, nothing within reach measures that edge alone, so the pixel boundary is kept as it is.

This is the same "Limit colours" control as before; with gradients on it still works on regions and leaves gradients alone. A new **Ink drawing** preset sets two colours with gradients off.

**Auto.** An image is treated as an ink drawing when at least 95% of it lies on the line between its two commonest colours and at least 3% is in between them, not close to either: soft edges and fine lines. Crisp two-colour artwork has almost nothing in between, and a two-colour gradient is excluded by being nearly all smooth shading.

**Results**, Auto against the previous default and VTracer:

| Image | | Shapes | Anchors | SSIM | Time |
|---|---|---|---|---|---|
| rose-ink-drawing | before | 2,197 | 35,612 | 0.770 | 4.9 s |
| | now (Auto: Ink drawing) | 610 | 10,244 | 0.782 | 2.5 s |
| | VTracer | 12,697 | 168,468 | 0.790 | |
| tarantula-ink-drawing | before | 3,283 | 58,313 | 0.578 | 11.4 s |
| | now (Auto: Ink drawing) | 1,086 | 17,333 | 0.656 | 1.9 s |
| | VTracer | 24,815 | 367,266 | 0.725 | |

By eye the change is far larger than these similarity figures suggest: crisp black ink on clean paper, with hatching and the gaps in it intact, where before there were grey patches. The figures barely move because both drawings are scanned on textured paper. SSIM and the pixel-difference count reward reproducing that texture, which VTracer does with tens of thousands of shapes and which a clean vector should leave out. **For scans, the similarity figures in this document and in the app's Quality panel are not a measure of quality.** No better measure has been built.

**Verification.** Eight engine tests on synthetic scanned hatching (dark lines and light gaps a few pixels wide, blurred, on noisy paper): every line and gap kept, including a case blurred until no pixel is pure ink or paper; ink and paper colours recovered; specks dropped; the requested number of colours produced; Auto recognizing it and not mistaking crisp artwork or a two-colour gradient for it. One browser test opens the rose and checks Auto's choice and the two fills.

**Limits.**

- *Two real scans is the whole evidence*, and both are black ink on white paper.
- *The synthetic test did not show the general method failing.* On blurred synthetic hatching the general segmentation also keeps every line; only the real scans, with paper texture and uneven ink, defeat it. So the tests confirm the new path works, not that it was needed.
- *The edge-detected Acropolis image is not helped.* Its pixels are pure black and white with nothing in between, so Auto does not see a scan; traced as an ink drawing by hand it scores 0.719 against 0.654, with more anchors.
- *Coloured or toned paper, several inks, or pencil shading* are untested and probably handled poorly by a two-colour assumption.

**Also fixed here.** The app wrote out the SVG text twice per result, once for the canvas and once for the inspector. On a large trace this occasionally stalled the page for just over a quarter of a second, which the responsiveness test caught. It is now written once and shared. Test files also run one at a time, so that the responsiveness check is not skewed by other tests using the processor. The other cost was the quality measurement, which drew the whole SVG at the image's full size on the main thread. For images over one megapixel it now compares at about one megapixel, so the Quality panel's figures for large images are measured at reduced size, not at the source's own size as milestone 4 describes.

### After v1: AI rebuild

A trace is exact and hard to edit: the cartoon boy comes out as 245 abutting shapes with outlines as filled regions. An illustrator builds the same picture from a few dozen named parts, each drawn whole and overlapping, with outlines as strokes. The AI rebuild produces that second kind of drawing. It is a mode beside Trace, not a replacement, and it says in the interface that it is a redrawing and less exact.

**Who does what.** The model says what things are and how many; it is never asked where anything is. Every coordinate comes from the traced pixels. This is the reason the brief's "AI produces SVG geometry" was not built as written: models were reliable at naming and ordering, and unreliable at positions.

**Pipeline** (`src/engine/rebuild`, pure like the rest of the engine):

1. *Shape map* (`shapeMap.ts`). Which traced shape covers each pixel, and a table of the shapes. One-colour shapes are cut where they neck, and where outlines share a colour with some fills, the solid areas are cut out of the web of lines.
2. *Questions* (`describe.ts`, `prompts.ts`, `answers.ts`). The model sees crops of the original beside the same crops as numbered shapes, and answers three questions: which shapes make up which object and which object hides which; what each detail line is and how many strokes it has; what basic form each part has. Answers are checked entry by entry and unusable entries dropped.
3. *Check* (`check.ts`). The description is tested against the shapes before anything is built: large shapes left out, one object holding clearly different colours, a broad area called a line, stacking that goes in a circle. On failure the model is asked once more with the problems listed.
4. *Build* (`build.ts`, `trace.ts`). Objects are stacked so each is above what it hides, drawn whole under whatever covers them, and outlined with a stroke on their own path. A shape listed in two objects (a sandal's sole and strap) is cut between them. Line weights and colours snap to the few the drawing uses.
5. *Fit* (`fit.ts`). Each path is redrawn against the layers above and below it and moved to match the picture; curves the picture does not need are merged; an expected ellipse or corner-free curve is kept only where the picture agrees.
6. *Review* (`pipeline.ts`). The model sees the original beside the result and lists defects as fixes from a fixed vocabulary. The fixes are applied and kept only if the drawing does not move away from the picture.

**Reaching Claude.** There is no VectorFlow backend. When the app is served by its own dev or preview server, `server/claudePlugin.ts` adds two local endpoints that pass each question to the Claude Code command-line tool, which answers under the account it is signed in to. They refuse requests that do not come from the page they serve. Where those endpoints are absent, or by choice, the user's own Anthropic API key is used directly from the browser through the official SDK. This departs from the brief, which asked for a backend route; see section 10.

**In the studio.** A Trace / AI rebuild switch. The rebuilt drawing is converted to a `VectorDocument` for display, so the canvas, X-Ray, quality measure, snapshots and undo work on it unchanged; export writes the rebuilt document itself, with named groups and true ellipses. The parts list is at the top of the right panel. The user can correct the result by picking a correction on a part or by writing a note, which the model turns into the same fixes; applying rebuilds from the answers already given.

**Results** with Claude Opus 5.5, similarity over the whole image:

| Image | Trace | Rebuild | Rebuild similarity |
|---|---|---|---|
| cartoon-boy-arms-crossed | 245 shapes, 2,389 anchors | about 80 parts, 465 anchors | 0.985 to 0.986 over five runs |
| cartoon-robot | 96 shapes, 780 anchors | 123 parts, 488 anchors | 0.972 |
| cartoon-policeman | 28 shapes, 326 anchors | 42 to 49 parts, 260 to 310 anchors | 0.914 to 0.917 over four runs |

The trace scores about 0.99 on all three. A run takes three to seven minutes and four questions.

**Weaknesses.**

- *Evidence.* The rules were developed on one drawing and checked on two more. Three further test images, one with gradients, have not been run.
- *The model's answers vary.* The same picture is described differently on each run. The checks, the second ask and the option to try twice reduce the effect; the second ask and try-twice have only been exercised with stand-in answers.
- *Heavy, brush-like outlines.* On the policeman they are now the right weight, but the hand's outline is uneven and similarity is the lowest of the three.
- *Gradients are flattened.* Every part is one colour.
- *Straight-edged shapes are slightly rounded,* because outlines are smoothed for cartoon forms.
- *Speed.* Building and fitting take about two minutes in the browser, before any waiting on the model.
- *Live coverage.* The Claude Code route has completed one real run from the app. The API-key route and the note-reading correction have only been tested against stand-ins.

