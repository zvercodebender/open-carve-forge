# OpenCarveForge — Feature Roadmap & Remaining Gaps

This document tracks implemented capabilities on `main` alongside remaining roadmap features, F-Engrave parity gaps, and CAM/UX polish items.

---

## Completed on `main`

- [x] **Headless SVG Importer (`src/cam/importers/svg.ts`)** — Pure TypeScript parser (`viewBox`, `mm`/`in`/`px` at 96 DPI, Y-flip to CNC Cartesian, all SVG path commands & primitives, Bezier/arc flattening, nested `<g>` transforms).
- [x] **TTF Text Engraving Engine (`src/cam/importers/text.ts`, `builtinFont.ts`)** — `opentype.js` multi-line text, custom `.ttf`/`.otf`/`.woff` upload + built-in geometric CNC font, kerning, alignment, circular arc text (`top`/`bottom`), rotation, and box/circle borders.
- [x] **Medial-Axis V-Carve Solver (`src/cam/solvers/vcarve.ts`)** — `d3-delaunay` Voronoi extraction, variable V-bit depth math, multi-pass stepdowns, flat-bottom clearing, and two-bit flat cleanup + V-bit rest corners.
- [x] **True Medial-Axis Prismatic Inlay (`src/cam/solvers/inlay.ts`)** — F-Engrave female pocket & mirrored male plug with `inlayDepthMm`, `glueGapMm`, `topAirGapMm`, medial-axis thin-stroke & sharp-corner ramping, plug box/circle borders, and separate two-bit roughing/cleanup `.nc` files.
- [x] **2D Pocketing, Rest Machining & Profile Tabs (`src/cam/solvers/pocket.ts`)** — `clipper2-ts` island-aware pocketing, sloped ramp entries, multi-tool rest machining, and trapezoidal holding tabs.
- [x] **3D Relief Carving (`src/cam/solvers/relief.ts`, `StlHeightmapLoader.tsx`)** — Tapered ball-nose & end-mill collision dilation, Z-level roughing, `raster_x`/`raster_y`/`raster_45` serpentine finishing with `0.002 mm` collinear simplification, and Three.js orthographic STL-to-heightmap rasterizer.
- [x] **Multi-Operation Templates & GRBL Post-Processor (`src/cam/templates.ts`, `post/grbl.ts`)** — Reusable JSON template stacks, combined `(MSG, Change tool ...)` + `M0` pause output, separate per-tool `.nc` export, and configurable Work Origin (`center` default).
- [x] **Full F-Engrave Sidebar & Rich 3D Viewport (`src/App.tsx`, `Viewport3D.tsx`, `simulation.ts`)** — `mm`/`in` UI toggle, full stock/tool/operation controls, worker-side 3D carved wood simulation, depth-colored cuts, dashed orange `G0` rapids, 2D vector overlay, origin gizmo, and inline G-code inspector.
- [x] **Interactive 2D CAD / Vector Layout Canvas (`src/cam/cad.ts`, `Canvas2D.tsx`, `LayersAndOperationsPanel.tsx`)**
  - Drag, scale, rotate, mirror, and align/distribute imported contours on the stock.
  - Toggle layer visibility and assign operations to selected subsets of contours (instead of applying every operation to all contours).
  - Interactively place and drag holding tabs along profile paths.
- [x] **DXF & Bitmap Image Importers (`src/cam/importers/dxf.ts`, `bitmap.ts`, `BitmapTracePanel.tsx`)**
  - **DXF vector importer** (`.dxf` CAD drawings in pure TypeScript with `$INSUNITS`, bulge arcs, NURBS splines, `BLOCKS`/`INSERT`, layer preservation, and open-segment stitching).
  - **Bitmap / Image tracing** (PNG/JPG black-and-white Marching Squares tracing into closed contours with threshold preview, despeckling, smoothing, and simplification).
- [x] **Direct 16-Bit Grayscale Heightmap Loader (`src/cam/importers/heightmap.ts`, `inflate.ts`, `HeightmapLoaderPanel.tsx`)**
  - Direct binary 16-bit PNG & 16/32-bit TIFF decoder (Uncompressed, LZW, Deflate, PackBits, horizontal predictor, float64 downsampling, invert, and Z-range normalization) wired into `cam.worker.ts` and the UI.
