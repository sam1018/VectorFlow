# VectorFlow Studio

An intelligent raster-to-vector reconstruction studio. VectorFlow aims to turn raster images (PNG, JPG, WebP) into clean, lightweight, editable SVG, by reconstructing the underlying shapes and gradients of an image instead of tracing its pixels.

> **Status: all six planned milestones are complete.** The studio opens an image, chooses settings for it, traces it in well under a second at typical sizes, and lets you adjust, compare, inspect and export. See [what is and is not built](docs/architecture.md#where-v1-stands).
>
> An **AI rebuild** mode has been added since. It is newer and less proven than tracing: it was developed on one drawing and checked on two more. See [its results and weaknesses](docs/architecture.md#after-v1-ai-rebuild).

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
- AI rebuild, described below.

## AI rebuild

A trace is exact and hard to edit: a cartoon figure comes out as hundreds of abutting shapes, with its outlines as filled regions. The AI rebuild mode redraws the same picture the way an illustrator would build it: a few dozen named parts in named groups, stacked back to front, each drawn whole under whatever covers it, with outlines as strokes and round things as true ellipses.

Claude says what the parts are, which hides which, and what the lines are. It is never asked where anything is: every path is worked out in the engine from the traced pixels, then fitted against the original.

- Switch between **Trace** and **AI rebuild** in the toolbar. Trace is the default and needs no account.
- The result appears in the same comparison views, X-Ray and quality report as a trace. Parts are listed by name and can be hidden or recoloured.
- Correct the result by picking a correction on a part (remove it, draw it as an ellipse, restack it, make a line finer) or by describing the problem in words. The drawing is then built again.
- Optionally have Claude review the result, or try twice and keep the closer drawing.

It is a redrawing, so it is less exact than a trace: on the three drawings tested, similarity to the original was 0.91 to 0.99 against about 0.99 for the trace. The detailed drawing needed a fifth of the trace's anchor points; the simplest needed nearly as many as its trace. A run takes three to seven minutes. Gradients are flattened to one colour per part.

### Connecting to Claude

There is no VectorFlow server. Use either of:

- **Your Claude Code login.** If [Claude Code](https://claude.com/claude-code) is installed and signed in on the computer running `npm run dev`, the studio finds it and uses it. Nothing to enter. Runs count against that account's plan.
- **Your own Anthropic API key.** Enter a key from the Claude Console in the AI rebuild panel. It is kept in your browser, until the tab closes unless you choose to keep it, and is sent only to Anthropic. Runs are billed to the key; on the drawings tested a run with Claude Opus 5.5 cost $0.40 to $0.70.

Either way, an AI rebuild sends the image to Anthropic. Tracing does not.

## Stack

- React, TypeScript, Tailwind CSS, Zustand
- An engine in plain TypeScript with no DOM access, run in a Web Worker
- SVGO for minified export
- The Anthropic SDK, and the Claude Code command-line tool where installed, for the AI rebuild
- Vitest, resvg and Playwright for testing

## Using the studio

```sh
npm install
npm run dev
```

Then open the address it prints. Drop an image onto the window, or choose one. Tracing runs entirely in the browser; the image is not uploaded anywhere. Settings are chosen automatically from the image; every one can be changed afterwards.

The AI rebuild is the exception: it sends the image to Anthropic, and only when you start one.

## Development

Requires Node.js 22 or newer.

```sh
npm install
npx playwright install chromium   # once, for the interface tests
npm test            # unit tests, corpus checks and interface tests
npm run typecheck
npm run corpus      # run all tracers over the corpus, write reports/corpus-report.md
npm run dev         # start the studio
npx tsx tests/harness/rebuild.ts data/cartoon-robot.png   # run an AI rebuild from the command line (needs Claude Code)
```

`npm run corpus` measures each tracer against hand-written ground-truth SVGs in `tests/corpus/ground-truth`, and against the contributed images in `data/`. It compares VectorFlow with two existing tracers, VTracer and Potrace, and a deliberately bad floor. Current results are in [the architecture doc](docs/architecture.md#13-implementation-status).

## License

[MIT](LICENSE) for the code. Images in `data/` are not covered by it; each keeps the terms listed in [data/README.md](data/README.md). Potrace (GPL-2.0) is used only as a development-time baseline and is not part of the app.

## Documentation

- [Architecture](docs/architecture.md): the engineering decisions, pipeline design, v1 scope, and acceptance criteria, and what has been added since, including the AI rebuild.
- [Design brief](docs/design-brief.md): the original product requirements and full long-term vision.
