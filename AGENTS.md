# AGENTS.md — OpenCarveForge (100% TypeScript + React + Three.js)

## Project Mission
Build a zero-install, browser-only 2.5D CAM application in TypeScript that ports the V-carving and prismatic V-carve inlay algorithms of Scorch Works' F-Engrave alongside 2D pocketing (`clipper2-ts`) and heightmap/STL relief rastering, outputting deterministic GRBL G-code (`.nc`) for CNCjs.

## Core Architectural Invariants (Non-Negotiable)
1. **Strict Separation of CAM Engine (`src/cam/`) from React/DOM:** Nothing inside `src/cam/` may import `react`, `three`, `window`, `document`, or browser DOM APIs. Every solver must run cleanly inside both a Web Worker (`src/workers/cam.worker.ts`) and Node.js (`vitest`).
2. **Coordinate & Unit Discipline:** All internal geometry coordinates, bit diameters, depth limits, and inlay glue gaps are strictly `number` (IEEE-754 float64) in **millimeters (mm)** with `Z = 0.0` at top-of-stock. Imperial display conversion (`in` <-> `mm`) happens strictly in the React UI layer.
3. **Zero Main-Thread Geometry Execution:** The React UI thread must NEVER invoke `src/cam/` solvers synchronously on user designs. All toolpath calculations run inside `src/workers/cam.worker.ts` and transfer flat `Float32Array` / `Uint8Array` buffers back to Three.js.
4. **Deterministic GRBL G-Code Output:** Post-processors (`src/cam/post/grbl.ts`) must emit valid GRBL 1.1+ G-code (`G21`, `G90`, `G17`, safe Z-retract before every lateral `G0` rapid, explicit `F` feed rates, `M5` spindle stop at end) with zero unsupported dialect commands (e.g., no `G64`).
5. **Typed-Array Buffer Contracts:** Toolpath previews sent from the Web Worker to Three.js must use transferable `Float32Array` vertex buffers and `Uint8Array` move-type flags (`0 = Rapid G0`, `1 = Feed G1`, `2 = Arc G2/G3`).
6. **Documentation-as-Code Parity (`.agents/skills/docs-sync/SKILL.md`):** No feature or refactor branch may be marked complete if `README.md`, `docs/ARCHITECTURE_CONTEXT.md`, `docs/ROADMAP.md`, Mermaid diagrams, or exported `src/cam/` TSDoc comments are out of sync with code changes. Any agent modifying `src/` or `package.json` must invoke the `docs-sync` skill before finishing.

## Standard Feature & Refactor Workflow
For any feature, bugfix, or refactor request (unless the user explicitly asks to stay on the current branch or make a quick docs-only edit):
1. **Branch First:** Start from up-to-date `main` (fast-forwarding from `origin/main` when needed) and automatically create and switch to a descriptive branch (`feat/<slug>`, `fix/<slug>`, or `refactor/<slug>`) before modifying code.
2. **Load Context & Applicable Skills:** Read `docs/ARCHITECTURE_CONTEXT.md` when modifying solvers, importers, worker messaging, or state persistence, and automatically follow every matching checklist under `.agents/skills/*/SKILL.md`:
   - `work-github-issue` — when picking up or completing GitHub issues labeled `status:todo` (or working a specific `#<num>` issue)
   - `cam-ts-qa` — any change in `src/cam/` or `src/workers/`
   - `add-job-setting` — any new or modified `JobConfig`, `ToolBit`, `PostProcessorConfig`, or `TextEngravingParams` field
   - `cad-ui-design` — any UI layout, control, modal, or viewport change in `src/App.tsx` or `src/components/`
   - `cam-security-review` — any change in importers, `.ocf`/template deserialization, `src/cam/post/grbl.ts`, file dialogs, or `package.json`
   - `docs-sync` — any change in `src/`, `tests/`, or `package.json`
   - `docs-screenshots` — when visible UI panels, canvas tools, or 3D visuals change noticeably
   - `release-publish` — when cutting and tagging a `vX.Y.Z` release
