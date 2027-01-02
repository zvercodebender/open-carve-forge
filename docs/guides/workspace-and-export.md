# Guide: Workspace, 3D Playback, G-Code Inspector & GRBL Export

**UI Modules:** `Canvas2D.tsx`, `Viewport3D.tsx`, `GCodeInspectorPanel.tsx`, `PreFlightSummaryCard.tsx`, `ExampleProjectsModal.tsx`, `ToastContainer.tsx`, `src/App.tsx`  
**Core Utilities:** `src/utils/{canvasGuides,toolpathPlayback,gcodeInspector,workspaceLayout,theme,fileDialog}.ts`, `src/cam/{preflight,post/grbl}.ts`

![OpenCarveForge Split 2D/3D Workspace](../screenshots/workspace-split-inlay.png)

---

## Overview

OpenCarveForge pairs a precision **2D CAD vector layout canvas** with a real-time **3D carved wood & toolpath viewport**, a **full-file virtualized GRBL G-Code Inspector**, and a **Pre-Flight Safety Checklist** so you can verify geometry, bit handoffs, clearances, and emitted `.nc` code before turning on your spindle.

---

## 1. 2D CAD Layout Canvas, Rulers, Snap & Smart Guides

The 2D viewport lets you arrange SVG, DXF, traced bitmap, and text contours directly on your stock board with CNC-grade precision:

- **Graduated Work-Origin Rulers (`mm` / `in`):** Top (`X`) and left (`Y`) rulers automatically zero at your active **Work Origin** (`Center` by default, or any stock corner) and rescale cleanly from sub-millimeter zoom to full-sheet views, with live sliding cursor hairlines tracking your pointer.
- **Configurable Grid Snap:** Toggle **Snap** in the 2D canvas toolbar and pick a snap pitch matching your active unit system:
  - **Metric (`mm`):** `0.5 mm`, `1 mm`, `5 mm`, `10 mm`
  - **Imperial (`in`):** `1/16"`, `1/8"`, `1/4"`, `1/2"`
- **Visual Smart Alignment Guides:** While dragging contours, dashed alignment guides automatically snap and highlight alignment against stock edges, stock centerlines, the active Work Origin, and sibling contours' edges/centers. Hold **`Alt`** while dragging to bypass grid and smart-guide snapping smoothly.
- **Work-Origin-Relative Numeric Transform Bar:** Select one or more contours to view and edit exact **`X`**, **`Y`**, **`W`**, **`H`**, and **`Rot°`** values relative to your active Work Origin (switching `mm`/`in` converts display values automatically without rounding drift in internal float64 `mm`).
- **Resizable Split Pane & Full-Screen Workspace:** Drag the vertical divider between the 2D and 3D panes (`20%`–`80%`), use keyboard arrows while focused on the divider, or **double-click** (or press `Enter`) to reset to `50/50`. Click the sidebar collapse toggle in the top bar for a full-screen 2D/3D canvas (layout preferences persist in `localStorage`).

---

## 2. Quick-Start Example Projects (`Examples`)

Click **`Examples`** in the top workspace bar (or inside the sidebar project header) to open the **Quick-Start Example Projects** picker:

