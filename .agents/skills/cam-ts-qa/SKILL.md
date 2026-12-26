---
name: cam-ts-qa
description: Verify TypeScript CAM geometry solvers, Web Worker buffer contracts, and GRBL G-code safety rules before completing tasks.
---

# CAM TypeScript & GRBL Safety QA Skill

Run this verification checklist whenever modifying files in `src/cam/` or `src/workers/`:

1. **Pure Node Compatibility Check:** Confirm `src/cam/` has zero browser/DOM imports (`react`, `three`, `window`, `document`) by running `npm test` (Vitest executes in Node without jsdom).
2. **Coordinate & Unit Discipline:** Verify all geometry, bit dimensions, depths, allowances, and feed rates inside `src/cam/` are IEEE-754 float64 `number` values in **millimeters (`mm`)** (or `deg` / `%` / `mm/min`) with `Z = 0.0` at top-of-stock.
3. **GRBL 1.1+ Dialect Hygiene:** Verify `emitGrblGcode()` output:
   - Starts with `G21` (mm), `G90` (absolute), `G17` (XY plane), and `M3 S<rpm>` (plus optional non-negative `G4 P<sec>` spindle dwell and custom preamble if configured).
   - Emits zero unsupported dialect commands (e.g., no `G64`).
   - Never moves laterally (`X` or `Y` change) at `G0` rapid speed while `Z < safeZ`.
   - Never plunges deeper than `-Math.abs(job.maxCutDepthMm) - 0.001`.
   - Emits `M9` before tool-change `M0` pauses (and restarts configured `M7`/`M8` coolant/vacuum after) when relay control is enabled.
   - Ends with `G0 Z<safeZ>`, `M5` (and `M9` if active), optional custom postamble, and `M2`.
4. **Arc & Helical Entry Safety (`G2`/`G3`):** Verify fitted circular arcs and helical ramp entries use incremental `I`/`J` center offsets whose start-to-center and end-to-center radii agree within GRBL Error-33 tolerance (`<= 0.002 mm`), with no degenerate zero-radius arcs.
5. **Inlay, Centerline & Invert Geometry Sanity:**
   - For `inlay_male_plug` operations, verify contours are mirrored across the configured flip axis and offset outward by the prismatic allowance derived from `inlayDepthMm`, `glueGapMm`, and `topAirGapMm`.
   - For open single-line stick-font paths (`closed: false`, e.g., `.cxf` / Hershey), verify direct centerline scoring without closing or inflating open strokes.
   - For Invert / Raised Text mode, verify surrounding frame generation preserves nested interior holes (e.g., `O`/`A`/`R`) via EvenOdd parity.
6. **Worker Typed-Array Buffer Contract:** Verify `src/workers/cam.worker.ts` transfers flat `Float32Array` segment vertex buffers and `Uint8Array` move-type flags (`0 = Rapid G0`, `1 = Feed G1`, `2 = Arc G2/G3`) cleanly without main-thread solver execution.
7. **Build Gate:** Run `npm run typecheck && npm test && npm run build`.
