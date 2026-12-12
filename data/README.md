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

## Images that cannot be published

Images you may use for testing but have no right to redistribute, such as examples collected from elsewhere, go in `data/local/`. That folder is ignored by git, so nothing in it is ever committed or published. The test report still measures those images on your own machine.

## If you have the original vector

When an image was exported from an SVG you also own, upload the SVG next to it with the same name (`coffee-shop-logo.svg`). That gives a ground truth to compare against, which is far more valuable than the raster alone.
