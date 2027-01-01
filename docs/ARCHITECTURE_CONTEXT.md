# Architecture Context & Design Decisions

This document is the living architectural reference for **OpenCarveForge**, documenting core design decisions, coordinate & buffer contracts, module boundaries, default tool presets, persistence formats, and build/deployment wiring. For feature status and upcoming work, see [docs/ROADMAP.md](./ROADMAP.md).

## Core Architectural Decisions
1. **Deliverable Scope:** Strictly a zero-install, browser-only 2.5D/3D CAM toolpath and GRBL 1.1+ G-code generator producing standalone `.nc` files for CNCjs (no backend server and no live Web Serial machine streaming).
2. **100% Pure-TypeScript CAM Engine (`src/cam/`):**
   - Chosen over a Python/Docker backend for zero-install browser distribution, instant Web Worker execution, and pure-Node Vitest testability with zero DOM/React/Three.js imports.
   - **2D Polygon Booleans & Offsetting:** Pure-TypeScript `clipper2-ts` (zero WASM binaries or async runtime init).
   - **Medial-Axis V-Carving & Prismatic Inlays:** `d3-delaunay` Voronoi extraction pruned to interior medial skeletons with variable V-bit depth ($z = -r / \tan(\theta / 2)$) and F-Engrave-compatible female/male inlay allowances.
   - **Pure-TS Binary & Vector Importers:** Headless parsers for `.svg`, `.dxf`, `.ttf`/`.otf`/`.woff` (`opentype.js`), `.cxf` single-line stick fonts, B&W bitmap Marching Squares tracing, and 16-bit PNG / 16- & 32-bit TIFF heightmaps (`inflate.ts` zlib/DEFLATE/LZW/PackBits).
   - **3D Relief Carving:** Accepts 16-bit/32-bit heightmaps directly in the worker, or STL meshes rasterized to an orthographic Z-depth `Float32Array` via Three.js `WebGLRenderTarget` (`StlHeightmapLoader.tsx`) before transferring to the worker.
3. **Key Capabilities Targeted (Beyond Basic Browser CAM Tools):**
   - **Prismatic V-Carve Inlays:** Matching female pocket + mirrored male plug with `inlayDepthMm`, `glueGapMm`, `topAirGapMm`, configurable flat-bottom cleanup directions (`concentric`/`x`/`y`/`crosshatch`), and interactive mating cross-section preview.
   - **Hardwood-Safe Entries & Arcs:** Sloped/helical ramp entries and GRBL Error-33-safe `G2`/`G3` circular arc fitting (`src/cam/arcs.ts`) with customizable GRBL preambles, spindle dwell (`G4 P`), and coolant/vacuum relays (`M7`/`M8`/`M9`).
   - **Multi-Bit Operation Stacks & Templates:** Per-operation contour/layer assignments, reusable JSON templates, and separate numbered per-tool `.nc` export (or combined `M0` tool-change G-code).

## Coordinate Frames & Geometry Contracts
- **Units:** Every internal coordinate, tool dimension, depth limit, feed rate (`mm/min`), and allowance in `src/cam/`, `src/workers/`, `src/store/`, IndexedDB, and `.ocf` files is IEEE-754 float64 in **millimeters (`mm`)** (angles in degrees, ratios in `[0, 1]`). Imperial (`in`) conversion lives strictly in the React UI layer via `src/utils/units.ts`.
- **Stock Space vs. Work Origin:**
  - Internal geometry and toolpaths live in **stock space**: `(0, 0)` at bottom-left, `+X` right, `+Y` up, `Z = 0.0` at top-of-stock (cutting depths `Z < 0`, safe clearance rapids `Z >= safeZMm`).
  - Only at G-code emission time does `getWorkOriginOffsetMm()` in `src/cam/post/grbl.ts` shift `(X, Y)` coordinates to the selected Work Origin (`center` default, or any stock corner).
- **Contour Semantics (`Contour2D`):**
  - `closed: true` (default) represents closed polygon loops; pockets, V-carving, and Invert/Raised Text use **EvenOdd** parity so nested islands and letter holes (`O`, `A`, `R`) are preserved.
  - `closed: false` represents open polylines (e.g., `.cxf` / Hershey single-line stick fonts) scored directly along their centerline without closing or wall inflation.

