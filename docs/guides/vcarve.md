# How-To Guide: V-Carve (Medial Axis)

**Operation Mode:** `vcarve`  
**Solver:** `src/cam/solvers/vcarve.ts`  
**Input Required:** Closed 2D vector contours (`Text`, `SVG`, `DXF`, or `Trace`) for variable-depth V-carving, or single-line stick font strokes (`.cxf` / built-in **Single-Line (Hershey)**) for fast centerline scoring  
**Recommended Bit:** `60° V-Bit (0.1mm tip)` or `30° V-Bit (0.1mm tip)` (+ optional flat end mill for wide flat bottoms)

![TTF Text Engraving & Medial-Axis V-Carve](../screenshots/text-vcarve-3d.png)

---

## Overview & When to Use

**V-Carve (Medial Axis)** extracts the interior medial skeleton (via `d3-delaunay` Voronoi pruning) of closed 2D shapes and letters and drives a conical V-bit at continuously varying Z depths:

$$z(r) = -\frac{r - d_{\text{tip}} / 2}{\tan(\theta / 2)}$$

- Narrow strokes carve shallow; wide strokes carve deeper until reaching **Max Depth**.
- Sharp corners automatically ramp up to the surface (`Z = 0.0`) along the corner bisector for crisp, chisel-like serif points, while object-angle Voronoi pruning (`>= 28°`) and stay-down medial trail traversal suppress smooth-curve discretization spurs and unnecessary vertical Z retracts across TTF text, SVG, DXF, and traced bitmaps.
- Where a shape is wider than the bit can span at **Max Depth**, OpenCarveForge automatically flattens the floor — either with the active V-bit or with a dedicated **Flat-Bottom Clearance Bit** (emitting separate per-tool `.nc` files or a combined `M0` tool-change file). In two-bit mode, interior medial air-cutting inside the flat-cleared pocket is skipped, adjacent in-pocket clearing passes link at cutting depth without retracting, and legitimate retracts use a two-stage rapid plunge down to `+0.5 mm` above stock before feeding into material.
- **Single-Line Stick Font Scoring (`.cxf` / Hershey):** Open single-stroke contours (`closed: false`) from built-in **Single-Line (Hershey)** or uploaded QCAD/F-Engrave `.cxf` fonts are automatically scored directly along their exact centerlines down to `-Max Depth` (multi-pass stepped down by `Stepdown`) with zero double-wall offsetting.

**Best for:** Carved wooden signs, serif/block lettering, crests, logos, decorative line art, and variable-width artwork.

---

## Step-by-Step How-To

1. **Load or Create 2D Contours:**
   - Under **2D Vectors**, click **Text** (and **Generate Text Contours**), **SVG**, **DXF**, or **Trace** to place closed vector outlines on the stock.
   - Use the **2D Layout Canvas** to drag, scale, rotate, mirror, or align your contours on the board.
2. **Set Stock & Machine Parameters:**
   - Enter your board **Width**, **Height**, and **Thick**, plus **Safe Z** (typically `5 mm` / `0.2 in`), **Max Depth**, and **Work Origin** (`Center` is default).
   - Keep **G2/G3 Arcs** checked for smooth curved letter strokes and smaller `.nc` files.
3. **Select Target Contours (Optional):**
   - To V-carve only a subset of contours (for example, lettering inside an outer cutout frame), select those contours on the 2D canvas and click **Assign Selected** under **Operations & Contour Assignment** (or hide unused layers under **Layers**).
4. **Select Operation Mode & Bit:**
   - Choose **`V-Carve (Medial Axis)`** in **Operation Mode**.
   - Pick **`60° V-Bit (0.1mm tip)`** (general signs) or **`30° V-Bit (0.1mm tip)`** (fine small text) under **Tool Geometry & Feeds**.
5. **Configure Optional Flat-Bottom Clearance Bit:**
   - For wide letters or large shapes that hit **Max Depth**, select a flat end mill (e.g., `1/4" (6.35mm)` or `1/16" (1.59mm)`) under **Flat-Bottom Clearance Bit** to hog out wide flat floors quickly while the V-bit cleans up walls and sharp corners.
6. **Preview & Export for CNCjs:**
   - Inspect the **3D Preview** (`Carved Wood`, `Cuts (G1–G3)`, `Rapids (G0)`).
   - Click **Export GRBL (.nc)** (or individual per-tool `.nc` buttons when using a clearance bit) and load into CNCjs.

---

## Complete Parameter Reference

