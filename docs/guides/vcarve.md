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
- **Single-Line Stick Font Scoring (`.cxf` / Hershey) & Engraved Text Borders:** Open single-stroke contours (`closed: false`) from built-in **Single-Line (Hershey)** or uploaded QCAD/F-Engrave `.cxf` fonts — as well as the optional **Border (`Box` / `Circle`)** in the Text Engraving panel — are automatically scored directly along their exact centerlines down to `-Max Depth` (multi-pass stepped down by `Stepdown`) without pocketing the interior or inverting Outline letters. *(Use **Invert / Raised Artwork** to pocket a recessed background around raised letters, or click **`+ Frame`** in **Layers** to add a closed outer cutout border for **Profile** mode.)*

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

## Toolpath Efficiency & Retract Optimization

V-carving curved lettering, SVGs, DXF drawings, and traced bitmaps historically creates many short medial-axis branches and flat-clearing passes. OpenCarveForge applies five automatic optimizations inside the Web Worker solver (`src/cam/solvers/vcarve.ts`, `src/cam/clearing.ts`, and `src/cam/engine.ts`) to cut vertical Z retracts and machining time without sacrificing sharp-corner detail or GRBL safety:

1. **Object-Angle Voronoi Spur Pruning (`>= 28°`):**
   - Flattened curves (circles, Bezier letters like `O`/`C`/`R`/`G`, SVG arcs, DXF splines, and Marching-Squares bitmap traces) consist of shallow polygon chords (~160°–178°). OpenCarveForge prunes same-contour Voronoi bisectors whose object angle $\angle(\text{site}_A, v, \text{site}_B) < 28^\circ$ at either endpoint, preventing chord-noise "hair" spurs from shattering smooth rings into dozens of tiny plunges.
   - **Example:** A smooth curved ring (`Bold O`) cuts in **2 continuous loop retracts** instead of ~104 fragmented plunges, while true sharp corners (36° stars, 60° triangles, 90° serif corners, and 120° hexagons — all with object angles $\ge 60^\circ$) keep full ramps right into every corner apex.
2. **Depth-First Multi-Pass Ping-Pong & Iterative Subtree Folding:**
   - Each connected medial-axis trail finishes all required Z stepdowns **depth-first** via ping-pong pass reversal (`pass 1` forward → stay-down → `pass 2` reverse → … → `-maxDepth`) instead of lifting and sweeping across the whole board on every depth level.
   - Multi-level dead-end branches (e.g., serif clusters, antlers, scrollwork, roof eaves with total backtrack $\le 12\text{ mm}$) are iteratively folded inline onto their parent junctions (`junction → subtree → junction`) along the freshly carved V-groove — and already-finished shallow detours are automatically skipped in `0 mm` on deeper passes without retracting or air-cutting.
   - Isolated microscopic quantization dust stubs (`< 0.25 mm` long and shallower than `-0.20 mm`) are pruned automatically.
3. **Two-Bit Interior Air-Cut Exclusion & Rest-Sliver Pruning:**
   - When a **Flat-Bottom Clearance Bit** is assigned, the V-bit solver excludes medial-axis edges strictly inside the already-cleared `flatCleared` pocket and skips pure-air interior `flatCleared` hole rings in `vbitRestFloor` while preserving every real artwork island wall (e.g., center of `O`/`A`/`R`), sharp corner ramp, and narrow stroke.
   - Degenerate boolean-difference rest slivers smaller than the physical V-bit tip kerf (`< 0.03 mm²` or `< max(0.15 mm, 1.5 × tipDia)`) are pruned so the router never wastes five plunge cycles on wood dust.
   - **Example:** On dense multi-pass illustrated silhouettes (`30° V-Bit`, `0.5 mm` stepdown, `2.5 mm` depth = 5 passes), depth-first ping-pong + iterative subtree folding + `flatCleared` hole skipping reduces V-bit retracts by **~79%** (`533 → 114`), cuts rapid air-travel by **~74%**, and shrinks V-bit runtime by **~36%**.
4. **Collision-Checked Stay-Down Depth-First Flat Clearing (`Concentric`, `Linear X`, `Linear Y`, `Crosshatch`):**
   - Adjacent concentric offset rings and serpentine `Linear X` / `Linear Y` / `Crosshatch` scanlines connect directly at cutting depth (`G1`) whenever the straight link stays strictly inside the cleared pocket (verified via AABB-indexed polygon crossing and interior containment checks so the bit never crosses an island or concave wall).
   - Every cleanup strategy (`Concentric`, `Linear X`, `Linear Y`, and `Crosshatch`) partitions disconnected pockets and finishes each pocket **depth-first** across Z stepdowns (alternating `outer → inner` / `inner → outer` in concentric mode) so pass 2+ steps down directly in place without retracting across the board. Two-bit rest cleanup also suppresses microscopic scanline ticks along thin `0.15 mm` perimeter ribbons already traced by the wall pass.
