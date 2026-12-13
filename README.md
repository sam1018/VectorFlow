# VectorFlow Studio

An intelligent raster-to-vector reconstruction studio. VectorFlow aims to turn raster images (PNG, JPG, WebP) into clean, lightweight, editable SVG, by reconstructing the underlying shapes and gradients of an image instead of tracing its pixels.

> **Status: all six planned milestones are complete.** The studio opens an image, chooses settings for it, traces it in well under a second at typical sizes, and lets you adjust, compare, inspect and export. See [what is and is not built](docs/architecture.md#where-v1-stands).

## Why

Conventional tracing tools tend to produce too many anchor points, jagged curves, fragmented colour regions, and gradients broken into stepped bands. VectorFlow is meant to prioritise:

- Smooth Bézier curves with as few anchor points as the shape actually needs.
- Coherent colour regions with clean shared boundaries.
- Real SVG `<linearGradient>` and `<radialGradient>` fills in place of banded flat shapes.
- Preserved holes, compound paths, and transparency.
- Organised, readable SVG that stays editable in other tools.

## Pipeline

All five stages exist in the engine.

1. **Analysis and preprocessing**: edge-preserving filtering, alpha handling, perceptual colour space (Oklab).
2. **Region segmentation**: spatially aware, gradient-aware grouping of pixels into meaningful regions.
3. **Gradient reconstruction**: fit linear and radial gradients per region and verify them against the source.
4. **Curve fitting**: contour simplification and cubic Bézier fitting with corner detection.
5. **SVG generation and optimisation**: grouped layers, reusable gradient definitions, consistent precision.

## Features

- Auto mode that measures the image and chooses settings, plus presets for flat logos, minimal icons, line art, ink drawings, gradient art and detailed illustrations.
- Controls for detail, region merging, colour limit, curve tolerance, corner threshold, gradient sensitivity and stops, noise reduction and seam guard.
- Comparison workspace: side by side, before/after slider, and onion-skin overlay, under one shared zoom and pan.
- X-Ray mode showing the actual paths, anchor points and control handles of the generated SVG.
- Shape inspector, a quality report measured on the real export, and snapshots for comparing fidelity against complexity.
- Readable or minified SVG export, by download or copy.
- A Line art preset that draws thin, even lines as strokes along their centre, with an editable width.
- Undo and redo for settings and shape changes.

Not built: AI-assisted reconstruction.

## Stack

- React, TypeScript, Tailwind CSS, Zustand
- An engine in plain TypeScript with no DOM access, run in a Web Worker
- SVGO for minified export
- Vitest, resvg and Playwright for testing

## Using the studio

```sh
npm install
npm run dev
```

Then open the address it prints. Drop an image onto the window, or choose one. Everything runs in the browser; the image is not uploaded anywhere. Settings are chosen automatically from the image; every one can be changed afterwards.

## Development

Requires Node.js 22 or newer.

```sh
npm install
npx playwright install chromium   # once, for the interface tests
npm test            # unit tests, corpus checks and interface tests
npm run typecheck
npm run corpus      # run all tracers over the corpus, write reports/corpus-report.md
npm run dev         # start the studio
```

`npm run corpus` measures each tracer against hand-written ground-truth SVGs in `tests/corpus/ground-truth`, and against the contributed images in `data/`. It compares VectorFlow with two existing tracers, VTracer and Potrace, and a deliberately bad floor. Current results are in [the architecture doc](docs/architecture.md#13-implementation-status).

## License

[MIT](LICENSE) for the code. Images in `data/` are not covered by it; each keeps the terms listed in [data/README.md](data/README.md). Potrace (GPL-2.0) is used only as a development-time baseline and is not part of the app.

## Documentation

- [Architecture](docs/architecture.md): the engineering decisions, pipeline design, v1 scope, and acceptance criteria.
- [Design brief](docs/design-brief.md): the original product requirements and full long-term vision.
