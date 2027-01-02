# OpenCarveForge (100% TypeScript React + Three.js CAM)

[![Live App](https://img.shields.io/badge/Live%20App-GitHub%20Pages-0284c7?logo=github)](https://zvercodebender.github.io/open-carve-forge/)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![GRBL 1.1+](https://img.shields.io/badge/GRBL-1.1%2B%20(.nc)-10b981)](docs/guides/vcarve.md)

**Launch directly in your browser:** https://zvercodebender.github.io/open-carve-forge/

**OpenCarveForge** is a free, open-source, zero-install **browser-based 2.5D CNC CAD/CAM** application built for woodworkers, makers, and hobby CNC machinists. Designed as a modern web alternative to **Vectric VCarve**, **Carbide Create**, **Easel**, and **Scorch Works' F-Engrave**, it runs 100% locally in your browser with no cloud account, no subscription, and no software to install.

Import **SVG**, **DXF**, **TTF/OTF** fonts, **single-line `.cxf`/Hershey stick fonts**, **PNG/JPG bitmaps**, **16-bit grayscale heightmaps**, or **3D STL meshes**, lay them out on an interactive 2D CAD canvas, and preview the finished cut in a real-time **3D carved wood simulation**. Powered by a non-blocking Web Worker engine, OpenCarveForge generates deterministic **GRBL 1.1+ G-code (`.nc`)** ready for **CNCjs**, **UGS**, **gSender**, **Shapeoko**, **FoxAlien**, **X-Carve**, **Onefinity**, and **3018-class CNC routers**.

- **Medial-Axis V-Carving & Raised Text:** Variable-depth V-carving with flat-bottom clearing (`Concentric`, `Linear X`, `Linear Y`, `Crosshatch`), two-bit roughing/cleanup, single-line centerline scoring, and one-click **Invert / Raised Artwork** framing.
- **Cutting-Board Prismatic V-Carve Inlays:** Automatic female pocket + mirrored male plug generation with precision `inlay depth`, `glue gap`, and `top air gap` controls — plus a live **interactive 2D mating cross-section diagram** to verify fit before cutting wood.
- **2D Pocketing, Rest Machining & Profile Cutouts:** Island-aware pocketing, multi-bit rest machining, smooth **3D helical `G2`/`G3` ramp entries**, nearest-neighbor rapid-travel optimization, and draggable holding tabs.
- **3D Relief Carving:** Native 16-bit PNG/TIFF heightmap decoding and STL depth rastering with tapered ball-nose collision compensation.
- **Shop-Floor Safety & Control:** Automated **Pre-Flight CNC Safety Checklist** (deepest Z vs. stock thickness, out-of-bounds alerts, missing-tab checks), multi-operation tool stacks (`M0` pauses or separate per-tool `.nc` export), `mm`/`in` switching, custom tool presets, and local IndexedDB autosave + `.ocf` project files.

## Screenshots

### Split 2D CAD Layout & 3D Carved Wood Preview (Prismatic V-Carve Inlay)
![OpenCarveForge Split 2D/3D Workspace — Prismatic V-Carve Inlay](docs/screenshots/workspace-split-inlay.png)

### Interactive 2D Inlay Mating Cross-Section Diagram
![OpenCarveForge Interactive 2D Inlay Mating Cross-Section Diagram](docs/screenshots/inlay-cross-section.png)

### Interactive Holding Tabs & Mode-Aware Profile Cutout
![OpenCarveForge 2D Profile Cutout with Interactive Holding Tabs](docs/screenshots/profile-holding-tabs.png)

### TTF Text Engraving & Medial-Axis V-Carve with `G2`/`G3` Arcs
![OpenCarveForge TTF Text Engraving & Medial-Axis V-Carve](docs/screenshots/text-vcarve-3d.png)

## Operation Mode How-To & Parameter Guides

Step-by-step workflows and complete parameter references for every operation mode:

| Operation Mode | Internal `mode` | Recommended Bit(s) | Guide |
| --- | --- | --- | --- |
| **V-Carve (Medial Axis)** | `vcarve` | `60°` / `30° V-Bit` (+ optional flat clearance bit) | [docs/guides/vcarve.md](docs/guides/vcarve.md) |
| **V-Carve Inlay (Female Pocket)** | `inlay_female_pocket` | `60°` / `30° V-Bit` (+ optional flat cleanup bit) | [docs/guides/inlay-female-pocket.md](docs/guides/inlay-female-pocket.md) |
| **V-Carve Inlay (Mirrored Male Plug)** | `inlay_male_plug` | Matching `60°` / `30° V-Bit` (+ optional flat cleanup bit) | [docs/guides/inlay-male-plug.md](docs/guides/inlay-male-plug.md) |
| **2D Pocket (+ Rest Machining)** | `pocket` | `1/4"` / `1/16"` End Mill or `24mm` Surfacing Bit | [docs/guides/pocket.md](docs/guides/pocket.md) |
| **2D Profile Cutout (+ Holding Tabs)** | `profile` | `1/4"` / `1/16"` End Mill | [docs/guides/profile.md](docs/guides/profile.md) |
| **3D Relief Carving** | `relief` | `0.5mm` Tapered Ball Nose (+ `1/4"` Roughing Bit) | [docs/guides/relief.md](docs/guides/relief.md) |

## Operations & Contour Assignments

Combine multiple carving, pocketing, and profile cutout steps on the same stock board using the **Layers** and **Operations & Contour Assignment** panels — see the complete workflow & reference guide in [docs/guides/operations-and-contours.md](docs/guides/operations-and-contours.md):

- **Layer Organization & Visibility:** Group contours onto color-coded layers (`+ Layer`, `+ Frame`, `Move Sel`), hide layers to exclude them from both preview and toolpaths, or lock layers to protect geometry while arranging other parts.
- **Single-Operation Subset Filtering:** Click **`Assign Selected (N)`** in Single Operation Mode to cut only selected contours while keeping other vectors visible and untouched on the stock.
- **Multi-Operation Stacks & Template Library Editor:** Build custom multi-tool stacks (`+ Add Op`), open the visual **Multi-Op Template Library Editor** (`Library` / `Save`) to create, reorder, duplicate, delete, import, and export reusable `.ocf-template.json` templates, bind each step to either specific contours (**`Assign Sel (N)`**) or a dynamic layer (**`Assign Layer`**), reorder cutting sequence, toggle individual steps on/off, and export either **Combined (`M0` tool-change pause)** or **Separate per-tool `.nc`** files for CNCjs.

### Multi-Operation Stack (V-Carve Contour Subset + Cutout Layer with Tabs)
![OpenCarveForge Multi-Operation Stack with Per-Operation Contour and Layer Assignment](docs/screenshots/operations-multi-op-stack.png)

### Single-Operation Contour Subset Assignment
![OpenCarveForge Single-Operation Contour Subset Assignment](docs/screenshots/operations-single-contour-subset.png)

## Implemented Features

- **2D Vector & Text Importers (`src/cam/importers/`):**
  - **SVG (`svg.ts`):** Headless pure-TypeScript parser (`viewBox`, `mm`/`in`/`px` at 96 DPI, Beziers/arcs, nested `<g>` transforms & layer labels).
  - **DXF (`dxf.ts`):** Pure-TypeScript ASCII DXF parser (`$INSUNITS`, `LINE`, `LWPOLYLINE` bulge arcs, `POLYLINE`, `CIRCLE`, `ARC`, `ELLIPSE`, NURBS `SPLINE`, `BLOCKS`/`INSERT`, layer preservation, and open-segment stitching).
  - **TTF/OTF & Single-Line `.cxf` / Hershey Text Engraving (`text.ts`, `builtinFont.ts`, `cxf.ts`):** `opentype.js` multi-line outline fonts + pure-TypeScript QCAD/F-Engrave `.cxf` single-line stick font parser (`L`/`A`/`AR` strokes, stroke chaining) + built-in Hershey Simplex stick font for fast centerline scoring without double walls, with kerning, alignment, circular arc layout, rotation, and engraved centerline box/circle borders.
  - **Bitmap / Image Tracing (`bitmap.ts`, `BitmapTracePanel.tsx`):** PNG/JPG black-and-white Marching Squares contour tracer with live threshold preview, invert, despeckling, smoothing, and RDP simplification.
- **3D Relief Importers:**
  - **Direct 16-Bit PNG & 16/32-Bit TIFF Loader (`heightmap.ts`, `inflate.ts`, `HeightmapLoaderPanel.tsx`):** Pure-TypeScript binary decoder preserving all 65,536 Z levels (Uncompressed, LZW, Deflate, PackBits, horizontal predictor, float64 downsampling, invert, and Z-range normalization).
  - **STL Mesh Rasterizer (`StlHeightmapLoader.tsx`):** Orthographic WebGL Z-depth heightmap rasterizer for `.stl` models.
- **CAM Toolpath Solvers (`src/cam/solvers/`, `src/cam/arcs.ts`):**
  - **Medial-Axis V-Carving (`vcarve.ts`, `clearing.ts`):** `d3-delaunay` Voronoi extraction with object-angle smooth-curve spur pruning, stay-down continuous medial trail traversal, variable V-bit depth math, multi-pass stepdowns, flat-bottom clearing with selectable **Concentric / Linear X / Linear Y / Crosshatch** stay-down passes, two-bit roughing/cleanup (skipping interior air-cutting inside flat-cleared regions), and one-click **Invert / Raised Artwork** framing (`Rounded Box` / `Rectangle Box` / `Circle`).
  - **Prismatic V-Carve Inlays (`inlay.ts`, `clearing.ts`, `InlayCrossSectionDiagram.tsx`):** F-Engrave female pocket & mirrored male plug with exact wall-mating allowances (`inlayDepth`, `glueGap`, `topAirGap`), non-gouging concave-corner V-bit ramping, plug borders (`Contour Trench`, `Bounding Box`, `Bounding Circle`), two-bit flat cleanup (`Concentric` / `Linear X` / `Linear Y` / `Crosshatch`) that automatically clears the full 360° outer perimeter and 100% of interior pockets while keeping the V-bit focused strictly on tapered mating walls and tight unmachined corners (skipping outer scrap-border waste passes), and an interactive 2D mating cross-section diagram (exploded/seated fit slider, stroke-width scrub, live hover dimension callouts, and depth-clamp warnings).
  - **2D Pocketing, Rest Machining & Profile Cutouts (`pocket.ts`):** `clipper2-ts` island-aware pocketing, one-click **Invert / Raised Artwork** mode, multi-tool rest machining, 3D helical ramp entries for circular pockets & tight plunge zones, and interactive draggable holding tabs.
  - **3D Relief Carving (`relief.ts`):** Tapered ball-nose/endmill collision dilation, Z-level roughing, and `raster_x`/`raster_y`/`raster_45` serpentine finishing.
  - **`G2`/`G3` Arc Fitting, Rapid-Travel Optimization, Two-Sided Flip & XY Tiling (`arcs.ts`, `optimize.ts`, `tiling.ts`, `post/grbl.ts`):** Tangent circular arc fitting (`MOVE_ARC`) emitting GRBL 1.1+ Error-33-safe `G2`/`G3` with incremental `I`/`J` offsets, nearest-neighbor path ordering to minimize `G0` air-travel, symmetric alignment dowel pin holes + mirrored bottom-side flip machining, and Liang-Barsky 3D-Z-interpolated XY job tiling into numbered per-tile `.nc` files for oversized boards.
- **Interactive 2D/3D Workspace (`Canvas2D.tsx`, `Viewport3D.tsx`, `ExampleProjectsModal.tsx`, `GCodeInspectorPanel.tsx`, `ParamTooltip.tsx`, `ToastContainer.tsx`, `CollapsibleSection.tsx`, `PreFlightSummaryCard.tsx`, `LayersAndOperationsPanel.tsx`):**
  - Resizable Split 2D/3D workspace (draggable/keyboard-accessible divider + full-screen sidebar collapse toggle) with a **High-Contrast / Bright-Workshop** light theme toggle (`Dark` / `Bright`, persisted in `localStorage`) for bright garage or shop lighting, a lazy-loaded **Quick-Start Example Projects** picker backed by 5 downloadable [`examples/*.ocf`](examples/README.md) starter files, non-blocking **Toast Notifications** with next-step actions (`Inspect G-Code`, `Toolpath Settings`, `View 2D` / `3D Preview`, `Save .ocf`), `All` / `Design` / `Toolpath` / `Export` workflow tabs, collapsible accordion sections, contextual `?` parameter tooltips with mini blueprint SVG diagrams, full-file virtualized GRBL G-Code Inspector with per-tool tabs and 3D line highlighting, worker-computed Pre-Flight Safety Checklist & Job Summary Card (deepest Z vs. stock thickness, X/Y cut envelope, per-tool runtimes, clickable hazard warnings), **multi-bit per-tool path coloring** (`Color: Tool` / `Color: Depth` toggle) with synchronized 2D/3D clickable **Tool Filter Legends** that isolate both toolpaths and the **3D carved wood simulation** per bit, 3D animated spinning-bit toolpath playback scrubber (`0.5×`–`10×`, live `G0`/`G1`/`G2/G3` & Z readout, dynamic bit-geometry swapping at every tool change, and clickable colored tool-change jump markers) + quick camera presets (`Top`, `Front`, `Side`, `Iso`, `Fit Stock`), 2D graduated Work-Origin rulers (`mm`/`in`) with sliding cursor hairlines, configurable grid-snap pitch, visual dashed center/edge smart alignment guides, Work-Origin-relative `X`/`Y`/`W`/`H`/`Rot°` numeric transform bar, drag/scale/rotate/mirror/align/distribute layout tools, layer visibility/locking, per-operation contour subset assignment, draggable holding tabs, worker-side 3D carved wood simulation (`simulation.ts`), `mm`/`in` display toggle, configurable Work Origin, and single/combined/separate-file GRBL `.nc` export.
- **GRBL 1.1+ Post-Processor Customization (`src/cam/post/grbl.ts`, `src/cam/engine.ts`):**
  - Editable custom header preamble and footer postamble, configurable spindle spin-up dwell (`G4 P<sec>` after every `M3`), optional `M7`/`M8`/`M9` coolant & vacuum relay controls (with automatic shutoff/restart across multi-tool `M0` tool changes), and GRBL axis-synchronized per-axis (`X`/`Y`/`Z`) rapid speed runtime estimation.
- **Project Persistence & Custom Tool Presets (`src/cam/project.ts`, `src/store/indexedDb.ts`, `src/store/projectStore.ts`, `src/utils/fileDialog.ts`):**
  - Automatic debounced **IndexedDB project autosave** (with `pagehide` / `visibilitychange` flush) and lossless **`.ocf` JSON project save/open** plus **GRBL `.nc` G-code export** using native OS Save File / Folder dialogs (`showSaveFilePicker` / `showDirectoryPicker` in Chromium browsers over `https://` or `localhost`, with automatic browser-download fallback in Firefox/Safari — enable *"Always ask you where to save files"* in Firefox or *"Ask for each download"* in Safari if you want a save prompt), preserving imported SVGs/DXFs/text/traced contours, 16-bit/32-bit `Float32Array` relief heightmaps (little-endian IEEE-754 Base64), layers, holding tabs, custom tool presets, templates, and job settings across reloads.
  - Per-project tool parameter edits retained across bit switches, customizable persistent default tool library (`Save Default`, `Save As New`, one-click factory `Reset`, stored in `localStorage`), and portable Tool Library `.json` export/import inside the Tool Geometry & Feeds panel.

## Quick Start

```bash
npm install
npm run dev
```

### Verification & Build Commands

```bash
npm run typecheck   # TypeScript strict type check (tsc --noEmit)
npm test            # Vitest pure-Node unit & GRBL safety suite
npm run build       # Typecheck + Vite production bundle (including cam.worker.ts)
npm run docs:dev    # Start local VitePress user docs server on http://localhost:5174/docs/
npm run docs:build  # Build static searchable VitePress docs into dist/docs/
```

### Automated Local / Cluster PR Review (Ollama + `gh`)

Review any Pull Request (or local branch diff) against [`.github/pr-review-checklist.md`](.github/pr-review-checklist.md) using an Ollama instance (local or hosted on a Rancher / Kubernetes cluster):

```bash
# List models available on your Ollama server
OLLAMA_HOST=https://ollama.your-cluster.local npm run review:pr -- --list-models

# Dry-run review of PR #20 (prints to stdout; supports aliases: fast, balanced, deep, max, llama)
OLLAMA_HOST=https://ollama.your-cluster.local npm run review:pr -- 20 --model fast

# Multi-model review or fallback model, posting/updating directly on GitHub PR #20
OLLAMA_HOST=https://ollama.your-cluster.local npm run review:pr -- 20 --model fast,llama --post
OLLAMA_HOST=https://ollama.your-cluster.local npm run review:pr -- 20 --model deep --fallback-model fast --post

# Review local branch changes against main before opening a PR
OLLAMA_HOST=https://ollama.your-cluster.local npm run review:pr -- --local
```

## System Architecture

```mermaid
flowchart LR
  subgraph UI["Main Thread (React + Zustand + Three.js)"]
    App["App.tsx / Mode-Scoped Sidebar + utils/units.ts"]
    Store["store/projectStore.ts"]
    Persist["store/indexedDb.ts + cam/project.ts (.ocf) + utils/fileDialog.ts"]
    Panels["Layers, Inlay Cross-Section, Bitmap, 16-Bit & STL Panels"]
    Canvas2D["Canvas2D.tsx (2D CAD & Tabs)"]
    View3D["Viewport3D.tsx (R3F Carved Wood & Toolpath)"]
    Export["GRBL .nc Export"]
  end

  subgraph Worker["Web Worker (workers/cam.worker.ts)"]
    Importers["cam/importers/* (SVG, DXF, TTF/CXF, Bitmap, 16-Bit PNG/TIFF + inflate.ts)"]
    Engine["cam/engine.ts + templates.ts + cad.ts"]
    Solvers["cam/solvers/* (V-Carve, Inlay, Pocket/Profile, Relief) + clearing.ts + optimize.ts"]
    Arcs["cam/arcs.ts (G2/G3 Arc Fitting & Tessellation)"]
    Sim["cam/simulation.ts (3D Carved Stock)"]
    Post["cam/post/grbl.ts (GRBL 1.1+)"]
  end

  App --> Store
  Store <--> Persist
  Panels --> Store
  Canvas2D --> Store
  App -- "Import / Trace / Decode / Font" --> Importers
  Importers -- "Contour2D[] / HeightmapGrid" --> Store
  Store -- "WorkerRequest (JobConfig)" --> Engine
  Engine --> Solvers
  Solvers --> Arcs
  Arcs --> Post
  Arcs --> Sim
  Engine -- "Transferable Float32Array + Uint8Array + toolIndexBuffer" --> Canvas2D
  Engine -- "Transferable Float32Array + Uint8Array + toolIndexBuffer" --> View3D
  Sim -- "Transferable simHeights + perToolSimHeights Float32Array" --> View3D
  Post -- "GRBL 1.1+ .nc String(s)" --> Export
```

## Project Structure

- `AGENTS.md` — Multi-agent roles, coordinate/isolation invariants, and build gates
- `.agents/skills/cam-ts-qa/SKILL.md` — Automated GRBL G-code safety, arc/inlay/centerline geometry, & worker buffer verification checklist
- `.agents/skills/cam-security-review/SKILL.md` — Client-side parser bounds, `.ocf` JSON validation, GRBL comment sanitization, XSS hygiene, & `npm audit` checklist
- `.agents/skills/cad-ui-design/SKILL.md` — Dark-workshop CAD/CAM UI design system, mode-scoped disclosure, `mm`/`in` input ergonomics, & 1440×900 split-pane conventions
- `.agents/skills/docs-sync/SKILL.md` — Automated documentation, Mermaid diagram, and TSDoc parity checklist
- `.agents/skills/add-job-setting/SKILL.md` — End-to-end checklist for adding/updating persisted CAM parameters across types, store, IndexedDB, `.ocf`, `mm`/`in` UI, tests, and docs
- `.agents/skills/docs-screenshots/SKILL.md` — Standardized 1440×900 workspace screenshot & `public/og-preview.png` refresh workflow
- `.agents/skills/release-publish/SKILL.md` — Semantic version bump, verification, tagging (`vX.Y.Z`), and GitHub Pages publish workflow
- `.agents/skills/work-github-issue/SKILL.md` — End-to-end workflow to pick up `status:todo` GitHub issues, implement on a branch, open a PR (`Closes #<num>`), run Ollama PR review, and mark `status:in-review`
- `docs/ARCHITECTURE_CONTEXT.md` — Architectural decisions, default tool presets, and system data-flow diagram
- `docs/ROADMAP.md` — Completed capabilities and remaining feature roadmap
- `docs/.vitepress/` — Dark-workshop VitePress site config & theme building searchable HTML user docs into `dist/docs/` (`/open-carve-forge/docs/` on GitHub Pages)
- `docs/guides/` — Step-by-step how-to guides & parameter references (`parameters.md`, `vcarve.md`, `inlay-*.md`, `pocket.md`, `profile.md`, `relief.md`, `operations-and-contours.md`)
- `docs/screenshots/` — Captured workspace screenshots referenced in `README.md` and `docs/guides/`
- `src/cam/` — Pure TypeScript geometry, importers, solvers, arc fitter, `.ocf` JSON project serializer (`project.ts`), stock simulator, and GRBL post-processor (zero React/Three/DOM imports)
- `src/workers/cam.worker.ts` — Off-main-thread Web Worker with zero-copy `ArrayBuffer` transfers
- `src/store/` — Zustand state store (`projectStore.ts`) and browser IndexedDB autosave adapter (`indexedDb.ts`) for jobs, layers, selections, transforms, custom tools, templates, and holding tabs
- `src/components/` — React + Tailwind + React Three Fiber 2D/3D workspace & importer panels
- `scripts/review-pr.mjs` — Zero-dependency Ollama + `gh` CLI pull-request reviewer powered by `.github/pr-review-checklist.md`
- `tests/` — Vitest pure-Node unit & GRBL G-code safety test suite

## License

OpenCarveForge is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [LICENSE](LICENSE) for details. G-code (`.nc`) and project files (`.ocf`) you generate with OpenCarveForge are entirely your own.