## Rapid-Travel Ordering & `MutableCursor2D` Threading (`src/cam/optimize.ts`)
To minimize non-cutting `G0` air-travel across disconnected letters, pockets, scanlines, and profile cutouts without compromising machining safety, all 2D/2.5D solvers (`clearing.ts`, `pocket.ts`, `vcarve.ts`, `inlay.ts`) share a pure-TypeScript nearest-neighbor optimization layer backed by **`MutableCursor2D`**:
- **Shared Tool-Position Cursor (`{ x, y }` in stock-space `mm`):** Solvers seed a `MutableCursor2D` at the work origin `(offsetX, offsetY)` and pass the *same* mutable object through sequential stages (e.g., region ordering → concentric rings or X/Y serpentine scanlines → perimeter cleanup → medial-axis V-carve chains). Each optimizer updates `cursor.x` and `cursor.y` in place to the exact exit vertex of the last emitted path so the next stage chooses the nearest entry point rather than hopping back across the board.
- **Deterministic Seeding & Non-Finite Guards:** When `cursor` is omitted—or if upstream geometry ever produces non-finite (`NaN`/`Infinity`) coordinates—each optimizer falls back cleanly to a geometry-derived seed (first chain's `start`, first non-empty loop's vertex `0`, or deepest nesting tier's first non-empty loop) and repairs the cursor to a finite exit coordinate instead of dropping toolpaths.
- **Preserved CAM Invariants:**
  - `orderOpenChainsNearestNeighbor()` allows bidirectional reversal (`allowReverse = true` default) for open strokes/scanlines, or preserves direction when `allowReverse = false`.
  - `orderClosedLoopsNearestNeighbor()` + `rotateClosedLoop()` pick the closest entry vertex while strictly preserving polygon winding (climb vs. conventional milling direction is never flipped).
  - `orderProfileLoopsInnerBeforeOuter()` groups closed profile loops by topological containment depth and threads the cursor from deepest interior holes (`depth > 0`) outward to enclosing perimeters (`depth === 0`), preventing parts from detaching before interior holes finish.
  - `partitionPaths64IntoRegions()` groups each even-depth outer boundary with its immediate odd-depth islands so multi-pocket clearing finishes one pocket completely before hopping to the next nearest pocket.

## Web Worker Protocol & Buffer Contracts (`src/workers/cam.worker.ts`)
All geometry parsing, font tessellation, toolpath solving, arc fitting, 3D stock carving simulation, and GRBL G-code formatting execute off the main thread in an ES module Web Worker:
- **Request Types (`WorkerRequest`):** `compute`, `import_svg`, `import_dxf`, `trace_bitmap`, `import_heightmap`, `load_font`, and `render_text`. Every request carries a monotonically increasing `requestId` so the UI ignores stale out-of-order responses.
- **Zero-Copy Transferable Buffers (`compute_result`):**
  - `vertexBuffer: Float32Array` — flat segment endpoint pairs `[x1, y1, z1, x2, y2, z2, ...]` (6 floats per segment, tessellating `MOVE_ARC` curves for smooth 2D/3D preview).
  - `moveTypeBuffer: Uint8Array` — 1 byte per segment (`0 = MOVE_RAPID (G0)`, `1 = MOVE_FEED (G1)`, `2 = MOVE_ARC (G2/G3)`).
  - `toolIndexBuffer: Uint8Array` + `toolPalette: ToolpathToolMeta[]` — 1 byte per segment mapping every preview segment to its distinct `ToolBit` for multi-bit 2D/3D color-by-tool rendering, interactive bit filtering, and live 3D playback cutter swapping with timeline tool-change markers.
  - `simHeights: Float32Array` (+ `perToolSimHeights?: Float32Array[]` for multi-bit jobs) — 2D carved stock heightfield (`simWidth × simHeight`, default 160-cell resolution) rendered as a shaded wood mesh in `Viewport3D.tsx`, supporting instant client-side per-tool simulation filtering via element-wise `min`.

## Persistence & File Format Architecture
- **IndexedDB Autosave (`src/store/indexedDb.ts`):** Database `open-carve-forge` (store `projects`, key `autosave-current`), debounced 500 ms plus `pagehide`/`visibilitychange` flush. Stores `ProjectSnapshot` via native structured cloning so `Float32Array` heightmaps require zero Base64 overhead.
- **User Default Tool Library (`src/cam/presets.ts`, `src/store/projectStore.ts`):** Per-project edits in **Tool Geometry & Feeds** immediately sync into the active project's `tools` list so switching bits preserves edits until a new/different project is loaded. Clicking **Save Default** (on built-in or custom bits) or **Save As New** persists the user's preferred defaults in `localStorage` (`open-carve-forge:tools:v1`) for future **New** projects, with one-click **Reset Default** for modified built-in presets and portable `.json` export/import (`format: "open-carve-forge-tools"`, `MAX_TOOL_LIBRARY_JSON_BYTES = 5 MiB`, `MAX_USER_TOOLS = 256`).
- **Portable `.ocf` Project Files (`src/cam/project.ts`):** JSON files (`format: "open-carve-forge-project"`, `version: 1`) saved/opened via native OS file pickers (`src/utils/fileDialog.ts` using `showSaveFilePicker` with anchor-download fallback). Heightmaps are encoded as lossless IEEE-754 little-endian `Float32Array` Base64.
- **Backwards Compatibility:** Both IndexedDB hydration and `.ocf` imports flow through `parseProjectFromObject()`, which validates finite numbers and supplies safe defaults for any fields absent in older `.ocf` or legacy `.ovc` files.

## Untrusted File Importer Safety Bounds
All client-side file importers execute off the main thread in `src/workers/cam.worker.ts` with explicit resource ceilings so malformed or adversarial files fail cleanly with actionable error messages rather than hanging or exhausting browser memory:
- **SVG (`src/cam/importers/svg.ts`):** Linear-time character-scanner attribute parsing (`Object.create(null)`, case-insensitive `__proto__`/`constructor`/`prototype` filtering, `MAX_SVG_ELEMENT_ATTRS = 128`), `<g>`/`<a>`/`<svg>` nesting cap (`MAX_SVG_NESTING_DEPTH = 64`), and global geometry budgets (`MAX_SVG_CONTOURS = 20,000`, `MAX_SVG_TOTAL_VERTICES = 250,000`).
- **DXF (`src/cam/importers/dxf.ts`):** Active-block cycle detection (`visitingBlocks` with sibling-reuse preservation), `INSERT` nesting depth (`MAX_DXF_INSERT_DEPTH = 16`) and array repeat limits (`MAX_DXF_INSERT_ARRAY_AXIS = 256`, `MAX_DXF_INSERT_GRID_CELLS = 4096`), and global geometry budgets (`MAX_DXF_CONTOURS = 20,000`, `MAX_DXF_TOTAL_VERTICES = 250,000`).
- **16-Bit PNG & 16/32-Bit TIFF Heightmaps (`src/cam/importers/heightmap.ts`, `inflate.ts`):** Strict decompressed stream byte cap (`DEFAULT_MAX_DECOMPRESSED_BYTES = 128 MiB`, tightened to exact PNG scanline size), dimension/pixel ceilings (`MAX_HEIGHTMAP_DIMENSION = 8192`, `MAX_HEIGHTMAP_PIXELS = 32,000,000`), and TIFF IFD/tag/strip/tile caps (`MAX_TIFF_IFD_ENTRIES = 1024`, `MAX_TIFF_TAG_VALUES = 65,536`, `MAX_TIFF_CHUNKS = 65,536`).
- **`.ocf` Project JSON Deserialization (`src/cam/project.ts`):** Prototype-pollution-safe JSON reviver (`__proto__`/`constructor`/`prototype` stripped), payload cap (`MAX_PROJECT_JSON_BYTES = 50 MiB`), strict `sanitizeTemplate()` routing for embedded templates, allowlisted layer sanitization (with hex color validation), non-finite heightmap float scrubbing, and upper ceilings (`MAX_PROJECT_HEIGHTMAP_DIMENSION = 2048`, `MAX_PROJECT_CONTOURS = 20,000`, `MAX_PROJECT_TOTAL_VERTICES = 250,000`, `MAX_PROJECT_LAYERS = 256`, `MAX_PROJECT_TEMPLATES = 128`).
- **Bitmap Tracing, STL Uploads & File Exports (`src/cam/importers/bitmap.ts`, `src/components/BitmapTracePanel.tsx`, `src/components/StlHeightmapLoader.tsx`, `src/utils/fileDialog.ts`):** Bitmap upload size cap (`MAX_BITMAP_FILE_BYTES = 50 MiB`, `try/finally` object-URL cleanup, and toast + inline error reporting), bitmap tracing caps (`MAX_BITMAP_TRACE_DIMENSION = 4096`, `MAX_BITMAP_TRACE_PIXELS = 16,777,216`, bounded despeckle component scratch buffers, and explicit pixel buffer length checks), STL file-size (`MAX_STL_FILE_BYTES = 100 MiB`) & triangle-count (`MAX_STL_TRIANGLES = 2,000,000`) guards with `try/finally` WebGL resource disposal, and central `sanitizeDownloadFilename()` protection against path traversal, control chars, Windows reserved device names, and batch filename collisions.

## Module Directory Map

| Area | Modules | Responsibility |
| :--- | :--- | :--- |
| **Core CAM Types & Orchestration** | `src/cam/types.ts`, `src/cam/engine.ts`, `src/cam/preflight.ts`, `src/cam/templates.ts`, `src/cam/presets.ts` | Canonical `mm` data types, single/multi-op job dispatch, off-thread pre-flight safety analysis, built-in templates, default tool library |
| **CAM Solvers & Geometry** | `src/cam/solvers/{vcarve,inlay,pocket,relief}.ts`, `src/cam/clearing.ts`, `src/cam/optimize.ts`, `src/cam/arcs.ts`, `src/cam/cad.ts`, `src/cam/simulation.ts` | Medial-axis V-carve, prismatic inlay, pocketing/rest/tabs, 3D relief, X/Y/crosshatch cleanup, nearest-neighbor rapid-travel & inner-before-outer ordering, `G2`/`G3` arc fitting, CAD transforms/layers/invert, 3D wood simulation |
| **Headless Importers** | `src/cam/importers/{svg,dxf,text,builtinFont,cxf,bitmap,heightmap,inflate}.ts` | Pure-TS SVG & DXF (with cycle detection, nesting/array caps & contour/vertex budgets), TTF/OTF/WOFF, CXF/Hershey stick fonts, B&W bitmap tracing, and bounded 16-bit PNG & 16/32-bit TIFF decoding (with `maxOutputBytes` & dimension/IFD safety ceilings) |
| **Post-Processor & Project Schema** | `src/cam/post/grbl.ts`, `src/cam/project.ts` | GRBL 1.1+ `.nc` generation with comment-breakout sanitization (`sanitizeGrblComment`), custom preamble/postamble safety detection, per-axis runtime estimation, `.ocf` JSON serialize/deserialize |
| **Worker & State** | `src/workers/cam.worker.ts`, `src/store/{projectStore,toastStore,indexedDb}.ts` | Off-main-thread CAM worker, Zustand project & toast notification stores, IndexedDB autosave |
| **UI & Utilities** | `src/App.tsx`, `src/components/{Canvas2D,Viewport3D,CollapsibleSection,ExampleProjectsModal,GCodeInspectorPanel,ParamTooltip,PreFlightSummaryCard,ToastContainer,LayersAndOperationsPanel,TemplateLibraryModal,InlayCrossSectionDiagram,BitmapTracePanel,HeightmapLoaderPanel,StlHeightmapLoader}.tsx`, `src/utils/{units,fileDialog,workspaceLayout,docsUrl,paramTooltips,gcodeInspector,toolpathPlayback,theme,canvasGuides,exampleProjects}.ts`, `examples/*.ocf` | Mode-scoped dark-workshop & high-contrast bright-workshop sidebar with workflow tabs, collapsible accordions, lazy-loaded Quick-Start example `.ocf` picker, parameter tooltips, pre-flight safety summary, actionable toast notifications, virtualized G-code inspector, resizable 2D/3D split viewport with Work-Origin rulers & smart guides, importer/diagram panels, `mm`/`in` formatting, native file dialogs, and `localStorage` layout/theme persistence |

## Target Machine & Default Tool Presets (`src/cam/presets.ts`)
- **Reference Router:** FoxAlien Masuter 3S (NEMA 23 closed-loop, 400W spindle, GRBL 1.1+ controller via CNCjs).

| Preset ID | Tool Name | Type | Diameter | Angle / Tip | Stepdown | Stepover | Feed / Plunge (`mm/min`) | RPM |
| :--- | :--- | :--- | ---: | :--- | ---: | ---: | :--- | ---: |
| `vbit-60` | 60° V-Bit (0.1mm tip) | `vbit` | 12.7 mm | 60° / 0.1 mm | 2.0 mm | 15% | 1200 / 400 | 16000 |
| `vbit-30` | 30° V-Bit (0.1mm tip) | `vbit` | 6.35 mm | 30° / 0.1 mm | 1.5 mm | 12% | 1000 / 350 | 18000 |
| `endmill-6.35` | 1/4" (6.35mm) Upcut End Mill | `endmill` | 6.35 mm | — | 2.5 mm | 40% | 1800 / 500 | 16000 |
| `endmill-1.5875` | 1/16" (1.59mm) Upcut End Mill | `endmill` | 1.5875 mm | — | 1.0 mm | 35% | 900 / 300 | 18000 |
| `tbn-0.5` | 0.5mm Tapered Ball Nose | `tapered_ballnose` | 6.35 mm | 10° / 0.5 mm | 3.0 mm | 10% | 2000 / 600 | 18000 |
| `surfacing-24` | 24mm Spoilboard Surfacing Bit | `surfacing` | 24.0 mm | — | 1.0 mm | 65% | 2400 / 400 | 14000 |

## Build, Versioning & Deployment (`vite.config.ts`)
- **Bundling & CSP:** Vite 6 builds an ES module Web Worker (`worker.format = 'es'`) and splits `three`, `@react-three/fiber`, and `@react-three/drei` into a dedicated `three` vendor chunk. Production `index.html` ships a strict `<meta http-equiv="Content-Security-Policy">` (`default-src 'self'; script-src 'self'; worker-src 'self' blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'`); a serve-only `devCspPlugin` in `vite.config.ts` relaxes only local `vite dev` HMR/React Refresh while leaving `dist/index.html` untouched.
- **Version Injection (`__APP_VERSION__`):** Resolved at build time from `VITE_APP_VERSION` or Git tag (`vX.Y.Z`) during GitHub Actions tag deploys, falling back to `v<package.json version>-dev` locally. Displayed in the UI badge and GRBL `.nc` header.
- **GitHub Pages Publishing:** `.github/workflows/deploy-pages.yml` (running on Node 22 with job-scoped least-privilege permissions and `env:`-passed tag validation) deploys strictly on semantic version tags (`vMAJOR.MINOR.PATCH`) or manual dispatch, resolving `VITE_BASE` for repository subpath hosting (`/open-carve-forge/`), and builds the standalone VitePress user manual (`npm run docs:build` → `dist/docs/`, served at `/open-carve-forge/docs/`) directly from `docs/` without adding any bytes to the main React/Three.js bundle.

## Milestone Summary
- **Milestones 1–3 (Complete):** Medial-axis V-carve & prismatic inlay solvers, `clipper2-ts` pocketing/rest/tabs, `G2`/`G3` arc fitting & helical entries, 16-bit PNG/TIFF & STL 3D relief carving, and GRBL post-processor customization.
- **Milestone 4 / `v1.0.0` (Complete):** SVG/DXF/TTF/CXF/Bitmap importers, 2D CAD canvas, layers & per-op contour assignment, inlay cross-section diagram, X/Y/crosshatch cleanup, Invert/Raised Text mode, V-carve/clearing vertical retract optimization, visual Multi-Op Template Library Editor, Two-Sided Job Flip & XY Job Tiling, 3D animated spinning-bit toolpath playback & camera presets, Pre-Flight Safety Checklist, and IndexedDB autosave & `.ocf` persistence.
- **Milestone 5 / `v1.1.0` (Complete):** Searchable VitePress `/docs/` manual (`#30`), inline `?` parameter tooltips with mini SVG diagrams (`#16`), upgraded full-file virtualized G-Code Inspector with per-tool tabs & 3D line highlighting (`#15`), High-Contrast / Bright-Workshop theme toggle (`#19`), actionable Toast Notifications (`#18`), `MutableCursor2D` docs & edge-case tests (`#27`), 2D Canvas Work-Origin Rulers, Smart Alignment Guides & Numeric Transform Bar (`#14`), and Built-In Example Projects (`examples/*.ocf`) + lazy-loaded Quick-Start Picker (`#17`).
- **Milestones `v1.1.1` – `v1.1.3` (Complete):** Build-time static VitePress Mermaid SVG rendering and centerline text borders (`v1.1.1`); client-side parser/upload/filename/CSP/workflow security hardening and zero-vulnerability Vite 6 + Vitest 5 upgrades (`v1.1.2`); per-project tool edit retention & persistent customizable default tool library (`#77`), exact prismatic inlay male plug mating math + concave-corner ramping (`#79`), full 360° two-bit male plug perimeter + 100% interior-pocket clearing (`#81`, `#86`), and multi-bit per-tool 2D/3D coloring, synchronized tool filtering, per-tool 3D carved wood simulation, and dynamic bit-swapping 3D playback (`#84`). Remaining future enhancements (drag-and-drop import, keyboard shortcuts, worker progress/cancellation, undo/redo) are tracked in [docs/ROADMAP.md](./ROADMAP.md).

## System Architecture & Data Flow

```mermaid
flowchart LR
  subgraph UI["Main Thread (React + Zustand + Three.js)"]
    App["App.tsx / Mode-Scoped Sidebar + utils/units.ts"]
    Store["store/projectStore.ts"]
    Persist["store/indexedDb.ts + cam/project.ts (.ocf) + utils/fileDialog.ts"]
    Panels["Layers, Template Library Editor, Inlay Cross-Section, Bitmap Trace, 16-Bit & STL Panels"]
    Canvas2D["Canvas2D.tsx (2D CAD & Holding Tabs)"]
    View3D["Viewport3D.tsx (R3F Carved Wood, Animated Bit Playback & Camera Presets)"]
    Export["GRBL .nc Export & G-Code Inspector"]
  end

  subgraph Worker["Web Worker (workers/cam.worker.ts)"]
    Importers["cam/importers/* (SVG, DXF, TTF/CXF, Bitmap, 16-Bit PNG/TIFF + inflate.ts)"]
    Engine["cam/engine.ts + templates.ts + cad.ts + tiling.ts"]
    Solvers["cam/solvers/* (V-Carve, Inlay, Pocket/Profile, Relief) + clearing.ts + optimize.ts"]
    Arcs["cam/arcs.ts (G2/G3 Arc Fitting & Tessellation)"]
    Sim["cam/simulation.ts (3D Carved Stock Heightfield)"]
    Post["cam/post/grbl.ts (GRBL 1.1+ Post-Processor)"]
  end

  App --> Store
  Store <--> Persist
  Panels --> Store
  Canvas2D --> Store
  App -- "WorkerRequest (Import / Trace / Decode / Font)" --> Importers
  Importers -- "Contour2D[] / HeightmapGrid" --> Store
  Store -- "WorkerRequest (compute: JobConfig)" --> Engine
  Engine --> Solvers
  Solvers --> Arcs
  Arcs --> Post
  Arcs --> Sim
  Engine -- "Transferable Float32Array + Uint8Array + toolIndexBuffer" --> Canvas2D
  Engine -- "Transferable Float32Array + Uint8Array + toolIndexBuffer" --> View3D
  Sim -- "Transferable simHeights + perToolSimHeights Float32Array" --> View3D
  Post -- "GRBL 1.1+ .nc String(s)" --> Export
```
