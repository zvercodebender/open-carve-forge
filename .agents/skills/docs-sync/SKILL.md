---
name: docs-sync
description: Automatically synchronize README.md, docs/ARCHITECTURE_CONTEXT.md, docs/ROADMAP.md, Mermaid architecture diagrams, and TSDoc comments whenever code changes in src/ or package.json.
---

# Automated Documentation Synchronization Skill

Run this synchronization workflow before finishing any branch (`feat/*`, `fix/*`, `refactor/*`) that modifies files in `src/`, `package.json`, or `tests/`:

## 1. Inspect Changed Surface Area
Run `git diff --name-only main...HEAD` (or `git status --short`) to classify what changed:
- **Public CAM Types, Solvers & Helpers (`src/cam/types.ts`, `src/cam/solvers/*`, `src/cam/importers/*`, `src/cam/post/*`, `src/cam/arcs.ts`, `src/cam/cad.ts`, `src/cam/simulation.ts`, `src/cam/templates.ts`):** Triggers TSDoc audit, `README.md` feature/capability sync, `docs/ROADMAP.md` check-off, and Mermaid data-flow check.
- **Tool Presets (`src/cam/presets.ts`):** Triggers `docs/ARCHITECTURE_CONTEXT.md` default bit table synchronization.
- **Worker & Buffer Contracts (`src/workers/cam.worker.ts`):** Triggers Mermaid architecture diagram update in `docs/ARCHITECTURE_CONTEXT.md` and `README.md`.
- **UI Workflows & Export Controls (`src/App.tsx`, `src/components/*`, `src/store/projectStore.ts`):** Triggers `README.md` Quick Start and usage section updates.
- **Scripts & Dependencies (`package.json`):** Triggers `README.md` and `AGENTS.md` command reference verification.

## 2. Enforce TSDoc Standards on Exported Symbols
Every exported function, interface, type alias, and constant in `src/cam/` and `src/workers/` must include a concise `/** ... */` TSDoc block documenting:
- **Purpose:** One-sentence summary of what the solver, parser, or helper computes.
- **Units & Coordinate Frame:** Explicitly state millimeter (`mm`) units, degree (`deg`) angles, or `Z = 0.0` top-of-stock conventions on numeric parameters (`@param`).
- **Return Contract:** Describe output geometry, depth clamping behavior, or typed-array layout (`@returns`).

## 3. Synchronize Mermaid Architecture Diagrams
Verify that the Mermaid diagrams in `README.md` and `docs/ARCHITECTURE_CONTEXT.md` match the actual module graph in `src/`:
- Confirm every active importer (`svg.ts`, `dxf.ts`, `text.ts`, `bitmap.ts`, `heightmap.ts`), solver (`vcarve.ts`, `inlay.ts`, `pocket.ts`, `relief.ts`), geometry/arc/simulation module (`cad.ts`, `arcs.ts`, `simulation.ts`, `templates.ts`), post-processor (`grbl.ts`), UI component (`Canvas2D.tsx`, `Viewport3D.tsx`, `LayersAndOperationsPanel.tsx`), and worker message path (`WorkerRequest` / `WorkerResponse`) is accurately represented.
- Keep Mermaid syntax valid (`flowchart LR` or `sequenceDiagram`), with the language tag on the opening fence (```` ```mermaid ````), flush-left closing fence (```` ``` ````), and quoted node labels containing parentheses or special characters (`A["Label (Details)"]`).

## 4. Synchronize `README.md`, `docs/ARCHITECTURE_CONTEXT.md`, & `docs/ROADMAP.md`
- **Feature Status:** Move completed solvers, importers, or UI capabilities from remaining items to completed lists in `docs/ROADMAP.md`, `README.md`, and `docs/ARCHITECTURE_CONTEXT.md`.
- **CLI Commands:** Ensure every `npm run ...` command listed in Markdown exists verbatim in `package.json`.
- **No Drift Check:** Verify no stale placeholder names or outdated file paths remain in the docs.

## 5. Final Verification Gate
After updating documentation and TSDoc comments, run:

```bash
npm run typecheck && npm test && npm run build
```
