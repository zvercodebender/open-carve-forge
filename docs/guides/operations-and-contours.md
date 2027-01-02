# Guide: Operations & Contour Assignments

**UI Panels:** `Layers` and `Operations & Contour Assignment` (`src/components/LayersAndOperationsPanel.tsx`)  
**Core Logic:** `src/cam/cad.ts` (`resolveOperationContours`, `syncLayersWithContours`, `getVisibleContours`) & `src/cam/engine.ts` (`computeJob`)

![Multi-Operation Stack with Per-Operation Contour and Layer Assignment](../screenshots/operations-multi-op-stack.png)

---

## Overview

Real CNC woodworking projects rarely cut every vector on a board with the same bit or operation. A typical plaque, sign, or inlay board combines **multiple distinct contours** — for example, V-carved artwork in the center, a recessed pocket around text, and an outer profile cutout with holding tabs around the perimeter.

OpenCarveForge separates **geometry organization** (**Layers**) from **machining assignments** (**Operations & Contour Assignment**) so you can:

- Group imported SVG, DXF, traced bitmap, and TTF text contours into color-coded layers.
- Toggle layer visibility to include/exclude geometry from preview and G-code, or lock layers to prevent accidental dragging.
- Target a **selected subset of contours** in Single Operation Mode without deleting unrelated geometry.
- Build **multi-operation, multi-tool stacks** where each operation targets either specific contours (`Assign Sel`) or an entire layer (`Assign Layer`), then export either a combined GRBL file with `M0` tool-change pauses or numbered per-tool `.nc` files for CNCjs.

---

## How Contour Resolution Works

Before any 2D/2.5D solver runs (`vcarve`, `inlay_female_pocket`, `inlay_male_plug`, `pocket`, or `profile`), `resolveOperationContours()` filters `job.contours` through a deterministic three-stage pipeline:

```mermaid
flowchart LR
  All["All Job Contours (job.contours)"] --> Vis["1. Layer Visibility Filter (layer.visible !== false)"]
  Vis --> LayerFilter["2. Optional Layer Filter (op.layerIds)"]
  LayerFilter --> ContourFilter["3. Optional Contour Subset Filter (op.contourIds or job.targetContourIds)"]
  ContourFilter --> Solver["Active Contours Passed to CAM Solver"]
```

Key rules to keep in mind:
- **Hidden layers are always excluded:** Setting a layer invisible (eye icon off) removes its contours from the 2D canvas, 3D preview, and *every* operation — even if those contour IDs are listed in `contourIds` or `layerIds`.
- **Locked layers still machine:** Locking a layer (padlock icon on) protects its contours from accidental selection or dragging on the 2D canvas, while still allowing assigned operations to cut them normally.
- **3D Relief steps bypass 2D contours:** Any operation with `mode: 'relief'` machines the loaded 16-bit PNG/TIFF or STL heightmap (`job.heightmap`) and hides 2D contour assignment controls automatically.

---

## 1. Organizing Geometry in the `Layers` Panel

The **Layers** header displays `Layers (visible/total) · contourCount` and provides quick creation and organization controls:

| Control | What It Does |
| --- | --- |
| **`+ Frame`** | Creates an outer rectangular cutout contour inset `8 mm` from the stock edges on a dedicated **`Cutout`** layer (`layer-cutout`). Ideal for adding a quick profile cutout boundary around imported art or text. |
| **`+ Layer`** | Creates a new color-coded vector layer (`Layer N`) ready to organize contours. |
| **Chevron (`>` / `v`)** | Expands a layer to list its individual contours (with vertex counts and `open` indicator). Click a contour to select it, or **Shift+Click** to multi-select across layers. |
| **Layer Name (`Default (1)`)** | Click to select all unlocked, visible contours on that layer at once. |
| **`Move Sel`** | Appears whenever one or more contours are selected; reassigns all currently selected contours to that layer. |
| **Visibility (`Eye` / `EyeOff`)** | Shows or hides the layer across the 2D canvas, 3D viewport, and CAM toolpaths. |
| **Lock (`Unlock` / `Lock`)** | Locks the layer against canvas selection/dragging without excluding it from machining. |
| **Delete (`Trash`)** | Deletes the layer (when at least 2 layers exist) and safely migrates its contours to the first remaining layer. |

