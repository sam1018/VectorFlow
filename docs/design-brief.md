# Build VectorFlow Studio — Intelligent Raster-to-Vector Reconstruction Studio

Build a fully functional, production-quality web application called **VectorFlow Studio**.

VectorFlow Studio is an intelligent raster-to-vector conversion studio designed to produce exceptionally clean, lightweight, editable SVG graphics from raster images.

Unlike conventional image tracing tools (including Adobe Illustrator's Image Trace), which often produce excessive anchor points, jagged curves, fragmented color regions, and stepped gradient bands, VectorFlow should prioritize:

- Smooth, mathematically accurate Bézier curves.
- Minimal anchor points without sacrificing important details.
- Intelligent shape and color-region reconstruction.
- Continuous, well-fitted SVG gradients.
- Clean, logically organized, editable SVG output.
- High visual fidelity to the original raster artwork.

The application must work intelligently with both simple geometric artwork (logos, icons, typography, and flat illustrations) and complex artwork (organic illustrations, multicolor graphics, shadows, and gradient-heavy images).

The central objective is not simply to trace pixels. It is to reconstruct the underlying visual structure of an image using clean vector geometry.

---

# 1. CORE VECTORIZATION ENGINE

This is the most important part of the application. Prioritize the quality and reliability of the actual vectorization engine over visual presentation.

Do not rely on naive pixel-by-pixel tracing or basic color quantization as the entire solution.

Implement a modular, multi-stage processing pipeline.

## 1.1 Image Analysis and Preprocessing

Before vectorization, analyze the uploaded image to determine its visual characteristics.

Identify:
- Flat-color regions.
- Geometric and organic shapes.
- Smooth color transitions.
- Linear and radial gradients.
- Sharp corners and curved boundaries.
- Line art and fine details.
- Transparency and partially transparent regions.
- Noise and unwanted raster artifacts.

Implement preprocessing techniques such as:

- Edge-preserving bilateral or guided filtering.
- Optional noise reduction.
- Alpha-channel preservation.
- Color-space conversion where appropriate (including perceptually useful spaces such as CIELAB).
- Edge detection and boundary preservation.
- Optional background detection and removal.

Preprocessing must preserve meaningful details rather than indiscriminately smoothing everything.

Do not automatically interpret white as transparent. White may be an intentional part of the artwork.

## 1.2 Intelligent Region Segmentation

Identify coherent visual regions instead of treating every small color variation as an independent shape.

Consider using:

- Perceptual color clustering.
- Spatially aware color segmentation.
- Connected-component analysis.
- Edge-aware region merging.
- Boundary detection.
- Region adjacency analysis.

The objective is to reconstruct meaningful shapes with clean boundaries.

For example, a smooth gradient should not be fragmented into dozens of flat-color regions simply because neighboring pixels have slightly different color values.

Preserve distinct visual objects while combining regions that belong to the same underlying shape.

The segmentation system should also preserve holes, nested shapes, and overlapping objects.

## 1.3 Intelligent Gradient Detection and Reconstruction

This should be one of VectorFlow Studio's defining capabilities.

Traditional tracing tools often convert smooth gradients into multiple stepped color bands. Avoid this wherever a continuous gradient can reasonably represent the original artwork.

Implement a gradient-aware reconstruction system capable of identifying and fitting:

- Linear gradients.
- Radial gradients.
- Multi-stop gradients.
- Gradients with changing direction or intensity across different regions.
- Separate gradient fills within complex illustrations.

For every candidate gradient region:

1. Analyze its spatial color distribution.
2. Determine whether a linear or radial gradient is a reasonable model.
3. Estimate gradient direction, coordinates, radius, and color stops.
4. Fit the gradient to the corresponding unified vector path.
5. Compare the reconstructed result against the original raster region.
6. Refine the gradient when necessary.

Use SVG `<linearGradient>` and `<radialGradient>` definitions with appropriate color stops and coordinates.

Do not force complex or non-linear color transitions into a single gradient if doing so produces noticeable visual errors.

Where necessary, approximate complex transitions using multiple independent gradient-filled paths.

Gradient reconstruction should be evaluated by visual fidelity, not simply by reducing the number of color regions.

The final SVG should contain actual gradient definitions rather than hundreds of overlapping flat-color shapes pretending to be gradients.

## 1.4 Intelligent Bézier Curve Fitting

Produce exceptionally smooth vector paths with as few anchor points as reasonably possible.

Consider implementing:

- Ramer-Douglas-Peucker simplification as an initial contour-reduction step.
- Schneider's cubic Bézier curve-fitting algorithm.
- Potrace-style curve and corner optimization where appropriate.
- Adaptive curve fitting based on local geometry.
- Tangent estimation and continuity optimization.

Prioritize:

- Smooth curvature.
- Consistent tangent direction.
- G1 continuity for adjacent curves where appropriate.
- C1 continuity where mathematically and visually suitable.
- Preservation of intentional sharp corners.
- Accurate silhouette reconstruction.

Do not aggressively smooth intentional corners, fine details, or distinctive silhouette features.

Use adaptive error tolerances rather than applying the same simplification strength to every region.

The system should preserve topology, shape boundaries, holes, and important structural details even when users request aggressive node reduction.

The objective is the fewest useful anchor points, not the fewest possible anchor points at the expense of accuracy.

## 1.5 Adaptive Vectorization Strategies

Do not force every uploaded image through the same processing approach.

Implement multiple internal processing strategies:

**A. Shape-Based Vectorization**
- Best for logos, icons, geometric graphics, and flat illustrations.
- Prioritize clean contours, minimal nodes, and accurate silhouettes.

**B. Color-Region Vectorization**
- Best for multicolor artwork and illustrations.
- Prioritize coherent color regions, clean shape boundaries, and logical layer organization.

**C. Gradient-Aware Vectorization**
- Best for smooth gradient artwork, dimensional graphics, and shaded illustrations.
- Prioritize continuous gradient reconstruction and smooth transitions.

**D. Line-Art Vectorization**
- Best for sketches, outlines, and monochromatic illustrations.
- Preserve line structure and produce clean paths.

**E. High-Fidelity Illustration Vectorization**
- Best for complex illustrations containing organic shapes, multiple colors, overlapping objects, and detailed shading.
- Balance visual accuracy with SVG complexity.

Include an Auto mode that analyzes the uploaded image and recommends or selects the most suitable processing strategy.

Users must also be able to manually select a strategy.

## 1.6 Optional AI-Assisted Semantic Reconstruction

Include an optional AI reconstruction mode using an Anthropic Claude Vision API integration.

This mode should be separate from the standard mathematical tracing engine.

Its purpose is to help reconstruct images where mathematical tracing alone cannot reliably identify the underlying shapes or visual structure.

Potential use cases include:
- Complex logos.
- Stylized illustrations.
- Overlapping visual elements.
- Ambiguous shape boundaries.
- Graphics with meaningful visual structures that are difficult to segment mathematically.

The AI should interpret the image; the result must be structured SVG geometry. (As built: the model names the parts and says how they stack, and the engine works out every path from the traced pixels, since model-written coordinates proved unreliable.)

Important requirements:

- AI reconstruction must produce actual SVG vector elements, not a base64-embedded raster image.
- Validate and sanitize generated SVG before rendering or exporting it.
- Do not execute arbitrary generated scripts or external references.
- Keep the AI integration modular so other vision providers can be supported later.
- Handle API failures gracefully and preserve the standard local vectorization workflow.
- Never ship a credential of the project's own inside frontend code.
- Reach Claude with the user's own access: the Claude Code login on the machine serving the app, through that server, or the user's own Anthropic API key entered in the app and sent only to Anthropic. No project-run backend is required. (Revised: the brief first asked for a secure backend route; the app is used locally for now, and neither route exposes a project credential.)
- Do not silently claim that AI reconstruction is equivalent to mathematically accurate tracing.

The application must remain fully useful without AI access or an API key.

---

# 2. ILLUSTRATOR-STYLE CONTROL PANEL

Create a professional control panel inspired by Adobe Illustrator's Image Trace interface, but designed specifically around clean vector reconstruction.

Every control must be connected to the actual processing engine. Changing a parameter must produce a corresponding processing change.

## 2.1 Vectorization Presets

Include the following presets:

- Flat Logo
- Smooth Gradient Art
- Minimal Icon
- Line Art / Sketch
- High-Fidelity Illustration

Each preset should configure sensible processing parameters.

Users must be able to adjust individual parameters afterward without being locked into the preset.

## 2.2 Geometry Controls

**Path Smoothness (0–100%)**

Controls curve fitting, tangent optimization, and smoothness.

Higher values should produce smoother curves while preserving intentional corners and details.

**Node Reduction / Simplification (0–100%)**

Controls anchor-point reduction.

Higher values should attempt more aggressive simplification while maintaining a user-defined accuracy tolerance.

**Corner Threshold**

Controls the classification of sharp corners versus smooth curves.

**Curve Accuracy / Tolerance**

Controls the maximum acceptable geometric deviation between reconstructed paths and the source image.

**Minimum Shape Size**

Allows users to ignore unwanted small regions and isolated artifacts.

## 2.3 Color and Gradient Controls

**Gradient Sensitivity**

Determines when nearby color variations should be represented as continuous gradients instead of separate flat-color regions.

**Gradient Complexity**

Controls the number of color stops and the complexity of gradient fitting.

**Color Palette Limit (2–32 colors)**

Allows users to limit extracted flat colors.

Display extracted colors as interactive swatches.

Allow users to:
- Edit colors.
- Merge similar colors.
- Lock selected colors.
- Remove unwanted colors.
- Replace colors with custom values.

Do not let the palette limit unnecessarily destroy gradient information.

**Region Merging**

Controls how aggressively similar adjacent regions are combined.

## 2.4 Noise and Background Controls

Include:

- Noise / Speckle Filter.
- Minimum Region Area.
- Edge Preservation.
- Background Removal.
- Ignore White.
- Preserve Transparency.
- Preserve Alpha Gradients.

Background removal should be configurable and reversible.

## 2.5 Processing Quality

Offer at least three processing quality levels:

- Fast Preview.
- Balanced.
- Maximum Quality.

Higher quality should use more accurate region analysis and curve fitting where possible.

Clearly indicate when processing takes longer.

Include a processing progress indicator and an option to cancel ongoing operations.

---

# 3. INTERACTIVE VECTOR WORKSPACE

Create a professional creative workspace where users can inspect and evaluate the reconstructed vector artwork.

## 3.1 Image Import

Support:

- PNG.
- JPG / JPEG.
- WebP.
- Other common browser-supported raster image formats where practical.

Include drag-and-drop upload and a file picker.

Display the source image dimensions, file size, and color information when available.

Handle invalid files, excessively large images, and unsupported formats gracefully.

## 3.2 Split-Screen Comparison

Implement an interactive comparison workspace.

Include:

- Side-by-side comparison.
- Draggable before/after slider.
- Onion-skin overlay with adjustable opacity.

Users must be able to compare the original raster and generated SVG at identical zoom levels and positions.

Include smooth zoom and pan controls.

Support common zoom levels and fit-to-screen behavior.

## 3.3 Vector Inspection / X-Ray Mode

This is a signature feature of VectorFlow Studio.

Include a toggle that overlays the actual vector geometry on the canvas.

Display:

- SVG path outlines.
- Anchor points.
- Bézier control handles.
- Path boundaries.
- Individual vector shapes.
- Shape intersections and overlaps where useful.

Allow users to toggle the visibility of individual overlays.

Display live statistics:

- Total anchor points.
- Total vector paths.
- Total shapes or regions.
- Total gradients.
- Number of flat colors.
- Estimated SVG file size.

The displayed geometry must correspond to the actual generated SVG, not a simulated visualization.

## 3.4 Layer and Shape Inspector

Add a panel where users can inspect the reconstructed vector structure.

Display individual paths or logical shape groups.

Allow users to:

- Select individual shapes.
- Highlight selected shapes on the canvas.
- Inspect fill colors and gradient definitions.
- Rename logical groups.
- Change fill colors.
- Hide or show individual shapes.
- Reorder layers where appropriate.

Preserve compound paths and hole relationships.

For example, the inner transparent region of the letter O must remain a hole rather than becoming a white-filled shape.

## 3.5 Editable Vector Output

The result must be a real, editable SVG document.

Do not simply generate a flattened SVG containing the original raster image.

All reconstructed shapes should use actual SVG geometry, fills, and gradient definitions.

Where possible, organize paths into meaningful `<g>` groups with sensible IDs and labels.

---

# 4. SVG EXPORT AND QUALITY INSPECTOR

Create a dedicated export and quality inspection area.

## 4.1 Clean SVG Export

Include:

- One-click SVG download.
- Copy SVG Code.
- Minified SVG export.
- Readable / formatted SVG export.
- Clean `viewBox`.
- Correct SVG dimensions.
- Organized `<g>` layers.
- Reusable gradient definitions.
- Optimized paths.
- Consistent number precision.
- Removal of redundant metadata and unnecessary attributes.

Use an SVG optimization library such as SVGO where appropriate.

Ensure exported SVGs contain no unnecessary embedded raster data unless the user explicitly selects a separate raster-preserving export option.

## 4.2 Quality Inspector

Provide a visual quality report showing:

- Total anchor points.
- Total paths.
- Total shapes.
- Number of colors.
- Number of gradients.
- SVG file size.
- Geometric reconstruction error.
- Visual similarity to the original image.

Where practical, calculate visual similarity by rendering the SVG and comparing it with the source image using an appropriate pixel-based metric.

Do not describe estimated measurements as absolute truth.

## 4.3 Fidelity Versus Complexity

Include a comparison of vector complexity and visual fidelity.

Users should understand that minimizing anchor points is not always the same as producing the best vector.

Allow them to compare different simplification settings and processing results without losing the original image.

---

# 5. TECH STACK AND ARCHITECTURE

Use the following technology stack:

**Frontend**
- React.
- TypeScript.
- Tailwind CSS.
- HTML5 Canvas.
- SVG rendering.

**Processing**
- Web Workers for intensive image processing.
- OffscreenCanvas where supported.
- WebAssembly where it provides meaningful performance benefits.
- Modular image processing and geometry algorithms.

**Claude access for AI-assisted reconstruction**
- Endpoints on the app's own local server that pass questions to the Claude Code tool on the same machine.
- As an alternative, the user's own Anthropic API key, used directly from the browser.
- No project-run backend and no server-side key management. (Revised from an optional backend.)

## 5.1 Image Processing Architecture

Separate the image processing engine from the frontend interface.

The processing pipeline should operate independently and expose clearly defined inputs, configuration parameters, outputs, progress updates, and error states.

Use Web Workers to ensure that complex vectorization operations never unnecessarily freeze the interface.

Support processing cancellation and sensible memory cleanup.

## 5.2 Library Selection

Do not unnecessarily reinvent established algorithms.

Investigate and select appropriate, maintained libraries for:

- Image preprocessing.
- Color segmentation.
- Raster-to-vector conversion.
- Contour extraction.
- Bézier curve fitting.
- SVG optimization.
- Vector geometry operations.

Technologies worth evaluating include:

- OpenCV.js.
- Potrace.
- Paper.js.
- SVGO.
- Appropriate WebAssembly-based tracing libraries.

These are candidates, not mandatory dependencies.

Important considerations:

- Check browser compatibility.
- Check package maintenance and licensing.
- Avoid abandoned or broken dependencies.
- Avoid unnecessarily duplicating processing libraries.
- Verify that each selected library actually supports the required functionality.

Do not assume a conventional bitmap tracer can independently solve complex gradient reconstruction.

---

# 6. USER INTERFACE AND VISUAL DESIGN

Create a sophisticated dark-mode creative application inspired by the usability of Figma, Linear, and professional graphics software.

The interface should feel like a genuine creative production tool rather than a generic AI image generator.

## Visual Direction

- Dark charcoal interface.
- Subtle borders and separators.
- Clean typography.
- Carefully organized panels.
- Compact but readable controls.
- Professional iconography.
- Refined hover and active states.
- Smooth transitions.
- Clear visual hierarchy.

Avoid unnecessary gradients, excessive glowing effects, oversized cards, and decorative elements that distract from the artwork.

## Suggested Workspace Layout

**Top Toolbar**
- Application logo and name.
- File import.
- Undo / Redo.
- Processing controls.
- Export.
- Settings.

**Left Sidebar**
- Vectorization presets.
- Processing strategy.
- Geometry controls.
- Color and gradient controls.
- Noise and background settings.

**Central Canvas**
- Image comparison.
- Zoom and pan.
- Vector inspection.
- Before/after overlay.

**Right Sidebar**
- Layers and shapes.
- Extracted color palette.
- Gradient inspector.
- Node and path statistics.
- Quality report.

The workspace should adapt intelligently to different screen sizes while prioritizing desktop usability.

---

# 7. ENGINEERING QUALITY AND VALIDATION

This application must prioritize real functionality over visual demonstrations.

Follow these requirements strictly:

1. Do not create mock functionality, fake processing results, placeholder controls, or simulated vectorization statistics.

2. Every visible control must be connected to the actual application logic.

3. Keep the processing engine modular, independently testable, and separate from the user interface.

4. Ensure that image analysis, segmentation, curve fitting, gradient reconstruction, and SVG generation work together as a real pipeline.

5. Generated SVG files must contain actual vector paths and gradient definitions, not embedded copies of the source image.

6. Validate SVG structure and sanitize generated content before rendering or exporting.

7. Handle malformed images, unsupported file types, processing errors, memory limitations, and failed API requests gracefully.

8. Use reasonable input-size limits and avoid freezing or crashing the browser when processing large images.

9. Preserve the original uploaded image throughout processing.

10. Make processing repeatable so users can modify settings and regenerate vectors without uploading the image again.

11. Implement proper loading states, progress indicators, cancellation, and error messages.

12. Include representative test images covering flat logos, geometric icons, line art, transparent artwork, simple gradients, and complex multicolor illustrations.

13. Test generated SVGs independently to verify that they render correctly and retain their intended appearance.

14. Do not silently substitute a less capable algorithm when a requested operation fails. Clearly communicate limitations and offer a reasonable alternative.

15. Do not claim production readiness until the primary workflows have been implemented and tested.

---

# 8. DEVELOPMENT AND IMPLEMENTATION INSTRUCTIONS

Before implementation, briefly outline the proposed architecture, the processing pipeline, and the libraries selected.

Then proceed with actual development.

Do not stop after presenting an architecture document, implementation plan, wireframe, or visual mockup.

Build the working application.

Follow this implementation priority:

**Phase 1 — Foundation**
- Project setup.
- Main application layout.
- Image upload and preview.
- Canvas rendering.
- Processing architecture.
- Web Worker integration.

**Phase 2 — Core Vectorization**
- Image preprocessing.
- Color segmentation.
- Shape extraction.
- Contour processing.
- Bézier curve fitting.
- Basic SVG generation.

**Phase 3 — Advanced Reconstruction**
- Gradient detection and fitting.
- Intelligent region merging.
- Transparency preservation.
- Adaptive vectorization strategies.
- Compound paths and shape relationships.

**Phase 4 — Workspace and Inspection**
- Before/after comparison.
- Zoom and pan.
- X-Ray mode.
- Anchor points and Bézier handles.
- Layer and shape inspector.
- Live processing statistics.

**Phase 5 — Export and Optimization**
- SVG code generation.
- SVG optimization.
- File download.
- Copy SVG Code.
- Quality inspection.
- Fidelity and complexity comparison.

**Phase 6 — Optional AI Integration**
- Claude access through the local server or the user's own key.
- Anthropic Claude Vision integration.
- AI reconstruction workflow.
- SVG validation and sanitization.

**Phase 7 — Testing and Refinement**
- Test all major controls.
- Validate processing results.
- Fix rendering issues.
- Test large images and performance.
- Verify exported SVGs in independent viewers.

Implement these phases incrementally, but keep the architecture cohesive.

If the development environment supports running the application, actually run it, inspect the result, and fix errors rather than assuming the generated code works.

Do not sacrifice the vectorization engine to finish the interface more quickly.

If some advanced features cannot be completed within the available implementation scope, implement the strongest functional foundation possible and clearly identify what remains incomplete.

---

# FINAL PRODUCT OBJECTIVE

VectorFlow Studio should feel like a serious alternative to conventional raster-to-vector tracing tools.

Its defining advantage should be the quality of its vector reconstruction:

- Cleaner paths.
- Fewer unnecessary anchor points.
- Smoother curves.
- More intelligent color regions.
- Better gradient preservation.
- Editable SVG output.
- Greater control over the relationship between visual fidelity and vector complexity.

The application should be intelligent enough to adapt its reconstruction strategy to the artwork instead of applying the same tracing algorithm to everything.

**Remember: The goal is not to make an image look like a vector. The goal is to reconstruct the image as a genuinely clean, editable vector document.**

Build VectorFlow Studio with that principle guiding every major engineering and design decision.