- [x] **`G2`/`G3` Arc Fitting & Helical Entries (`src/cam/arcs.ts`, `post/grbl.ts`, `solvers/pocket.ts`)**
  - Tangent circular arc fitting (`MOVE_ARC` -> Error-33-safe `G2`/`G3` with incremental `I`/`J`) across 2D/2.5D solvers and arc-aware 3D wood simulation & preview.
  - 3D helical `G2`/`G3` ramp entries for circular pockets, circular profiles, and island-safe tight plunge zones.
- [x] **Project Persistence & Custom Tool Presets (`src/cam/project.ts`, `src/store/indexedDb.ts`, `src/store/projectStore.ts`, `src/utils/fileDialog.ts`)**
  - **IndexedDB project autosave** (500 ms debounced + `pagehide`/`visibilitychange` flush) restoring full state across browser reloads.
  - **Full `.ocf` JSON project save/open** (with native OS Save File dialog via `showSaveFilePicker` and browser-download fallback) preserving imported SVGs/DXFs/text/traced contours, 16-bit/32-bit `Float32Array` heightmaps (lossless IEEE-754 little-endian Base64), layers, holding tabs, custom tool presets, templates, and job settings.
  - Inline **Save Default / Save As New / Reset Default / Delete** tool presets, per-project tool edit retention across bit switches, persistent `localStorage` default tool library (`open-carve-forge:tools:v1`), and portable Tool Library `.json` export/import inside **Tool Geometry & Feeds**.
- [x] **Post-Processor Customization (`src/cam/post/grbl.ts`, `src/cam/engine.ts`, `src/App.tsx`)**
  - Editable GRBL header preamble & footer postamble, configurable spindle spin-up dwell (`G4 P<sec>`), optional `M7`/`M8`/`M9` coolant/vacuum relay commands (including automatic `M9` shutoff before tool-change `M0` pauses and restart after), and GRBL axis-synchronized per-axis (`X`/`Y`/`Z`) rapid speed runtime estimation persisted in IndexedDB & `.ocf`.
- [x] **Inlay Mating Cross-Section Diagram (`src/cam/solvers/inlay.ts`, `src/components/InlayCrossSectionDiagram.tsx`)**
  - Interactive 2D prismatic cross-section preview showing female pocket walls, flipped male plug, glue gap, top air gap, V-bit angle, exploded-to-seated fit slider, stroke-width scrubbing, hover callouts, and depth-clamp warnings inline and in an expanded modal.
- [x] **Cleanup Pass Direction Control (`src/cam/clearing.ts`, `solvers/vcarve.ts`, `solvers/inlay.ts`)**
  - Supports **Concentric Rings**, **Linear X (Horizontal)**, **Linear Y (Vertical)**, and **Crosshatch (X + Y)** island-aware serpentine flat-bottom cleanup passes across V-Carve and Prismatic Inlay modes, persisted in IndexedDB & `.ocf`.
- [x] **Single-Line Stick Fonts (`.cxf` / Hershey) (`src/cam/importers/cxf.ts`, `solvers/vcarve.ts`, `solvers/pocket.ts`)**
  - Pure-TypeScript QCAD / LibreCAD / F-Engrave `.cxf` parser (`L`, `A`, `AR` primitives, stroke chaining, hex/char glyph headers) + built-in Hershey Simplex single-line font, plus direct centerline scoring (no double-wall outlines) in `vcarve` and `profile` modes.
- [x] **One-Click "Invert / Raised Text" Mode (`src/cam/cad.ts`, `src/cam/engine.ts`, `src/App.tsx`)**
  - Automatically surrounds closed contours with a `Rounded Box`, `Rectangle Box`, or `Circle` frame (`marginMm`, `cornerRadiusMm`) and inverts EvenOdd parity so letters and artwork stand proud above a recessed V-carved or pocketed background (preserving nested letter holes like `O`/`A`/`R`), persisted in IndexedDB & `.ocf`.
