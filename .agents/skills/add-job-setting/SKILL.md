---
name: add-job-setting
description: Safely add or modify a JobConfig, ToolBit, PostProcessorConfig, or TextEngravingParams setting across TypeScript types, Zustand store, IndexedDB autosave, .ocf serialization, mm/in UI conversion, tests, and docs.
---

# Add or Modify a Job / Tool Setting Skill

Run this checklist whenever adding, renaming, or changing the default/semantics of any persisted CAM parameter (`JobConfig`, `ToolBit`, `PostProcessorConfig`, `TextEngravingParams`, `InvertRaisedParams`, or operation-specific parameters):

## 1. Pure TypeScript Types & Millimeter Defaults (`src/cam/types.ts`)
- Add or update the field in `src/cam/types.ts` with a TSDoc comment explicitly stating units (`mm`, `deg`, `%`, `s`, `mm/min`, or `Z = 0.0` top-of-stock convention).
- All geometric dimensions must be `number` (IEEE-754 float64) in **millimeters (`mm`)** inside `src/cam/`. Never store inches in `src/cam/` or `ProjectSnapshot`.

## 2. Solver, Post-Processor & Worker Wiring (`src/cam/`, `src/workers/`)
- Consume the new setting in the relevant pure-TypeScript solver (`src/cam/solvers/*`), `src/cam/clearing.ts`, `src/cam/cad.ts`, `src/cam/engine.ts`, or `src/cam/post/grbl.ts`.
- Ensure safe clamping / fallback defaults if the field is `undefined` or out of range (e.g., non-negative margins, depth bounds within `maxCutDepthMm`).
- Confirm zero React, Three.js, or DOM imports exist anywhere in `src/cam/`.

## 3. Portable `.ocf` & IndexedDB Backwards Compatibility (`src/cam/project.ts`, `src/store/indexedDb.ts`)
- Update `ProjectSnapshot`, `SerializedProjectFile`, `serializeProjectToJson`, and `parseProjectFromObject` in `src/cam/project.ts`.
- **Critical:** In `parseProjectFromObject`, always provide a safe fallback default when loading older `.ocf` (or legacy `.ovc`) files that predate the new field—never throw or leave the field `undefined` if downstream code expects a value.
- `src/store/indexedDb.ts` hydrates autosaved sessions through `parseProjectFromObject`, so keeping `parseProjectFromObject` backwards-compatible protects both `.ocf` imports and browser reload recovery.

## 4. Zustand Store State & Actions (`src/store/projectStore.ts`)
- Add the default value to initial store state.
- Expose or reuse typed setters (`setJob`, tool updaters, or dedicated actions) without embedding raw polygon/offset math in Zustand actions.
- Verify `getProjectSnapshot()` exports the new field and `loadProjectSnapshot()` restores it cleanly.
- If the setting applies per operation in multi-op stacks, check `applyTemplate()` and operation item cloning as well.

## 5. Mode-Scoped UI & Imperial Conversion (`src/App.tsx`, `src/components/*`)
- Render the control **only** for the `OperationMode`(s) where it actually takes effect (do not clutter unrelated modes).
- Convert length and feed values between internal `mm` and display `in` strictly in the React UI layer whenever `displayUnit === 'in'`.
- Keep slider/input step sizes and precision ergonomic in both `mm` and `in`.

## 6. Automated Persistence & Safety Tests (`tests/`)
- Add round-trip coverage in `tests/project-persistence.test.ts` verifying:
  1. The new setting survives `serializeProjectToJson` → `deserializeProjectFromJson` identically.
  2. Loading an older `.ocf` JSON payload **without** the new field cleanly applies the expected default.
- Add unit + GRBL safety tests verifying the solver/post-processor honors the setting without violating safe-Z or max-depth invariants.

## 7. Documentation & Build Gate
- Follow `.agents/skills/docs-sync/SKILL.md` to update every affected parameter table in `docs/guides/*.md` (and `docs/ROADMAP.md` / `README.md` if user-facing).
- Run:
  ```bash
  npm run typecheck && npm test && npm run build
  ```
