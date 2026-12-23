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
- **Milestone 1 (`feat/vcarve-and-inlay`):** Port F-Engrave's prismatic V-carve inlay solver (`src/cam/solvers/inlay.ts`) and medial-axis V-carve solver (`src/cam/solvers/vcarve.ts`) with Vitest golden tests.
- **Milestone 2 (`feat/pocketing-and-rest`):** Implement `clipper2-ts` pocket clearing, islands, holding tabs, and multi-tool rest machining (`src/cam/solvers/pocket.ts`).
- **Milestone 3 (`feat/relief-carving`):** Implement 16-bit heightmap / STL orthographic Z-buffer relief roughing & tapered ball-nose finishing (`src/cam/solvers/relief.ts`).
- **Milestone 4 (`feat/cad-and-templates`):** Add SVG/DXF/TTF font import (`opentype.js`), interactive 2D layout canvas, reusable multi-bit templates, and XY job tiling.