> **Tip — Combining Multiple Files on One Stock:** Check **`Append to stock`** in the **2D Vectors** section before importing a second SVG, DXF, traced image, or text block. DXF layer names and SVG `<g>` group labels are preserved automatically as separate layers!

---

## 2. Single-Operation Contour Subset Assignment

When **Operations & Contour Assignment** is set to **`Single Operation Mode`**, all visible contours are machined by default (`Target Contours: All Visible`). To restrict the single operation to only part of your design:

![Single-Operation Contour Subset Assignment](../screenshots/operations-single-contour-subset.png)

1. Select one or more contours on the **2D Layout** canvas (click, Shift+click, drag-marquee, or click a layer/contour in the **Layers** panel).
2. In **Operations & Contour Assignment**, click **`Assign Selected (N)`**.
   - The badge updates to **`Target Contours: N assigned`** (`job.targetContourIds`).
   - Both the 2D toolpath overlay and the 3D carved wood preview immediately update to cut **only** the assigned contours while leaving unassigned contours visible and uncut.
3. Click **`All`** at any time to clear the filter and return to machining all visible contours.

**When to use this:** Quick single-bit test cuts, isolating an inner inlay motif while keeping an outer cutout frame on the stock for alignment, or carving one text block at a time.

---

## 3. Multi-Operation Stacks & Per-Operation Assignments

To machine different parts of a single board with different operations, depths, or bits, build a **Custom Operation Stack** or load a reusable **Template**:

### Starting a Multi-Operation Stack
- **Build from scratch (`+ Add Op`):** Select the contours you want for your first operation and click **`+ Add Op`**. OpenCarveForge creates a new operation step and **automatically assigns your current canvas selection** to it. Repeat for each additional operation (for example, Op 1 = V-Carve inner artwork, Op 2 = Profile Cutout outer frame).
- **Start from a Template:** Choose a preset from the dropdown in **Operations & Contour Assignment**:
  - **`Template: Pocket + V-Carve + Cutout with Tabs`** — `1/4"` pocket clearing (`3.0 mm`), `60° V-Bit` detail (`4.5 mm`), and `1/4"` profile cutout with 4 holding tabs (`6.0 mm`).
  - **`Template: Rough + Rest Pocket + Cutout`** — `1/4"` roughing pocket, `1/16"` corner rest-machining pass, and `1/4"` profile cutout with tabs.
  - **`Template: 3D Relief (1/4" Rough + 0.5mm TBN Finish)`** — Z-level roughing + `0.5 mm` tapered ball-nose finishing pass.
  - Selecting **`Single Operation Mode`** clears the multi-op stack and returns to single-operation controls.
- **Create, Edit, Import & Export Custom Templates (`Library` / `Save`):**
  - Click **`Library`** in the **Operations & Contour Assignment** header (or **`Save`** next to the template dropdown when a stack is active) to open the **Multi-Op Template Library Editor** (`src/components/TemplateLibraryModal.tsx`).
  - **Create / Capture:** Start from scratch (**`New`**), capture your current multi-op stack (**`From Stack`** — automatically strips project-specific contour/tab IDs so the template reuses cleanly on future boards), or click **`Duplicate`** on any built-in preset to customize it without overwriting defaults.
  - **Visual Step Editor:** Add, duplicate, reorder (`Up`/`Down`), enable/disable, or delete steps; pick **Operation Mode**, **Tool**, and **Max Depth** (in `mm` or `in`); and configure mode-specific options (**Flat/Rest Clearance Bit** & **Cleanup Direction** for V-carve/Inlay/Pocket, **Holding Tabs** for Profile, and **Raster Strategy / Roughing** for 3D Relief).
  - **Share & Backup (`.ocf-template.json`):** Click **Export** to save any template with the native OS Save File dialog, or **Import** to load a shared template JSON (strictly validated for allowed operation modes and finite CNC bounds). Custom templates persist automatically across reloads via `localStorage` and `.ocf` project files.