5. **Two-Stage Rapid-to-Clearance Plunges:**
   - Whenever a legitimate retract is required (jumping between separate letters or across islands), OpenCarveForge rapids laterally at `Safe Z`, rapids strictly vertically down to `+0.5 mm` above top-of-stock, and then switches to controlled plunge feed (`G1 F<plunge>`) before touching wood:

```gcode
G0 Z5.000         ; Retract to Safe Z before lateral rapid
G0 X24.500 Y12.000 ; Rapid safely over stock to next letter
G0 Z0.500         ; Fast vertical approach to +0.5 mm above stock
G1 Z-2.000 F400   ; Controlled plunge feed into hardwood
```

### Example Impact (`60° V-Bit` + Flat Clearance Bit)

| Example Job | Before Optimization | After Optimization |
| --- | --- | --- |
| **Bold `O` Ring (60/26 mm, Concentric)** | 104 retracts (`4.4 min`) | **2 retracts (`58s`)** — 4.5× faster |
| **`OPEN CARVE FORGE` 36 mm (Concentric)** | 533 retracts (`19.6 min`) | **93 retracts (`8.7 min`)** — 2.25× faster |
| **Inverted Raised Text (`Linear X`)** | 2,370 retracts (`77.8 min`) | **309 retracts (`18.3 min`)** — 4.3× faster |
| **Inverted Raised Text (`Crosshatch`)** | 4,484 retracts (`131.1 min`) | **394 retracts (`20.4 min`)** — 6.4× faster |

### Practical Examples Across Vector Sources

- **SVG Logos & DXF Curves:** Flattened Beziers, circles, arcs, and NURBS splines automatically benefit from object-angle spur pruning (`>= 28°`) and stay-down junction chaining. Keep **G2/G3 Arcs** enabled so smooth constant-depth walls and concentric flat clearing passes also emit compact arc moves.
- **Traced Bitmaps (`PNG` / `JPG`):** Organic traced shapes are the biggest beneficiary of spur pruning. For cleanest V-carves on traced logos, leave **Smoothing Iterations** at `2`–`3` and **Simplify Tolerance** around `0.15`–`0.25 mm` in the **Bitmap Trace** panel so jagged pixel staircases don't appear as false sharp corners.
- **Two-Bit Raised-Text / Inverted Plaques:** Enable **Invert / Raised Artwork**, pair a `60° V-Bit` with a `1/4"` (`6.35 mm`) upcut end mill as the **Flat-Bottom Clearance Bit**, and pick **Linear X** (along the wood grain) or **Crosshatch** for the flat floor. The end mill clears the wide background first (staying down across adjacent scanlines and retracting only around raised letter islands), and the V-bit follows with beveled letter walls and rest corners without air-cutting the cleared background.
- **Long Narrow Borders & Fine Hairlines:** Coincident Delaunay circumcenters at square ends are merged (`0.1 µm` grid) so long rectangular borders and letter stems (`I`, `L`, `T`, `E`, `H`) keep their corner ramps attached in a single continuous pass. Strokes narrower than the bit's flat **Tip Dia** (`d_tip`) safely evaluate to `Z = 0` without diving, and if **Safe Z** is configured below `0.5 mm`, the two-stage rapid plunge automatically falls back to a direct controlled `G1` plunge from `Safe Z`.

---

## Optimizing V-Carving for Complex Shapes, Intricate Logos & Detailed Text

Intricate crests, ornate serifs, script fonts, and multi-island logos pack dozens of tight radii and fine strokes into a small area. Use these guidelines to get crisp, fast, chipout-free cuts without overloading your router or turning the preview into a cloud of unnecessary plunges:

### 1. Match V-Bit Angle & Flat Tip Width to Feature Size

