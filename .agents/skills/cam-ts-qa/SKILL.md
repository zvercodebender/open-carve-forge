---
name: cam-ts-qa
description: Verify TypeScript CAM geometry solvers, Web Worker buffer contracts, and GRBL G-code safety rules before completing tasks.
---

# CAM TypeScript & GRBL Safety QA Skill

Run this verification checklist whenever modifying files in `src/cam/` or `src/workers/`:

1. **Pure Node Compatibility Check:** Confirm `src/cam/` has zero browser/DOM imports by running `npm test` (Vitest executes in Node without jsdom).
2. **GRBL Dialect Hygiene:** Verify `emitGrblGcode()` output:
   - Starts with `G21` (mm), `G90` (absolute), `G17` (XY plane), and `M3 S<rpm>`.
   - Never moves laterally (`X` or `Y` change) at `G0` rapid speed while `Z < safeZ`.
   - Never plunges deeper than `-Math.abs(job.maxCutDepthMm) - 0.001`.
   - Ends with `G0 Z<safeZ>`, `M5`, and `M2`.
3. **Inlay Geometry Sanity:** For `inlay_male_plug` operations, verify contours are mirrored across the configured flip axis and offset outward by the prismatic allowance derived from `inlayDepthMm`, `glueGapMm`, and `topAirGapMm`.
4. **Build Gate:** Run `npm run typecheck && npm test && npm run build`.