- [x] **Collapsible Sidebar Sections, Workflow Tabs & Resizable Split Pane (`src/App.tsx`, `src/components/CollapsibleSection.tsx`, `src/utils/workspaceLayout.ts`)**
  - Grouped sidebar controls into collapsible accordion cards with `All` / `Design` / `Toolpath` / `Export` workflow tabs, a collapse/expand-all control, and a full-screen sidebar collapse toggle persisted in `localStorage`.
  - Replaced the fixed 50/50 split view with a pointer-draggable and keyboard-accessible 2D/3D pane divider (`20%`–`80%`, double-click or Enter to reset 50/50).
- [x] **Rapid-Travel Optimization (Nearest-Neighbor Path Ordering) (`src/cam/optimize.ts`, `src/cam/clearing.ts`, `src/cam/solvers/{vcarve,pocket,inlay}.ts`)**
  - Orders disconnected open strokes, medial-axis chains, linear/crosshatch scanline spans, pocket rings, and inlay contours using nearest-neighbor ordering (with bidirectional reversal and closest-entry-vertex rotation) to minimize lateral `G0` air-travel distance.
  - Strictly preserves cut-order dependencies including inner-hole-before-outer-profile cutouts, roughing-before-finishing, and shallow-to-deep V-carve corner ramps.
- [x] **Pre-Flight Safety Checklist & Job Summary Card (`src/cam/preflight.ts`, `src/components/PreFlightSummaryCard.tsx`, `src/workers/cam.worker.ts`)**
  - Computes off-main-thread job summary metrics (deepest Z vs. stock thickness, X/Y cut envelope vs. stock bounds, lateral `G0` air-travel distance, and per-tool runtime/depth breakdown) in `mm`/`in`.
  - Surfaces high-contrast clickable warning badges (`exceeds_stock_thickness`, `through_cut_no_tabs`, `out_of_stock_bounds`, `bit_clamped_depth`, `multi_bit_tool_change`, `low_safe_z`, `empty_toolpath`) that jump directly to the relevant sidebar tab and section.
- [x] **V-Carve & Flat-Clearing Retract / Plunge Optimization (`src/cam/solvers/vcarve.ts`, `src/cam/clearing.ts`, `src/cam/engine.ts`)**
  - Object-angle Voronoi spur pruning (`>= 28°`) eliminates smooth-curve chord-discretization spurs across TTF text, SVG, DXF, and traced bitmaps while preserving crisp sharp corners.
  - Depth-first multi-pass ping-pong medial traversal, iterative multi-level subtree folding (with zero-displacement skipping of finished shallow detours on deeper passes), interior `flatCleared` medial & rest-hole air-cut elimination, degenerate rest-sliver pruning, depth-first collision-checked stay-down clearing links for Concentric / Linear X / Linear Y / Crosshatch, and two-stage rapid-to-clearance (`+0.5 mm`) plunges cut vertical Z retracts and plunge time by 75–98%.
- [x] **Custom Multi-Op Template Library UI Editor (`src/components/TemplateLibraryModal.tsx`, `src/cam/templates.ts`, `src/store/projectStore.ts`)**
  - Visual two-pane modal editor (`Library` / `Save` in `Operations & Contour Assignment`) to create, capture from active stacks, duplicate built-ins, reorder/edit mode-scoped steps (`mm`/`in`), delete custom templates, and import/export strictly validated `.ocf-template.json` files.
- [x] **Toolpath Playback / Animated Bit Preview & 3D Camera Presets (`src/components/Viewport3D.tsx`, `src/utils/toolpathPlayback.ts`)**
  - Play/pause timeline scrubber in `Viewport3D` animating a 3D spinning bit (`V-Bit`, `Tapered Ball Nose`, `End Mill`) directly along worker-transferred `Float32Array`/`Uint8Array` buffers with speed multipliers (`0.5×`–`10×`), live move-type (`G0`/`G1`/`G2/G3`) & `Z` depth (`mm`/`in`) readout, and quick camera preset buttons (`Top`, `Front`, `Side`, `Iso`, `Fit Stock`).