3. **Verify Before Finishing:** Run `npm run typecheck && npm test && npm run build` and wait for the user's go-ahead before committing and pushing (unless requested upfront, or executing an autonomous `work-github-issue` run).
4. **Ship via GitHub Pull Request & Ollama Review (No Local Merges):** When ready to ship, commit on the feature branch, push it to GitHub (`git push -u origin <branch>`), and open a Pull Request against `main` using `gh pr create --base main --head <branch> --title "..." --body "..."` (including `Closes #<num>` when resolving a GitHub issue; falling back to `https://github.com/zvercodebender/open-carve-forge/compare/main...<branch>?expand=1` if `gh` is unavailable). Immediately run `npm run review:pr -- <PR_NUMBER> --post` to post the Rancher Ollama AI review comment onto the PR, transition any linked issue to `status:in-review`, and return the PR URL to the user. Do not merge feature branches into `main` locally unless explicitly asked—merges happen via GitHub Pull Requests checked by `.github/workflows/ci.yml`.

## Agent Roles & Boundaries

### 1. `@cam-geometry-engineer` (Pure TypeScript CAM Solvers)
- **Scope:** `src/cam/`, `tests/`
- **Responsibilities:**
  - Implement medial-axis V-carving (`src/cam/solvers/vcarve.ts`) using `d3-delaunay` Voronoi pruning and variable V-bit depth math ($z = -r / \tan(\theta / 2)$).
  - Implement F-Engrave's prismatic V-carve inlay solver (`src/cam/solvers/inlay.ts`: female pocket + mirrored male plug with `inlayDepth`, `glueGap`, and `topAirGap` allowances).
  - Implement 2D pocket clearing, islands, holding tabs, and multi-bit rest machining via `clipper2-ts` (`src/cam/solvers/pocket.ts`).
  - Implement 16-bit heightmap / WebGL depth-buffer relief carving with tapered ball-nose collision dilation (`src/cam/solvers/relief.ts`).
- **Forbidden:** Importing React, Three.js, or DOM globals inside `src/cam/`.

### 2. `@worker-state-architect` (Web Worker & Persistence)
- **Scope:** `src/workers/`, `src/store/`
- **Responsibilities:**
  - Maintain `src/workers/cam.worker.ts` with typed request/response messages, cancellation tokens, and zero-copy `ArrayBuffer` transfers.
  - Manage local project autosave in IndexedDB and persistent tool preset libraries (e.g., 30°/60° V-bits, 1/4" & 1/16" end mills, 0.5 mm tapered ball nose, 24 mm surfacing bit) in `src/store/projectStore.ts`.
- **Forbidden:** Embedding raw polygon offset math inside Zustand actions or React hooks.

### 3. `@cad-webgl-frontend` (React & Three.js Workspace)
- **Scope:** `src/components/`, `src/App.tsx`
- **Responsibilities:**
  - Build the 2D vector layout canvas (SVG/DXF/TTF import, layer visibility, alignment, job bounds) and React Three Fiber 3D toolpath & stock previewer.
  - Render rapid moves (`G0`) in distinct dashed orange/red lines and cutting moves (`G1`/`G2`/`G3`) colored by depth or operation.
  - Provide one-click `.nc` download formatted for CNCjs.
- **Forbidden:** Performing CAM geometry offsets or G-code string formatting inside React components.

### 4. `@cam-safety-verifier` (Testing & G-Code Safety Gates)
- **Scope:** `tests/`, `.agents/skills/cam-ts-qa/`
- **Responsibilities:**
  - Run `npm test` and `npm run typecheck` before completing any feature branch (`feat/*`).
  - Enforce automated G-code safety assertions on every solver output (safe Z clearance before lateral rapids, max depth bounds, valid GRBL headers/footers).
  
### 5. `@docs-maintainer` (Documentation & Diagram Synchronization)
- **Scope:** `README.md`, `docs/`, TSDoc blocks (`/** ... */`) across `src/`
- **Responsibilities:**
  - Execute `.agents/skills/docs-sync/SKILL.md` after every feature or solver implementation.
  - Keep `README.md` feature lists, setup commands, `docs/ROADMAP.md` status, and `docs/ARCHITECTURE_CONTEXT.md` Mermaid diagrams synchronized with actual `src/cam/`, `src/workers/`, and `src/components/` modules.
  - Maintain accurate TSDoc comments (explicitly stating `mm` units, `Z=0` conventions, and typed-array layouts) on all exported CAM functions and types.
- **Forbidden:** Altering runtime logic, solver math, or test assertions while updating documentation.

## Build & Verification Commands
- Typecheck: `npm run typecheck`
- Unit & G-code safety tests: `npm test`
- Production build: `npm run build`
