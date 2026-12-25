# How-To Guide: 2D Pocket (+ Rest Machining)

**Operation Mode:** `pocket`  
**Solver:** `src/cam/solvers/pocket.ts` (`clipper2-ts`)  
**Input Required:** Closed 2D vector contours (`SVG`, `DXF`, `Text`, or `Trace`); nested contours automatically act as **islands**  
**Recommended Bit:** `1/4" (6.35mm) Upcut End Mill`, `1/16" (1.59mm) Upcut End Mill`, or `24mm Spoilboard Surfacing Bit`

---

## Overview & When to Use

**2D Pocket** clears the entire interior area inside closed contours down to **Max Depth** using island-aware concentric offset rings (`clipper2-ts` Even-Odd union):

- **Nested islands:** Any closed contour placed inside an outer contour is automatically preserved as a raised island (ideal for raised lettering, dish trays, or bosses).
- **Hardwood-friendly entries:**
  - **Helical Entry** (`G2`/`G3` 3D spiral ramp at `<= 5°`) automatically runs on circular pockets/bores and tight plunge zones whose perimeter is shorter than a 5° linear ramp (island-safe inscribed helix!).
  - Larger non-circular pockets use smooth **5° sloped linear ramp entries** along the contour instead of abrupt vertical plunges.
- **Multi-Tool Rest Machining:** Select a larger **Prior Roughing Bit** under **Rest Machining** when running a small detail end mill (e.g., `1/16"` after `1/4"`), and the solver subtracts the already-cleared region so the small bit ONLY machines tight corners and narrow channels (with a `0.15 mm` overlap for clean blending).

**Best for:** Valet trays, mortises, recessed hardware pockets, spoilboard surfacing, raised-letter backgrounds, and two-bit rough + corner-cleanup pocketing.

---

## Step-by-Step How-To

1. **Import or Lay Out Contours:**
   - Load closed contours (`SVG`, `DXF`, `Text`, or `Trace`) and arrange them on the **2D Layout Canvas**.
   - Place any inner shapes you want to leave proud inside the outer pocket boundary (same layer or another visible layer assigned to this pocket).
2. **Set Stock & Machine Parameters:**
   - Enter board **Width**, **Height**, **Thick**, **Safe Z**, **Max Depth** (the final pocket floor depth), and **Work Origin**.
   - Keep **G2/G3 Arcs** and **Helical Entry** enabled for smooth circular bores, curved walls, and chatter-free plunges in hardwood.
3. **Select Mode & Tool:**
   - Choose **`2D Pocket (+ Rest Machining)`** in **Operation Mode**.
   - Under **Tool Geometry & Feeds**, choose a recommended flat bit (e.g., **`1/4" (6.35mm) Upcut End Mill`** for fast clearing, or **`24mm Spoilboard Surfacing Bit`** for flattening).
   - Adjust **Stepdown** (`1.5–2.5 mm` in hardwood) and **Stepover (%)** (`35–45%` for clean floors).
4. **Optional: Configure Multi-Tool Rest Machining:**
   - **Pass 1 (Roughing):** Run with `1/4" (6.35mm)` end mill and **Rest Machining** set to `None (Full Pocket Clear)`. Export `.nc`.
   - **Pass 2 (Corner Cleanup):** Switch active bit to `1/16" (1.59mm) Upcut End Mill` and set **Rest Machining (Prior Roughing Bit)** to `1/4" (6.35mm) Upcut End Mill` — OR use the built-in **`Rough + Rest Pocket + Cutout`** multi-operation template!
5. **Preview & Export:**
   - Verify concentric rings, islands, and green `G2`/`G3` helical/curved paths in the **2D Layout** and **3D Preview**.
   - Click **Export GRBL (.nc)**.

---

## Complete Parameter Reference