- [x] **Multi-Bit Per-Tool Identification, Filtering & Simulation (`src/cam/engine.ts`, `src/workers/cam.worker.ts`, `Canvas2D.tsx`, `Viewport3D.tsx`, `toolpathPlayback.ts`)**
  - Zero-copy `toolIndexBuffer` (`Uint8Array`), `toolPalette`, and per-tool carved stock heightfields (`perToolSimHeights: Float32Array[]`) power distinct per-tool colors (`Color: Tool` / `Color: Depth` toggle) and synchronized 2D/3D tool filter pills that instantly isolate both toolpaths and 3D carved wood material by bit.
  - 3D playback dynamically swaps the animated cutter mesh (`V-Bit`, `End Mill`, `Tapered Ball Nose`) and active tool badge at every tool change, with clickable colored tool-change markers along the timeline scrubber.
- [x] **Two-Sided Job Flip & XY Job Tiling (`src/cam/tiling.ts`, `src/cam/engine.ts`, `src/cam/project.ts`, `src/App.tsx`)**
  - Generates mirror-symmetric 2-, 3- (asymmetric-along-axis), or 4-pin alignment dowel hole `.nc` steps (peck-drilled for exact bit diameter or helically bored with `G2` arcs for larger dowels) and automatically mirrors bottom-side contours across the configured `X` or `Y` flip axis.
  - Splits oversized toolpaths across an indexed XY tile grid (`R1C1`, `R1C2`, ...) using exact Liang-Barsky clipping with 3D Z interpolation, configurable seam overlap, and per-tile fence-slide or global stock origins, persisted across IndexedDB & `.ocf`.
- [x] **Searchable VitePress User Docs Site on GitHub Pages (`docs/.vitepress/`, `docs/index.md`, `docs/guides/parameters.md`, `src/utils/docsUrl.ts`)**
  - Builds a standalone dark-workshop VitePress static HTML manual with local full-text search and build-time static dark/light Mermaid SVG diagrams from the single-source-of-truth `docs/` Markdown files directly into `dist/docs/` (`/open-carve-forge/docs/` on GitHub Pages, zero impact on the main React/Three.js app bundle).
  - Provides stable parameter anchors (`#safe-z`, `#work-origin`, `#stepover`, `#cleanup-direction`, `#glue-gap`, `#top-air-gap`, `#ramp-entry`, `#holding-tabs`), a top-bar **Docs** button linking to the main User Manual home page, and the shared `getDocsUrl()` helper ready for inline `?` tooltips (`#16`).
- [x] **Inline Parameter Tooltips & Visual Hints (`src/components/ParamTooltip.tsx`, `src/utils/paramTooltips.ts`)**
  - Contextual hover/focus/click `?` popovers rendered via React Portal (`position: fixed` with viewport clamping so nothing clips inside the scrollable sidebar) featuring custom dark-workshop mini SVG diagrams, plain-English explanations, shop tips, and `"Learn more →"` deep links to `/docs/guides/parameters.html#*` for *Safe Z*, *Work Origin*, *Stepover %*, *Cleanup Direction*, *Glue Gap*, *Top Air Gap*, *Ramp / Helical Entry*, and *Holding Tabs*.
- [x] **Upgraded G-Code Inspector (`src/components/GCodeInspectorPanel.tsx`, `src/utils/gcodeInspector.ts`, `src/components/Viewport3D.tsx`)**
  - Full-file virtualized GRBL 1.1+ G-code viewer (smooth 60 fps scrolling on 50,000+ line 3D relief files, replacing the 250-line cap) with per-tool/per-tile `.nc` tabs, `M0`/`M3`/`G0` quick-jump filters, line-number jump, one-click Copy, and click-to-highlight synchronization on the 3D toolpath (including curved `G2`/`G3` arc highlights and per-tile offset mapping).
- [x] **High-Contrast / Bright-Workshop Theme Toggle (`src/utils/theme.ts`, `src/index.css`, `src/App.tsx`, `Canvas2D.tsx`, `Viewport3D.tsx`)**
  - Top-bar `Bright` / `Dark` workshop theme toggle persisted in `localStorage` (`open-carve-forge:theme:v1`) via `data-theme="bright"` with high-contrast light surfaces, darkened semantic accents & syntax tokens, and dedicated light-studio 2D/3D viewport palettes tailored for bright garage or shop lighting.