- **Zero Startup Overhead:** All 5 starter `.ocf` files live in [`examples/`](https://github.com/zvercodebender/open-carve-forge/tree/main/examples) and are lazy-loaded only when you click **`Load Demo`** or **`Download .ocf`**.
- **Built-In Starter Projects:**
  1. **Walnut Crest Prismatic Inlay** (`prismatic-inlay.ocf`) — Two-bit female pocket & mirrored male plug with live mating cross-section diagram.
  2. **Raised-Text Workshop Plaque** (`raised-text-plaque.ocf`) — One-click Invert / Raised Text (`"FORGE"`) with Linear X flat clearing.
  3. **Rounded Coaster with Holding Tabs** (`profile-with-tabs.ocf`) — Inner-before-outer profile cutout with 4 pre-placed draggable holding tabs.
  4. **Single-Line Hershey Stick Nameplate** (`cxf-stick-engraving.ocf`) — Fast single-stroke centerline scoring with chamfered box border.
  5. **Sculpted 3D Relief Medallion** (`relief-medallion.ocf`) — Lossless Base64 `Float32Array` heightmap with Z-level roughing + `Raster X` finishing.
- **Safe Replacement Prompt:** If your current workspace has unsaved edits, OpenCarveForge asks for confirmation before replacing the active project so you never lose work accidentally.

---

## 3. 3D Preview, Multi-Bit Tool Simulation & Animated Bit Playback

The 3D viewport renders your stock board, carved wood heightfield (`simulation.ts`), cutting moves (`G1`/`G2`/`G3`), dashed orange rapid moves (`G0`), and 2D source contours directly from zero-copy Web Worker buffers:

### Camera Presets & Display Layers
- **Camera Presets:** Click **`Top`**, **`Front`**, **`Side`**, **`Iso`**, or **`Fit Stock`** in the 3D toolbar to snap the orbit camera immediately to standard shop inspection views.
- **Visibility Toggles:** Toggle **`Carved Wood`**, **`Cuts (G1–G3)`**, **`Rapids (G0)`**, and **`2D Overlay`** independently.

### Multi-Bit Tool Coloring & Per-Tool Carved Wood Isolation
Whenever a job uses two or more bits (two-bit V-Carve, two-bit Prismatic Inlay, Pocket Rest Machining, or a multi-tool Operation Stack):
- **Color Mode (`Color: Tool` / `Color: Depth`):** Multi-bit 3D toolpaths default to **`Color: Tool`** so every unique bit receives a distinct high-contrast accent color across both 2D and 3D viewports. Click the toggle pill to switch to **`Color: Depth`** at any time to inspect Z stepdown layers and deepest plunges.
- **Synchronized 2D & 3D Tool Filter Legends:** Click any tool pill in either the bottom-left **2D legend** or bottom-right **3D legend** to toggle that bit's visibility. Hiding a bit removes both its cutting/rapid paths **and** instantaneously recomposites the **3D Carved Wood** stock preview without that bit's material removal — with zero worker recompute delay. Click **`All`** to restore every bit.
- See [Inspecting Multi-Bit Jobs by Tool (Walkthrough)](./operations-and-contours.md#inspecting-multi-bit-jobs-by-tool-2d-3d-carved-stock-simulation) for a step-by-step two-bit inlay example.

### Animated Spinning-Bit Playback
Use the playback bar along the bottom of the 3D viewport to watch the cut unfold before exporting:
- **Transport & Speed:** Play/Pause, drag the timeline scrubber, or step playback speed across **`0.5×`**, **`1×`**, **`2×`**, **`5×`**, and **`10×`**.
- **Live Telemetry HUD:** Displays the current move type (`G0 Rapid`, `G1 Feed`, `G2/G3 Arc`), exact live `Z` elevation (`mm` or `in`), and — on multi-bit jobs — the active tool badge.
- **Dynamic Cutter Swapping & Tool-Change Markers:** As playback crosses a tool change, the spinning 3D cutter mesh automatically switches geometry (**V-Bit**, **End Mill**, or **Tapered Ball Nose**) and accent color to match the active bit. Click any colored **tool-change tick marker** on the scrubber to jump directly to that bit's start.

---

## 4. Full-File Virtualized G-Code Inspector

Click **`Inspect G-Code`** in the **Export** section (or from a toast notification) to open the full-file virtualized GRBL 1.1+ G-Code Inspector:

- **Smooth 60 fps Scrolling on Massive Files:** Uses windowed virtualization so even 50,000+ line 3D relief `.nc` files scroll smoothly with zero browser lag.
- **Per-Tool & Per-Tile Tabs:** On multi-bit or XY-tiled jobs, switch cleanly between the combined file and each individual numbered `.nc` step or tile (`01-…`, `02-…`, `R1C1`, `R1C2`).
- **Quick-Jump Filters & Line Jump:** Filter or jump straight to **`M0`** tool-change pauses, **`M3`** spindle starts, or **`G0`** rapid moves, jump to any exact line number, expand the inspector pane, or click **Copy** to place the full `.nc` program on your clipboard.
- **Live 3D Move Highlighting:** Click any motion line (`G0`, `G1`, `G2`, `G3`) in the inspector to highlight that exact 3D move (including curved `G2`/`G3` arcs and per-tile coordinate offsets) right on the 3D toolpath viewport.

---

## 5. Shop-Floor Ergonomics, Theme, Pre-Flight Safety & Toasts

- **High-Contrast / Bright-Workshop Theme (`Dark` / `Bright`):** Click the top-bar theme toggle to switch between **Dark** (low-glare studio) and **Bright** (high-contrast daylight palette tuned for sunlit garages and CNC shop monitors, including light-studio 2D and 3D viewport palettes). Persists in `localStorage`.
- **Workflow Tabs & Collapsible Sections:** Filter the sidebar via **`All`**, **`Design`**, **`Toolpath`**, and **`Export`** workflow tabs, collapse/expand individual accordion cards, or use the collapse-all/expand-all control.
- **Pre-Flight Safety Checklist (`PreFlightSummaryCard`):** Computed off the main thread on every job update and displayed above **Export GRBL (.nc)**:
  - **Metrics:** Deepest `Z` vs. stock thickness, X/Y cut envelope vs. stock bounds, lateral `G0` air-travel distance, and per-tool runtime & depth breakdown (in `mm` or `in`).
  - **Clickable Warning Badges:** Surfaces hazards and warnings (`exceeds_stock_thickness`, `through_cut_no_tabs`, `out_of_stock_bounds`, `bit_clamped_depth`, `multi_bit_tool_change`, `low_safe_z`, `custom_gcode_blocks`, `empty_toolpath`) — clicking any badge jumps directly to the matching sidebar tab and section.
- **Toast Notifications:** Non-blocking stacked bottom-right notifications report import results, saves, exports, and validation errors with pause-on-hover/focus and one-click follow-up actions (**`Inspect G-Code`**, **`Toolpath Settings`**, **`View 2D`** / **`3D Preview`**, **`Open Docs`**, **`Save .ocf`**).

---

## 6. GRBL Post-Processor Customization & File Export

Expand **GRBL Post-Processor** under **Export** to tailor emitted GRBL 1.1+ `.nc` output to your CNC controller and dust/coolant setup (persisted in IndexedDB autosave and `.ocf` projects):

| Setting | Internal Field | Default | What It Controls |
| --- | --- | --- | --- |
| **Header Preamble** | `postProcessor.preamble` | `""` | Custom GRBL lines inserted after `G21`/`G90`/`G17` and initial `G0 Z<safeZ>`, before `M3 S<rpm>`. |
| **Footer Postamble** | `postProcessor.postamble` | `""` | Custom GRBL lines inserted after final safe-Z retract, `M5`, `M9`, and `G0 X0 Y0`, immediately before `M2`. |
| **Spindle Dwell (s)** | `postProcessor.spindleDwellSec` | `0` s | Emits `G4 P<sec>` after every `M3 S<rpm>` so VFD/router spindles reach full speed before plunging. |
| **Coolant / Vacuum Relay** | `postProcessor.coolantMode` | `'none'` | Emits `M7` (mist), `M8` (flood/vacuum), or both after spindle start — automatically shutting off (`M9`) before every `M0` tool-change pause and at job end. |
| **Rapid X / Y / Z Speeds** | `rapidRateXMmMin`, `rapidRateYMmMin`, `rapidRateZMmMin` | `3000 / 3000 / 1000` mm/min | Used for GRBL axis-synchronized runtime estimation (`max(|dx|/Vx, |dy|/Vy, |dz|/Vz)`). |

> **Browser Save Dialogs:** For Chromium native Save File / Folder Pickers (`showSaveFilePicker` / `showDirectoryPicker`) vs. Firefox & Safari download prompt settings, see [Exporting `.nc`, `.ocf` & Template Files (Browser Save Dialogs)](/#exporting-nc-ocf-template-files-browser-save-dialogs).

> **Persistent Tool Defaults:** Edits inside **Tool Geometry & Feeds** stay active per project as you switch bits; click **Save Default** or **Save As New** to persist your preferred defaults in `localStorage`, or use **Export / Import Tool Library `.json`** to back up your bit presets across browsers.