### Assigning Contours vs. Assigning Layers per Operation

Each non-relief operation card supports two complementary assignment modes (choosing one automatically clears the other so targets stay unambiguous):

| Assignment Mode | How to Set It | Internal Field | Best For |
| --- | --- | --- | --- |
| **Contour Subset (`N contour(s)`)** | Select contour(s) on canvas or in **Layers**, then click **`Assign Sel (N)`** on the operation card. | `op.contourIds` | Pinning specific individual shapes (e.g., two mounting holes or one logo crest) regardless of which layer they sit on. |
| **Layer Binding (`Layer: <Name>`)** | Click the operation card to expand its editor, then pick a layer in **`Assign Layer`**. | `op.layerIds` | Dynamic workflows where moving contours into a layer (e.g., `Cutout` or `Engrave`) automatically updates which operation cuts them. |
| **All Visible (`All Visible (N)`)** | Click **`All`** on the operation card (or select `All / Custom Contours` in **`Assign Layer`**). | `undefined` | Operations intended to process every visible contour on the board. |

Every assigned operation card also includes a **`Select`** button that highlights its resolved contours on the 2D canvas so you can visually verify what each step will cut before exporting G-code.

### Editing, Reordering & Toggling Operation Steps

Click an operation's title row to expand its inline editor:

| Control | Internal Field | What It Does |
| --- | --- | --- |
| **Enable Checkbox** | `op.enabled` | Temporarily suppresses a step from toolpath generation, 3D wood simulation, and G-code export without deleting its settings or contour assignment. |
| **Up / Down Arrows** | `job.operations` order | Reorders execution sequence. **Always place interior carving/pocketing steps before the final outer profile cutout** so the part stays rigidly held while carving details! |
| **Delete (`Trash`)** | Removes step | Deletes the operation step (removing the last step automatically exits back to Single Operation Mode). |
| **Mode** | `op.mode` | Switches the step between `V-Carve`, `Inlay Female`, `Inlay Male`, `2D Pocket`, `Profile Cutout`, and `3D Relief`. |
| **Max Depth** | `op.maxCutDepthMm` | Per-step depth limit (`Z = -Max Depth`), overriding the stock-level `maxCutDepthMm`. |
| **Tool** | `op.tool` | Assigns any built-in or saved custom tool preset to this step. |
| **Assign Layer** | `op.layerIds` | Dynamically binds this step to a single layer (hidden for `3D Relief` steps). |
| **Holding Tabs (`profile` steps)** | `op.profileTabs` | Shows manual/auto tab count with **`Edit on Canvas`** (activates the interactive tab tool in 2D), **`Auto-Place`** (generates draggable tabs along assigned contours), and **`Reset Auto`**. |

---

## 4. Multi-Tool Export Modes (`Combined` vs. `Separate .nc`)

When a multi-operation stack (or two-bit clearance + V-bit job) is active, **Export Mode** controls how GRBL `.nc` output is packaged for CNCjs:

| Export Mode | Internal Value | Behavior |
| --- | --- | --- |
| **`Combined (M0 Pause)`** | `combined` | Exports a single `.nc` file containing all enabled steps in order. Whenever the tool (`tool.id`) changes between consecutive steps, OpenCarveForge retracts to `safeZMm`, stops the spindle (`M5`) and any active coolant/vacuum relay (`M9`), emits `(MSG, Change tool to <Tool Name>)`, pauses with `M0` so you can swap bits and re-zero Z in CNCjs, then restarts `M3`, optional spin-up dwell (`G4 P<sec>`), and `M7`/`M8`. Consecutive steps sharing the same bit run continuously without an unnecessary pause. |
| **`Separate .nc (N)`** | `separate` | Generates one standalone GRBL 1.1+ `.nc` file per step named `01-<project>-<step-slug>-<tool-slug>.nc`, `02-…` (or `01-<step-slug>-<tool-slug>.nc` when using the default `Untitled Project` name). Clicking **`Export GRBL (.nc)`** opens a native folder picker to save all step files together, or you can save any individual step from the **`Separate Per-Tool Files (.nc)`** list above the export button. |

