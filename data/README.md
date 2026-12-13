# Test images

Real-world raster images used to check VectorFlow against artwork it was not designed around. Unlike the hand-written cases in `tests/corpus/ground-truth`, these have no known correct answer; they are tracked for visual similarity and output complexity only.

## What to upload

Images that people actually want vectorized:

- Logos and icons, including low-resolution or blurry ones
- Flat illustrations and multi-colour artwork
- Artwork with gradients, shadows or soft shading
- Line art and sketches
- Artwork with transparency (PNG or WebP)
- JPEGs with visible compression noise

Awkward cases are the most useful: thin lines, tiny details, soft edges, near-identical colours, noisy backgrounds.

## Rules

- **You must have the right to share it.** This repository is public. Upload only images you made yourself, or that are public domain or under a licence allowing redistribution (for example CC0 or CC BY). Do not upload other companies' logos, stock images, or anything copied from the web without a clear licence.
- **Nothing private.** No photos of people, documents, screenshots with personal information, or confidential work.
- **Formats:** PNG, JPG or WebP.
- **Size:** at most 5 MB and 4096 px on the longest side. Larger files bloat the repository for everyone.
- **Names:** lowercase with hyphens, describing the content, such as `coffee-shop-logo.png` or `sunset-gradient-poster.jpg`.
- **Do not edit or re-save** the image before uploading. Compression noise and other flaws are part of what is being tested.

## Licensing of images

The MIT licence in this repository covers the code, not the images in this folder. Each image stays under the terms in its row below. Where a row says "all rights reserved", the image may be used to test VectorFlow from this repository and for nothing else without the author's permission.

When you upload, state the terms you are granting: all rights reserved (testing only), or an open licence such as CC BY 4.0 or CC0.

## Record the source

Add one row per image so its origin and licence are on record.

| File | Description | Author or source | Licence |
|---|---|---|---|
| `cartoon-boy-arms-crossed.jpg` | Cartoon boy with crossed arms on white; outlined flat colours with soft shading, 1200×896 JPEG | Sarah Saiyara | © Sarah Saiyara, all rights reserved. Included with permission for testing only. |
| `cartoon-boy-head-reference.svg` | The head of `cartoon-boy-arms-crossed.jpg` redrawn by hand in Illustrator as an artist would build it, in three stages side by side: construction outlines, flat colours, and finished with highlights. Named shapes, stroked outlines, overlapping fills. A reference for structure, not a pixel-exact original of the JPEG | Sarah Saiyara | © Sarah Saiyara, all rights reserved. Included with permission for testing only. |
| `cartoon-boy-full-reference.svg` | The whole figure of `cartoon-boy-arms-crossed.jpg` redrawn by hand in Illustrator, in three stages side by side: line art, flat colours, and finished with shadows and highlights. Named shapes in groups for head, top body, pants and each leg. A reference for structure, not a pixel-exact original of the JPEG | Sarah Saiyara | © Sarah Saiyara, all rights reserved. Included with permission for testing only. |
| `acropolis-line-drawing.png` | Line drawing of the Acropolis made by edge detection; dense, broken, noisy lines, 1070×434 PNG | D A R C 12345, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Line_drawing_of_the_Acropolis_in_Athens_Greece.png) | CC0 |
| `cartoon-cloud.svg`, `cartoon-cloud.png` | Outlined cartoon cloud with soft shading; the PNG is the SVG rendered 1024 px wide | jean victor balin (Openclipart), via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Cartoon_cloud.svg) | CC0 |
| `chibi-girl.svg`, `chibi-girl.png` | Cartoon character with dark outlines, flat colours and gradients; the PNG is the SVG rendered 1024 px wide | dcatcherex (Openclipart), via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Cute_girl.svg) | CC0 |
| `kawaii-robot.svg`, `kawaii-robot.png` | Simple flat robot on a transparent background; the PNG is the SVG rendered 1024 px wide | Mvolz, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Kawaii_robot_power_clipart.svg) | CC0 |
| `rose-ink-drawing.png` | Scanned pen-and-ink rose with hatching, on paper with visible texture, 1156×1787 PNG | Pearson Scott Foresman, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Rose_(line_art)_(PSF_R-780014_(cropped)).png) | Public domain |
| `tarantula-ink-drawing.png` | Scanned pen-and-ink tarantula with very dense hatching, 1575×1801 PNG | Pearson Scott Foresman, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Tarantula_(line_art)_(PSF-T930005_(cropped)).png) | Public domain |

## Images that cannot be published

Images you may use for testing but have no right to redistribute, such as examples collected from elsewhere, go in `data/local/`. That folder is ignored by git, so nothing in it is ever committed or published. The test report still measures those images on your own machine.

## If you have the original vector

When an image was exported from an SVG you also own, upload the SVG next to it with the same name (`coffee-shop-logo.svg`). That gives a ground truth to compare against, which is far more valuable than the raster alone.