- [x] **Toast Notifications & Actionable Status Feedback (`src/store/toastStore.ts`, `src/components/ToastContainer.tsx`, `src/App.tsx`, `StlHeightmapLoader.tsx`, `TemplateLibraryModal.tsx`)**
  - Bottom-right non-blocking stacked toast notifications (max 4 visible, pause-on-hover/focus auto-dismiss, in-place progress updates by ID, semantic `sky`/`emerald`/`amber`/`rose` styling, and `role="status"` / `role="alert"` ARIA live regions) replacing buried inline status text, with next-step actions (`Inspect G-Code`, `Toolpath Settings` / `View 2D`, `3D Preview`, `Open Docs`, `Save .ocf`).
- [x] **2D Canvas Rulers, Snap-to-Grid, Smart Guides & Numeric Transform Bar (`src/utils/canvasGuides.ts`, `src/components/Canvas2D.tsx`, `src/utils/theme.ts`)**
  - Graduated top/left rulers (`mm`/`in`) zeroed to the active Work Origin with live sliding cursor hairlines, configurable grid-snap pitch (`0.5/1/5/10 mm` or `1/16"–1/2"`), visual dashed center/edge smart alignment guides while dragging (stock, origin, and sibling contours; `Alt` to bypass), and Work-Origin-relative cursor readout & non-jumping `X/Y/W/H/Rot°` transform inputs.
- [x] **Built-In Example Projects / Quick-Start Picker (`examples/*.ocf`, `src/utils/exampleProjects.ts`, `src/components/ExampleProjectsModal.tsx`)**
  - 5 downloadable starter `.ocf` projects in top-level `examples/` (*Walnut Crest Prismatic Inlay*, *Raised-Text Workshop Plaque*, *Rounded Coaster with Holding Tabs*, *Single-Line Hershey Stick Nameplate*, *Sculpted 3D Relief Medallion*) paired with a zero-startup-cost lazy-loaded Quick-Start Picker modal (`Examples` / `Demos`) featuring SVG thumbnails, `Load Demo`, `Download .ocf`, VitePress `Guide` links, and non-blocking unsaved-work replacement confirmation.

---

## Remaining Features

### 1. Planned Roadmap Items
- [ ] **Worker Progress & Cancellation** ([#4](https://github.com/zvercodebender/open-carve-forge/issues/4))
  - Stream progress percentage updates during heavy 3D relief or dense-SVG calculations and support cancelling/restarting in-flight worker jobs.

### 2. CAM Optimization & 3D Workspace Polish

- [ ] **Per-Operation & Roughing-vs-Finishing Color Coding** ([#7](https://github.com/zvercodebender/open-carve-forge/issues/7))
  - Visually distinguish roughing passes, finishing passes, and multi-op template steps in the 3D viewport.
- [ ] **Undo / Redo History** ([#8](https://github.com/zvercodebender/open-carve-forge/issues/8))
  - Undo/redo stack for contour transforms, text edits, and job parameter changes.
- [ ] **Solver Precision Controls in UI** ([#9](https://github.com/zvercodebender/open-carve-forge/issues/9))
  - Expose V-carve medial sample step (`0.25 mm` default) and curve flattening tolerance (`0.05 mm` default) in advanced settings.

### 3. UI Improvements

- [ ] **Unified Drag-and-Drop File Import** ([#11](https://github.com/zvercodebender/open-carve-forge/issues/11))
  - Drop `.ocf`, `.svg`, `.dxf`, `.stl`, `.ttf`/`.otf`/`.cxf`, or `.png`/`.tif` files anywhere onto the workspace with a clear drop-zone overlay and automatic routing to the appropriate importer.
- [ ] **Keyboard Shortcuts & Quick-Reference Cheat Sheet (`?`)** ([#13](https://github.com/zvercodebender/open-carve-forge/issues/13))
  - Support global shortcuts: `Cmd/Ctrl+S` (save `.ocf`), `Delete`/`Backspace` (remove selected contours), Arrow / `Shift+Arrow` nudging (`1 mm` / `0.1 mm`), `F` (fit stock to view), `1`/`2`/`3` (2D / Split / 3D views), `Esc` (deselect / close modals), and `?` for an interactive shortcut overlay.
