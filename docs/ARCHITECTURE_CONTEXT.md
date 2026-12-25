# Architecture Context & Design Decisions

This document captures the architectural decisions and roadmap established prior to initializing the repository so Antigravity agents have complete context.

## Core Decisions
1. **Deliverable Scope:** Strictly a CAM toolpath and GRBL G-code generator producing standalone `.nc` files for CNCjs (no live Web Serial machine streaming required).
2. **100% TypeScript + WASM Libraries (`clipper2-ts`):**
   - Chosen over a Python/Docker backend for zero-install browser distribution and single-language contributor ergonomics.
   - Heavy 2D polygon booleans, pocket clearing, and rest machining delegate to `clipper2-ts` (Clipper2 compiled to WASM).
   - Medial-axis V-carving uses `d3-delaunay` Voronoi diagrams pruned to interior medial skeletons.
   - 3D relief carving supports 16-bit grayscale heightmaps (`Float32Array`) directly in a Web Worker, plus STL meshes rasterized to an orthographic Z-depth buffer via Three.js `WebGLRenderTarget` before passing the `Float32Array` to the worker.
3. **Key Open-Source Gaps Targeted (vs. OpenCarve, Chipload, OpenPostPro):**
   - **Prismatic V-Carve Inlays:** Matching female pocket + mirrored male plug with explicit glue-gap and top air-gap allowances (matching F-Engrave's inlay math).
   - **Ramped / Helical Entries & `G2`/`G3` Arc Fitting:** Smooth cutting in hardwoods (Oak, Hard Maple, Cherry, Walnut) without vertical plunge chatter.
   - **Reusable Toolpath Templates:** Multi-bit operation stacks (e.g., 1/4" clearance end mill + 60° V-bit + cutout profile with tabs) applicable across batch parts.
   - **Two-Sided Job Flip & XY Tiling:** Alignment pin holes and indexed section splitting for oversized boards.

## Target Machine & Default Bit Presets
- **Reference Router:** FoxAlien Masuter 3S (NEMA 23 closed-loop, 400W spindle, GRBL controller via CNCjs).
- **Default Tool Library:**
  - `30° V-Bit` (0.1 mm tip, fine detail V-carve & inlays)
  - `60° V-Bit` (0.1 mm tip, standard V-carve & inlays)
  - `1/4" (6.35 mm) Upcut End Mill` (pocket clearing & cutout profiles)
  - `1/16" (1.5875 mm) Upcut End Mill` (rest machining & small pockets)
  - `0.5 mm Tapered Ball Nose` (3D heightmap/STL relief finishing)
  - `24 mm Surfacing Bit` (spoilboard & stock flattening)

## Phased Implementation Roadmap
- **Milestone 1 (`feat/vcarve-and-inlay` — Complete):** Ported F-Engrave's prismatic V-carve inlay solver (`src/cam/solvers/inlay.ts`) and medial-axis V-carve solver (`src/cam/solvers/vcarve.ts`) with Vitest golden tests.
- **Milestone 2 (`feat/pocketing-and-rest` — Complete):** Implemented `clipper2-ts` pocket clearing, islands, interactive holding tabs, helical ramp entries, `G2`/`G3` arc fitting (`src/cam/arcs.ts`), and multi-tool rest machining (`src/cam/solvers/pocket.ts`).
- **Milestone 3 (`feat/relief-carving` — Complete):** Implemented direct 16-bit PNG & 16/32-bit TIFF decoding (`src/cam/importers/heightmap.ts`), STL orthographic Z-buffer rasterization (`src/components/StlHeightmapLoader.tsx`), and relief roughing/tapered ball-nose finishing (`src/cam/solvers/relief.ts`).
- **Milestone 4 (`feat/cad-and-templates` — In Progress):** Implemented SVG/DXF/TTF/CXF/Bitmap importers, interactive 2D CAD layout canvas (`Canvas2D.tsx`), layer/operation contour assignment, reusable multi-bit templates (`src/cam/templates.ts`), IndexedDB project autosave (`src/store/indexedDb.ts`), portable `.ocf` JSON serialization (`src/cam/project.ts`) with native Save File dialog (`src/utils/fileDialog.ts`), and custom tool preset saving; remaining items (two-sided flip, XY job tiling, custom template UI editor) are tracked in `docs/ROADMAP.md`.

## System Architecture & Data Flow

```mermaid
flowchart LR
  subgraph UI["Main Thread (React + Zustand + Three.js)"]
    App["App.tsx / Mode-Aware Sidebar"]
    Store["store/projectStore.ts"]
    Persist["store/indexedDb.ts + cam/project.ts (.ocf)"]
    Panels["Layers, Bitmap Trace, 16-Bit & STL Panels"]
    Canvas2D["Canvas2D.tsx (2D CAD & Tabs)"]
    View3D["Viewport3D.tsx (R3F Carved Wood & Toolpath)"]
    Export["GRBL .nc Export & Preview"]
  end

  subgraph Worker["Web Worker (workers/cam.worker.ts)"]
    Importers["cam/importers/* (SVG, DXF, TTF/CXF Text, Bitmap, 16-Bit PNG/TIFF)"]
    Engine["cam/engine.ts + templates.ts + cad.ts"]
    Solvers["cam/solvers/* (V-Carve, Inlay, Pocket/Profile, Relief)"]
    Arcs["cam/arcs.ts (G2/G3 Arc Fitting & Tessellation)"]
    Sim["cam/simulation.ts (3D Carved Stock Heightfield)"]
    Post["cam/post/grbl.ts (GRBL 1.1+ Post-Processor)"]
  end

  App --> Store
  Store <--> Persist
  Panels --> Store
  Canvas2D --> Store
  App -- "WorkerRequest (Import / Trace / Decode)" --> Importers
  Importers -- "Contour2D[] / HeightmapGrid" --> Store
  Store -- "WorkerRequest (JobConfig)" --> Engine
  Engine --> Solvers
  Solvers --> Arcs
  Arcs --> Post
  Arcs --> Sim
  Engine -- "Transferable Float32Array + Uint8Array" --> Canvas2D
  Engine -- "Transferable Float32Array + Uint8Array" --> View3D
  Sim -- "Transferable simHeights Float32Array" --> View3D
  Post -- "GRBL 1.1+ .nc String(s)" --> Export
```