### Stock & Machine

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Width / Height / Thick** | `stockWidthMm`, `stockHeightMm`, `stockThicknessMm` | `mm` | `100 × 100 × 19 mm` | Physical stock dimensions. |
| **Safe Z** | `safeZMm` | `mm` | `5.0 mm` | Retract height above `Z = 0.0` before every lateral `G0` rapid. |
| **Max Depth** | `maxCutDepthMm` | `mm` | `6.0 mm` | Final depth of the pocket floor (`Z = -Max Depth`). |
| **Work Origin (X0, Y0)** | `origin` | enum | `center` | Machine zero reference (`X0, Y0`) on the board. |
| **G2/G3 Arcs** | `arcFitting.enabled` | boolean | `true` | Fits tangent `G2`/`G3` arcs along rounded pocket walls & corners. |
| **Helical Entry** | `helicalEntry` | boolean | `true` | Uses 3D helical `G2`/`G3` downward spirals (`<= 5°` ramp angle) + flat bottom cleanup circles for circular pockets and tight plunge zones, avoiding vertical plunge chatter. |

### Tool Geometry & Feeds

| UI Label | Internal Field | Unit | Default (`1/4" End Mill`) | What It Does |
| --- | --- | --- | --- | --- |
| **Bit Type** | `tool.type` | enum | `endmill` / `surfacing` | Flat-bottom cutter for level pocket floors. |
| **Diameter** | `tool.diameterMm` | `mm` | `6.35 mm` | Tool diameter; pocket walls are inset by `diameterMm / 2` so finished pocket walls match exact vector dimensions. |
| **Stepdown** | `tool.stepdownMm` | `mm` | `2.5 mm` | Maximum vertical depth removed per Z level (`passes = ceil(maxCutDepthMm / stepdownMm)`). |
| **Stepover (%)** | `tool.stepoverRatio` | `%` | `40%` | Distance between concentric inward clearing rings as a percentage of bit diameter (`stepoverMm = max(0.15, diameterMm * stepoverRatio)`). Lower values (`30–40%`) leave cleaner bottoms in hardwood. |
| **Feed** | `tool.feedRateMmMin` | `mm/min` | `1800 mm/min` | Lateral pocket-clearing feed rate. |
| **Plunge** | `tool.plungeRateMmMin` | `mm/min` | `500 mm/min` | Ramp/helix descent feed rate (`rampFeed = min(feedRate, plungeRate)`). |
| **RPM** | `tool.spindleRpm` | `RPM` | `16000` | Spindle speed (`M3 S<rpm>`). |

### Mode-Specific Parameters

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Rest Machining (Prior Roughing Bit)** | `clearanceTool` | `ToolBit` / `None` | `None (Full Pocket Clear)` | When set to a larger bit (`clearanceTool.diameterMm > tool.diameterMm`), subtracts the area already reachable by the roughing bit (leaving a `0.15 mm` overlap) and restricts the active small bit strictly to unmachined corners and narrow channels with zero wall gouging. |
| **Invert / Raised Artwork** | `invertRaised.enabled`, `frameShape`, `marginMm`, `cornerRadiusMm` | boolean, `'rounded_box' \| 'box' \| 'circle'`, `mm` | `false` (`rounded_box`, `8 mm`, `4 mm`) | One-click toggle that wraps closed contours in a `Rounded Box`, `Rectangle Box`, or `Circle` frame and pockets the background around them (plus inner letter holes like `O`/`A`/`R`), leaving the letters/artwork standing proud at `Z = 0.0`. |

---

## Shop & Hardwood Tips

- **Upcut vs. Downcut End Mills:** Upcut bits clear chips aggressively out of deep mortises/pockets (reducing heat and burning), while downcut bits leave cleaner top edges in plywood/hardwood veneers.
- **Avoid tiny leftover slivers:** Keep **Stepover (%)** at or below `45%` (`<= 50%`) so concentric offset rings never leave unmachined ridges at sharp interior corners.
- **Assigning different operations to different contours:** If your design has both an inner pocket and an outer cutout frame, use **+ Add Op** under **Operations & Contour Assignment** to assign `2D Pocket` to the inner contours and `Profile Cutout` to the outer frame!
