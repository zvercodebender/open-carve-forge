# OpenCarveForge (100% TypeScript React + Three.js CAM)

Zero-install, client-side 2.5D CAD/CAM tool inspired by Vectric VCarve and Scorch Works' F-Engrave. Computes medial-axis V-carves, prismatic V-carve inlays (female pocket + mirrored male plug), 2D pockets/profiles, and 3D heightmap/STL relief toolpaths inside a Web Worker and exports deterministic GRBL G-code (`.nc`) ready for CNCjs.

## Quick Start (macOS / Linux)

```bash
unzip open-carve-forge.zip
cd open-carve-forge
npm install
npm run dev
```

## Working with Google Antigravity in VS Code

1. Open the `open-carve-forge` folder in VS Code.
2. Review `AGENTS.md` (multi-agent rules & invariants) and `docs/ARCHITECTURE_CONTEXT.md` (full design decisions & roadmap).
3. Launch Antigravity in VS Code and prompt your first agent task—for example:
   > "Read `AGENTS.md` and `docs/ARCHITECTURE_CONTEXT.md`. Implement the prismatic V-carve inlay offset math in `src/cam/solvers/inlay.ts` with Vitest unit tests."

## Project Structure

- `AGENTS.md` — Multi-agent roles, coordinate invariants, and build gates
- `.agents/skills/cam-ts-qa/SKILL.md` — Automated GRBL G-code safety & geometry verification skill
- `docs/ARCHITECTURE_CONTEXT.md` — Captured architectural decisions, F-Engrave parity goals, and phased milestones
- `src/cam/` — Pure TypeScript geometry & GRBL G-code engine (runs inside `cam.worker.ts`)
- `src/workers/cam.worker.ts` — Off-main-thread Web Worker bridge
- `src/components/` — React + Tailwind + React Three Fiber 2D/3D workspace
- `tests/` — Vitest unit & GRBL G-code safety test suite