### Stock & Machine

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Width / Height / Thick** | `stockWidthMm`, `stockHeightMm`, `stockThicknessMm` | `mm` (or `in` display) | `100 × 100 × 19 mm` | Physical board dimensions used for 2D/3D previews, work-origin offsets, and alignment. |
| **Safe Z** | `safeZMm` | `mm` | `5.0 mm` | Clearance height above stock top (`Z = 0.0`). The machine always retracts to `>= Safe Z` before any lateral `G0` rapid move. |
| **Max Depth** | `maxCutDepthMm` | `mm` | `6.0 mm` | Maximum allowed plunge depth below stock top (`Z = -Max Depth`). Wide shapes flatten at this depth instead of plunging endlessly. |
| **Work Origin (X0, Y0)** | `origin` | enum | `center` | Shifts all emitted GRBL X/Y coordinates relative to `bottom_left`, `center`, `top_left`, `bottom_right`, or `top_right` of the stock. |
| **G2/G3 Arcs** | `arcFitting.enabled` | boolean | `true` | Fits tangent circular `G2`/`G3` arcs (within `0.03 mm` tolerance) across curved constant-depth and uniform-slope passes, reducing `.nc` line count and smoothing curved cuts. |

### Tool Geometry & Feeds

| UI Label | Internal Field | Unit | Default (`60° V-Bit`) | What It Does |
| --- | --- | --- | --- | --- |
| **Tool Preset** | `tool.id` | preset | `vbit-60` | Loads recommended diameter, angle, stepdown, stepover, feeds, and spindle RPM. |
| **Bit Type** | `tool.type` | enum | `vbit` | Must be `vbit` for conical V-carve depth math (`angleDeg` & `tipDiameterMm` active). |
| **Diameter** | `tool.diameterMm` | `mm` | `12.7 mm` | Maximum cutting width of the V-bit cone. |
| **Angle (°)** | `tool.angleDeg` | `deg` | `60°` | Included cone angle ($\theta$). Narrower angles (`30°`) carve deeper for a given stroke width; wider angles (`90°`) carve shallower and leave stronger fine detail. |
| **Tip Dia** | `tool.tipDiameterMm` | `mm` | `0.1 mm` | Flat tip width ($d_{\text{tip}}$) at the very point of the V-bit; compensates depth math so engraved stroke widths remain dimensionally accurate. |
| **Stepdown** | `tool.stepdownMm` | `mm` | `2.0 mm` | Maximum vertical depth cut per Z pass. Deep medial paths are automatically stepped down in progressive passes to prevent bit overload in hardwoods. |
| **Stepover (%)** | `tool.stepoverRatio` | `%` | `15%` | Lateral ring spacing as a percentage of effective cutting diameter when clearing flat bottoms at **Max Depth**. |
| **Feed** | `tool.feedRateMmMin` | `mm/min` (or `in/min`) | `1200 mm/min` | Cutting feed rate (`F`) for lateral and medial-axis `G1`/`G2`/`G3` moves. |
| **Plunge** | `tool.plungeRateMmMin` | `mm/min` | `400 mm/min` | Vertical plunge feed rate when entering material. |
| **RPM** | `tool.spindleRpm` | `RPM` | `16000` | Spindle speed emitted in `M3 S<rpm>`. |

### Mode-Specific Parameters

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Flat-Bottom Clearance Bit** | `clearanceTool` | `ToolBit` / `None` | `None` (Same Active V-Bit) | When set to an end mill or surfacing bit, splits the job into two steps: (1) flat end-mill clearing of wide interiors safe from V-walls, and (2) V-bit medial carving, walls, and rest-corner cleanup. Exports both combined (`M0` pause) and individual per-tool `.nc` files. |
| **Cleanup Pass Direction** | `cleanupDirection` | `'concentric' \| 'linear_x' \| 'linear_y' \| 'crosshatch'` | `'concentric'` | Selects the flat-bottom floor clearing pattern (both for the optional flat clearance bit and single-bit V-carve floors): inward concentric rings, serpentine **Linear X** (along grain), serpentine **Linear Y**, or **Crosshatch (X + Y)** for crisp, fuzz-free hardwood floors. |
| **Invert / Raised Artwork** | `invertRaised.enabled`, `frameShape`, `marginMm`, `cornerRadiusMm` | boolean, `'rounded_box' \| 'box' \| 'circle'`, `mm` | `false` (`rounded_box`, `8 mm`, `4 mm`) | One-click toggle that wraps closed contours in an outer recessed frame and inverts EvenOdd fill parity so letters/artwork stand proud with beveled V-bit walls above a recessed background (including clearing inner holes of `O`/`A`/`R`). |

---

## Shop & Hardwood Tips

- **Surface your board flat first:** Because V-carve stroke width changes directly with Z depth ($\Delta w = 2 \Delta z \tan(\theta / 2)$), even a `0.5 mm` bow in your board visibly widens or narrows fine lettering.
- **Zero `Z = 0.0` carefully at top of stock** (and re-zero `Z` at the exact same reference surface after a tool change when using a Flat-Bottom Clearance Bit).
- **Avoid chipout in fine text:** For small text (`< 12 mm` cap height) in oak or maple, use a `60°` V-bit with shallow **Stepdown** (`1.0–1.5 mm`) rather than an ultra-deep `30°` bit.