> **CNCjs Safety Tip:** Most hobby GRBL routers (such as the FoxAlien Masuter 3S) without an automatic tool length sensor are easiest and safest to run with **`Separate .nc`** — run `01-…nc`, swap the bit, probe/zero `Z = 0.0` cleanly at the top of stock, then load and run `02-…nc` using the same X/Y work zero.
>
> **Browser Save Dialogs for Multi-File Exports:** On **Chrome, Edge, Brave, and Chromium** (over `https://` or `localhost`), clicking **`Export GRBL (.nc)`** in **`Separate .nc`** mode opens a **native OS Folder Picker** (`showDirectoryPicker`) to save all numbered `.nc` files into one folder at once. On **Firefox and Safari** (or over plain `http://<LAN-IP>`), OpenCarveForge falls back to standard per-file browser downloads into your `Downloads` folder — see [Browser Save Dialogs](/#exporting-nc-ocf-template-files-browser-save-dialogs) to enable a Save prompt in Firefox or Safari.

### Inspecting Multi-Bit Jobs by Tool (2D, 3D & Carved Stock Simulation)

Whenever a job uses two or more distinct bits (two-bit V-Carve, two-bit Prismatic Inlay Female/Male, Pocket Rest Machining, or a multi-tool Operation Stack), OpenCarveForge automatically tracks every toolpath segment and carved-wood simulation layer per bit:

- **Color by Tool (`Color: Tool` / `Color: Depth`):** Both the 2D canvas and 3D viewport automatically assign a distinct high-contrast accent color to each unique `ToolBit` (tuned for both Dark and Bright workshop themes). If a multi-op stack reuses the same bit across multiple steps (for example, `1/4"` Pocket Clearing followed by `60°` V-Carve followed by `1/4"` Profile Cutout), both `1/4"` steps share one tool color and filter toggle so you see everything cut by that physical bit together.
  - Use **`Color: Tool`** (the 3D default on multi-bit jobs) to verify tool coverage, rest-machining handoffs, and perimeter clearances.
  - Switch to **`Color: Depth`** in the 3D toolbar whenever you want to inspect Z stepdown layers, corner ramping, or the deepest plunge depth across the board.
- **Synchronized 2D & 3D Tool Filter Legends:** Click any tool pill in the bottom-left **2D legend** or bottom-right **3D legend** to toggle that bit's visibility. Hiding a bit hides both its cutting and `G0` rapid moves **and** instantaneously recomposites the **3D Carved Wood** mesh from the remaining visible bits' heightfields (zero worker recompute delay). Click **`All`** to restore every bit.
- **Live Bit-Swapping 3D Playback:** During 3D toolpath playback, the animated spinning cutter mesh automatically swaps geometry (`V-Bit`, `End Mill`, `Tapered Ball Nose`) and flute accent color to match the active bit, updates the active tool badge in the playback HUD, and plots clickable colored **tool-change tick markers** along the timeline scrubber so you can jump straight to any bit change.

#### Walkthrough Example: Verifying a Two-Bit Prismatic Male Inlay Plug

Suppose you load **Examples → Walnut Crest Prismatic Inlay**, switch **Operation Mode** to **`V-Carve Inlay (Mirrored Male Plug)`**, and select **`1/4" (6.35mm) Upcut End Mill`** as the **Two-Bit Flat Cleanup Bit** alongside the **`60° V-Bit`**:

1. **Check Tool Coverage in 2D (`Color: Tool`):** The `1/4"` end mill paths appear in the first accent color (clearing the full 360° outer relief trench and the interior diamond cavity) while the `60° V-Bit` paths appear in the second accent color (hugging the tapered plug perimeter and the four tight inner diamond tips).
2. **Isolate the Cleanup Bit in 3D Carved Wood Simulation:** Click the **`60° V-Bit`** pill in the 3D legend to hide it. Both the V-bit toolpaths and V-bit wood carving disappear immediately, showing **only** the flat-bottom trench and interior pocket milled by the `1/4"` end mill — letting you confirm the center of the inner diamond is 100% cleared with no uncut pillar and the outer trench wraps cleanly around the crest.
3. **Isolate the V-Bit Finishing Pass:** Click **`60° V-Bit`** back on and click **`1/4" Upcut End Mill`** off. The 3D wood preview now shows **only** the material carved by the `60° V-Bit` — confirming crisp tapered mating walls, sharp concave corner ramps, and tight diamond-tip rest cleanup with zero wasted passes out on the outer scrap border.
4. **Scrub Across the Tool Change:** Click **`All`**, press **Play** in the 3D playback bar, and click the second colored **tool-change tick marker** on the timeline scrubber to jump directly to where the spinning flat end mill swaps to the conical `60° V-Bit` and starts tracing the mating bevel wall.

---

## 5. Two-Sided Job Flip & XY Job Tiling (`Stock & Machine`)

Both features live inside the **Stock & Machine** collapsible section and persist automatically across IndexedDB autosave and `.ocf` project files:

- **Two-Sided Job Flip (`job.twoSidedFlip`):**
  - Choose **Flip Axis** (`Left ↔ Right (X)` or `Top ↔ Bottom (Y)`) and **Active Side** (`Top Side` or `Bottom (Mirrored)`).
  - Enable **Emit Alignment Dowel Pin `.nc` Step** to prepend a dedicated registration drilling/boring `.nc` file (`2` center pins, `3` asymmetric anti-reversal pins, or `4` corner pins). Exact bit-size dowels peck-drill straight down; larger dowels bore smoothly with 3D helical `G2` arcs.
  - Switch **Active Side** to **`Bottom (Mirrored)`** after flipping the stock onto the pins so bottom-side contours, manual holding tabs, and 3D relief heightmaps mirror cleanly across the flip axis and align with the top side.
- **XY Job Tiling (`job.tiling`):**
  - Set **Tile W**, **Tile H** (matching your CNC's safe working travel, e.g., `300 × 300 mm`), and **Overlap** (`5 mm` default) to split oversized stock into indexed per-tile `.nc` files (`R1C1`, `R1C2`, ...).
  - **`Per-Tile (Slide Fence)`** shifts each tile so `(X0, Y0)` is that tile's bottom-left reference zero — slide the board along your fence by `Tile W` (or `Tile H`) and run the next numbered `.nc` file without re-zeroing. **`Global Stock Origin`** retains full stock coordinates.

---

## Step-by-Step Example: V-Carved Plaque + Profile Cutout with Tabs

1. Click **`+ Frame`** in **Layers** to place an `Outer Cutout Frame` on the `Cutout` layer around your artwork on the `Default` layer.
2. Click **`Default (1)`** in **Layers** to select your inner artwork, then click **`+ Add Op`** in **Operations & Contour Assignment**.
   - Expand Op 1, set **Mode** to **`V-Carve`**, **Tool** to **`60° V-Bit (0.1mm tip)`**, and **Max Depth** to `4.5 mm`.
3. Click **`Cutout (1)`** in **Layers** to select the outer border, then click **`+ Add Op`**.
   - Expand Op 2, keep **Mode** on **`Profile Cutout`**, choose **`1/4" (6.35mm) Upcut End Mill`**, set **Max Depth** to match your board thickness, and set **Assign Layer** to **`Layer: Cutout`**.
   - Click **`Auto-Place`** (and optionally **`Edit on Canvas`**) to position holding tabs on the straight sides of the frame.
4. Confirm execution order: **Op 1 (V-Carve)** is above **Op 2 (Profile Cutout)**.
5. Inspect the **3D Preview** to verify both operations and tabs, choose **`Separate .nc`** (or **`Combined (M0 Pause)`**), and export your GRBL `.nc` file(s).
