---
name: cad-ui-design
description: Maintain OpenCarveForge's dark-workshop CAD/CAM UI design system, mode-scoped progressive disclosure, mm/in input ergonomics, 2D/3D viewport affordances, and responsive 1440x900 split-pane layout.
---

# OpenCarveForge CAD/CAM UI Design System Skill

Follow these conventions whenever adding or modifying controls, panels, modals, or viewport overlays in `src/App.tsx` or `src/components/*`:

## 1. Mode-Scoped Progressive Disclosure
- **Show only what applies:** Only render parameter groups and controls relevant to the active `OperationMode` (`vcarve`, `inlay_female_pocket`, `inlay_male_plug`, `pocket`, `profile`, `relief`). Do not bloat the sidebar with inert fields.
- **Logical Sidebar Hierarchy:** Keep controls grouped into scannable collapsible sections (Input/Source → Stock & Origin → Tool Geometry & Feeds → Operation Parameters → Operations & Layers → Post-Processor → Export & G-Code Inspector).
- **Advanced / Rarely Touched Settings:** Tuck power-user options (e.g., custom preamble/postamble, solver tolerances) into collapsible sub-sections or modals so the default workflow stays uncluttered.

## 2. Dark-Workshop Visual Tokens (Tailwind + `lucide-react`)
Match the existing dark engineering palette for high readability under shop lighting:
- **Surfaces:** `bg-slate-950` (root shell & 2D/3D viewport background), `bg-slate-900` (sidebar & panel chrome), `bg-slate-800` (cards, inputs, secondary buttons), `bg-slate-700` (hover/active surfaces).
- **Borders:** `border-slate-800` (structural dividers) and `border-slate-700` (inputs, cards, badges).
- **Typography:** `text-slate-100` (primary headings & numeric readouts), `text-slate-200` / `text-slate-300` (field labels), `text-slate-400` / `text-slate-500` (units, helper text, secondary metadata). Use `tabular-nums` / monospace for coordinates, depths, dimensions, and G-code previews.
- **Semantic Accents:**
  - `sky-400` / `sky-600` — Primary actions, active mode/tab highlights, selected contours.
  - `amber` / `orange` — Warnings (depth clamping, stock overrun, thin wall alerts) and dashed `G0` rapid toolpath moves.
  - `emerald` — Successful compute/save indicators and primary `.nc` export actions.
  - `rose` / `red` — Destructive actions (delete custom tool/operation/layer) and blocking validation errors.
- **Icons:** Use `lucide-react` icons consistently sized (`w-3.5 h-3.5` or `w-4 h-4` in dense controls); pair icon-only buttons with clear `title` and `aria-label` attributes.

## 3. Numeric Inputs, Units (`mm` ↔ `in`), & Safety Callouts
- **Strict UI-Layer Unit Conversion:** Internal store values are always `mm`. Display and accept `in` strictly in the React UI layer when `displayUnit === 'in'`, showing the active unit suffix (`mm` or `in`, `mm/min` or `in/min`, `deg`, `%`, `s`) on every numeric field.
- **Ergonomic Precision & Steps:** Choose sensible input steps (`0.1`–`1` in `mm`, `0.005`–`0.05` in `in`), avoid jumping cursors while typing decimals, and clamp invalid inputs gracefully on commit/blur.
- **Explicit Shop-Floor Warnings:** Surface clear, high-contrast warnings whenever a setting clamps cut depth, exceeds stock thickness, generates multi-bit tool changes, or disables holding tabs on a through-profile cut.

## 4. Non-Blocking Interaction & 2D/3D Workspace Ergonomics
- **Zero Main-Thread Blocking:** Never run `src/cam/` solvers synchronously inside React handlers or `useMemo` hooks; dispatch to `src/workers/cam.worker.ts` and show a subtle non-jarring computing indicator while preserving the previous viewport render.
- **1440×900 Full-Viewport Stability:** `html, body, #root` use `height: 100%; overflow: hidden;`. Keep the sidebar independently scrollable, keep the 2D/3D split viewport resizable/balanced without horizontal page scrollbars, and avoid clipping toolbars or modals at `1440×900` (and smaller laptop widths down to `1280×800`).
- **Canvas & Viewport Clarity:** Maintain consistent visual encoding between `Canvas2D.tsx` and `Viewport3D.tsx` (work origin gizmo, stock bounds, selected vs. unassigned contours, dashed orange `G0` rapids vs. depth/operation-colored cuts).

## 5. Verification Before Finishing UI Changes
- Confirm keyboard focus, modal Escape dismissal, and no console warnings in browser preview.
- If UI panels, canvas tools, or 3D viewport visuals changed noticeably, run `.agents/skills/docs-screenshots/SKILL.md` to refresh `docs/screenshots/` and `public/og-preview.png`.
- Run `npm run typecheck && npm test && npm run build`.
