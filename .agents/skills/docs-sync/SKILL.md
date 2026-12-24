---
name: docs-sync
description: Automatically synchronize README.md, docs/ARCHITECTURE_CONTEXT.md, docs/ROADMAP.md, docs/guides/* operation how-to guides, Mermaid architecture diagrams, and TSDoc comments whenever code changes in src/ or package.json.
---

# Automated Documentation Synchronization Skill

Run this synchronization workflow before finishing any branch (`feat/*`, `fix/*`, `refactor/*`) that modifies files in `src/`, `package.json`, or `tests/`:

## 1. Inspect Changed Surface Area
Run `git diff --name-only main...HEAD` (or `git status --short`) to classify what changed:
- **Public CAM Types, Solvers & Helpers (`src/cam/types.ts`, `src/cam/solvers/*`, `src/cam/importers/*`, `src/cam/post/*`, `src/cam/arcs.ts`, `src/cam/cad.ts`, `src/cam/simulation.ts`, `src/cam/templates.ts`):** Triggers TSDoc audit, `README.md` feature/capability sync, `docs/ROADMAP.md` check-off, `docs/guides/*` parameter sync, and Mermaid data-flow check.
- **Operation Modes & Solver Parameters (`src/cam/types.ts`, `src/cam/solvers/*`, `src/App.tsx`, `src/components/LayersAndOperationsPanel.tsx`):** Triggers Operation Mode How-To Guide updates under `docs/guides/`.
- **Tool Presets (`src/cam/presets.ts`):** Triggers `docs/ARCHITECTURE_CONTEXT.md` default bit table and `docs/guides/*` recommended tool synchronization.
- **Worker & Buffer Contracts (`src/workers/cam.worker.ts`):** Triggers Mermaid architecture diagram update in `docs/ARCHITECTURE_CONTEXT.md` and `README.md`.
- **UI Workflows & Export Controls (`src/App.tsx`, `src/components/*`, `src/store/projectStore.ts`):** Triggers `README.md` Quick Start/usage updates and affected `docs/guides/*` step-by-step workflows.
- **Scripts & Dependencies (`package.json`):** Triggers `README.md` and `AGENTS.md` command reference verification.

## 2. Enforce TSDoc Standards on Exported Symbols
Every exported function, interface, type alias, and constant in `src/cam/` and `src/workers/` must include a concise `/** ... */` TSDoc block documenting:
- **Purpose:** One-sentence summary of what the solver, parser, or helper computes.
- **Units & Coordinate Frame:** Explicitly state millimeter (`mm`) units, degree (`deg`) angles, or `Z = 0.0` top-of-stock conventions on numeric parameters (`@param`).
- **Return Contract:** Describe output geometry, depth clamping behavior, or typed-array layout (`@returns`).

## 3. Maintain Operation Mode How-To & Parameter Guides (`docs/guides/`)
Every `OperationMode` defined in `src/cam/types.ts` must have a dedicated, up-to-date How-To & Parameter Reference guide under `docs/guides/` and be linked from `README.md`:
- `vcarve` → `docs/guides/vcarve.md`
- `inlay_female_pocket` → `docs/guides/inlay-female-pocket.md`
- `inlay_male_plug` → `docs/guides/inlay-male-plug.md`
- `pocket` → `docs/guides/pocket.md`
- `profile` → `docs/guides/profile.md`
- `relief` → `docs/guides/relief.md`

Additionally, keep the workflow guide `docs/guides/operations-and-contours.md` synchronized whenever `LayersPanel`, `OperationsStackPanel` (`src/components/LayersAndOperationsPanel.tsx`), `resolveOperationContours` (`src/cam/cad.ts`), or multi-tool export controls change.

Each guide must contain:
1. **Overview & Best Uses:** What the operation cuts, required input type (2D closed contours vs. 3D heightmap/STL), and recommended bit(s).
2. **Step-by-Step How-To:** Exact UI workflow from importing/laying out geometry through previewing and exporting GRBL `.nc` files for CNCjs.
3. **Complete Parameter Reference Table:** Every UI-exposed parameter visible for that mode (Stock & Machine, Tool Geometry & Feeds, and Mode-Specific parameters) with its UI label, internal field/unit (`mm`, `deg`, `%`), default value, and exact behavioral effect (including formulas or clamping rules where relevant).
4. **Hardwood / Shop Tips & Safety Checks:** Practical CNC setup advice (zeroing `Z = 0.0` at top of stock, safe Z, work origin, two-bit tool changes, clamping/tabs).

Whenever a new `OperationMode` is added, create its corresponding `docs/guides/<mode>.md` file and register it in this skill and `README.md`. Whenever a parameter is added, renamed, hidden for a mode, or has its default/math changed, update every affected guide in the same branch.

## 4. Synchronize Mermaid Architecture Diagrams
Verify that the Mermaid diagrams in `README.md` and `docs/ARCHITECTURE_CONTEXT.md` match the actual module graph in `src/`:
- Confirm every active importer (`svg.ts`, `dxf.ts`, `text.ts`, `bitmap.ts`, `heightmap.ts`), solver (`vcarve.ts`, `inlay.ts`, `pocket.ts`, `relief.ts`), geometry/arc/simulation module (`cad.ts`, `arcs.ts`, `simulation.ts`, `templates.ts`), post-processor (`grbl.ts`), UI component (`Canvas2D.tsx`, `Viewport3D.tsx`, `LayersAndOperationsPanel.tsx`), and worker message path (`WorkerRequest` / `WorkerResponse`) is accurately represented.
- Keep Mermaid syntax valid (`flowchart LR` or `sequenceDiagram`), with the language tag on the opening fence (```` ```mermaid ````), flush-left closing fence (```` ``` ````), and quoted node labels containing parentheses or special characters (`A["Label (Details)"]`).

## 5. Synchronize `README.md`, `docs/ARCHITECTURE_CONTEXT.md`, & `docs/ROADMAP.md`
- **Feature Status:** Move completed solvers, importers, or UI capabilities from remaining items to completed lists in `docs/ROADMAP.md`, `README.md`, and `docs/ARCHITECTURE_CONTEXT.md`.
- **CLI Commands:** Ensure every `npm run ...` command listed in Markdown exists verbatim in `package.json`.
- **No Drift Check:** Verify no stale placeholder names or outdated file paths remain in the docs.

## 6. Final Verification Gate
After updating documentation and TSDoc comments, run:

```bash
npm run typecheck && npm test && npm run build
```