| Typical Minimum Feature Width | Recommended V-Bit | Why It Works |
| --- | --- | --- |
| **`0.6 – 2.5 mm`** *(small captions, fine serifs, intricate filigree)* | **`30° V-Bit (0.1 mm tip)`** | Carves deep enough to stay crisp and readable (`1.0 mm` stroke reaches `~1.7 mm` deep) without requiring oversized spacing between adjacent letters. |
| **`2.5 – 10 mm`** *(standard sign lettering, crests, emblems)* | **`60° V-Bit (0.1 mm tip)`** | Best all-around balance of bevel strength, readability, and speed (`3.5 mm` stroke reaches `~3.0 mm` deep). |
| **`> 10 mm`** *(bold headlines, shallow plaques, wide graphics)* | **`60° V-Bit` + Flat Clearance Bit** (or `90° V-Bit`) | Keeps **Max Depth** shallow (`3–4 mm`) while the flat end mill clears wide interiors rapidly and the V-bit finishes only the beveled walls and sharp corners. |

> **Rule of Thumb:** Any feature narrower than your bit's **Tip Dia** (`d_tip`, default `0.1 mm`) cannot be cut below `Z = 0.0`. For ultra-fine filigree or tiny script text, keep a sharp `0.1 mm` tip bit and scale the artwork up slightly if thin serifs disappear in the 3D preview.

### 2. Clean Up Dense Vectors Before Solving

- **Bitmap Traces (`PNG`/`JPG`):** High-detail logos often contain single-pixel specks and jagged staircases that spawn tiny isolated islands. In **Bitmap Trace**, raise **Despeckle Min Area** (`9–20 px`), keep **Smoothing Iterations** at `2–3`, and use **Simplify Tolerance** `0.15–0.25 mm` so OpenCarveForge's object-angle Voronoi pruning (`>= 28°`) produces smooth, continuous chains.
- **SVG & DXF Artwork:** Remove duplicate overlapping paths in your vector editor when possible and keep **G2/G3 Arcs** enabled in **Stock & Machine** to condense curved logo segments into smooth circular arcs.
- **Large Perimeter Designs:** OpenCarveForge automatically caps boundary Voronoi sampling at `16,000` sites so dense multi-hundred-contour logos remain responsive inside the Web Worker without freezing the UI.

### 3. Split Mixed-Scale Logos into Two Operations (Layers + Multi-Op Stack)

When a single plaque mixes a **large bold emblem** with **tiny 8 mm subtext**, carving everything with one bit forces a compromise:
1. Move the large emblem onto one layer (e.g., `Main Logo`) and the fine text onto a second layer (e.g., `Fine Text`) in the **Layers** panel.
2. In **Operations & Contour Assignment**, create two V-Carve steps (or save the workflow in the **Template Library**):
   - **Op 1 (`Main Logo`):** `60° V-Bit` (+ optional `1/4"` or `1/16"` Flat Clearance Bit), `Max Depth = 4.0 mm`.
   - **Op 2 (`Fine Text`):** `30° V-Bit`, `Max Depth = 2.0 mm`, shallow `Stepdown = 1.0 mm`.
3. Export as **`Separate .nc`** files so you can swap bits and re-zero `Z = 0.0` cleanly between coarse and fine passes in CNCjs.

### 4. Prevent Ridge Chipout in Detailed Hardwood Carvings

- **Cap Max Depth on Tight Layouts:** If adjacent strokes sit only `1–2 mm` apart, capping **Max Depth** (`1.5–2.5 mm`) prevents wide V-walls from undercutting fragile wood islands between letters (`e`, `a`, `g`, `R`).
- **Use Shallow Stepdowns & Grain-Aligned Cleanup:** Drop **Stepdown** to `0.8–1.2 mm` in brittle or open-grain hardwoods (oak, ash, walnut) and choose **Linear X** (aligned with the wood grain) when clearing flat pockets around intricate raised text.
- **Pre-Seal Before Carving:** Applying a thin coat of shellac or sanding sealer before machining locks surface wood fibers together and keeps tiny acute logo points from chipping off during corner ramps.
- **Verify Before Cutting:** Review the **Pre-Flight Safety Checklist** (deepest `Z`, per-tool time, depth-clamping alerts) and inspect the **3D Preview** with **Rapids (G0)** enabled to confirm clean stay-down transitions across small features before exporting `.nc`.

---

## Shop & Hardwood Tips

- **Surface your board flat first:** Because V-carve stroke width changes directly with Z depth ($\Delta w = 2 \Delta z \tan(\theta / 2)$), even a `0.5 mm` bow in your board visibly widens or narrows fine lettering.
- **Zero `Z = 0.0` carefully at top of stock** (and re-zero `Z` at the exact same reference surface after a tool change when using a Flat-Bottom Clearance Bit).
- **Avoid chipout in fine text:** For small text (`< 12 mm` cap height) in oak or maple, use a `60°` V-bit with shallow **Stepdown** (`1.0–1.5 mm`) rather than an ultra-deep `30°` bit.
