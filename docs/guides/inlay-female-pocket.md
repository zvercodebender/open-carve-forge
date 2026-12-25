# How-To Guide: V-Carve Inlay (Female Pocket)

**Operation Mode:** `inlay_female_pocket`  
**Solver:** `src/cam/solvers/inlay.ts`  
**Input Required:** Closed 2D vector contours (`SVG`, `DXF`, `Text`, or `Trace`)  
**Recommended Bit:** `60° V-Bit (0.1mm tip)` or `30° V-Bit (0.1mm tip)` (+ optional flat end mill for wide pocket floors)  
**Companion Mode:** [V-Carve Inlay (Mirrored Male Plug)](./inlay-male-plug.md)

![Split 2D/3D Workspace — Prismatic V-Carve Inlay](../screenshots/workspace-split-inlay.png)

![Interactive 2D Inlay Mating Cross-Section Diagram](../screenshots/inlay-cross-section.png)

---

## Overview & When to Use

**V-Carve Inlay (Female Pocket)** carves the recessed **receiving cavity** into your base board (for example, a walnut cutting board or maple plaque) using Scorch Works' F-Engrave prismatic inlay geometry:

- Tapered sidewalls match the V-bit angle ($\alpha = \theta / 2$) down to the target **Inlay Depth** ($h_{\text{inlay}}$, clamped to **Max Depth Clamp**).
- At each Z pass, the boundary wall is inset by $d_{\text{in}}(z) = |z| \cdot \tan(\alpha) + d_{\text{tip}} / 2$, ensuring the angled V-bit cone kisses the exact artwork outline right at `Z = 0.0`.
- When **Medial-Axis Corner Ramps** is enabled, thin strokes and sharp inside corners taper smoothly upward instead of being clipped off or overcut.
- Wide flat interiors are cleared concentrically (or roughed first with an optional **Two-Bit Flat Cleanup Bit**).

**Best for:** End-grain cutting board inlays, contrasting hardwood emblems, guitar/box lids, and razor-sharp multi-wood joinery with zero visible glue seams.

---

## Step-by-Step How-To

1. **Prepare Your Base Artwork:**
   - Import closed 2D contours (`SVG`, `DXF`, `Text`, or `Trace`) and position/scale them on the **2D Layout Canvas**.
   - **Important:** Save or keep the exact same contour layout and V-bit angle when you later switch to **V-Carve Inlay (Mirrored Male Plug)** — both halves must share identical bit angle and inlay allowances!
2. **Set Stock & Machine Parameters:**
   - Set **Width**, **Height**, **Thick**, **Safe Z**, and **Work Origin** (e.g., `Center`).
   - Keep **G2/G3 Arcs** enabled for smooth curved pocket walls.
3. **Select Mode & V-Bit:**
   - Set **Operation Mode** to **`V-Carve Inlay (Female Pocket)`**.
   - Select **`60° V-Bit (0.1mm tip)`** (standard, durable walls) or **`30° V-Bit (0.1mm tip)`** (very fine detail / tighter mating taper).
4. **Configure Prismatic Inlay Allowances:**
   - Set **Inlay Depth** (typically `4.0–5.0 mm` for cutting boards, `2.5–3.5 mm` for decorative plaques).
   - Set **Glue Gap** (`0.5–1.0 mm`) and **Top Air Gap** (`1.0–2.0 mm`) — record these values so the matching **Male Plug** uses the exact same settings.
   - Ensure **Max Depth Clamp** is `>= Inlay Depth` (otherwise the pocket will be clamped shallower than `Inlay Depth`).
   - Check the live **Mating Cross-Section** preview at the bottom of **Prismatic Inlay Allowances** (click the expand icon to open the full diagram with **Fit** exploded/seated slider and **Stroke Width** scrub) to verify your glue gap, top air gap, and zero depth-clamp warnings before cutting.
   - Leave **Medial-Axis Corner Ramps** checked for crisp points and narrow strokes.
5. **Optional Two-Bit Flat Cleanup:**
   - For large inlays, pick a flat end mill (e.g. `1/4"` or `1/16"`) under **Two-Bit Flat Cleanup Bit** to clear the wide flat floor before the V-bit cuts the angled prismatic walls and corners.
6. **Preview & Export:**
   - Inspect the **3D Preview** to confirm pocket depth and clean walls.
   - Click **Export GRBL (.nc)** (or download both separate per-tool `.nc` files when using a flat cleanup bit).

---

## Complete Parameter Reference

### Stock & Machine

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Width / Height / Thick** | `stockWidthMm`, `stockHeightMm`, `stockThicknessMm` | `mm` | `100 × 100 × 19 mm` | Base board dimensions for 2D layout, 3D stock simulation, and work origin. |
| **Safe Z** | `safeZMm` | `mm` | `5.0 mm` | Rapid clearance height above `Z = 0.0`. |
| **Work Origin (X0, Y0)** | `origin` | enum | `center` | Work coordinate zero location on the base board. |
| **G2/G3 Arcs** | `arcFitting.enabled` | boolean | `true` | Compresses curved offset rings into tangent `G2`/`G3` arcs. |

### Tool Geometry & Feeds

| UI Label | Internal Field | Unit | Default (`60° V-Bit`) | What It Does |
| --- | --- | --- | --- | --- |
| **Bit Type** | `tool.type` | enum | `vbit` | Conical V-bit whose included angle defines the prismatic mating wedge angle. |
| **Diameter** | `tool.diameterMm` | `mm` | `12.7 mm` | Outer cutting diameter of the V-bit. |
| **Angle (°)** | `tool.angleDeg` | `deg` | `60°` | Included V-bit angle ($\theta = 2\alpha$). **Must match the exact physical bit used for both the female pocket and male plug.** |
| **Tip Dia** | `tool.tipDiameterMm` | `mm` | `0.1 mm` | Flat tip diameter; offset inward by `tipDiameterMm / 2` so the top edge width matches your artwork. |
| **Stepdown** | `tool.stepdownMm` | `mm` | `2.0 mm` | Maximum Z cut per pass (e.g. a `4 mm` pocket cuts in two `2 mm` passes). |
| **Stepover (%)** | `tool.stepoverRatio` | `%` | `15%` | Concentric ring overlap when clearing the pocket floor with the V-bit. |
| **Feed / Plunge / RPM** | `feedRateMmMin`, `plungeRateMmMin`, `spindleRpm` | `mm/min`, `RPM` | `1200 / 400 / 16000` | Cutting feed, plunge feed, and spindle speed (`M3 S<rpm>`). |

### Mode-Specific Parameters (Prismatic Inlay Allowances)

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Inlay Depth** | `inlay.inlayDepthMm` | `mm` | `4.0 mm` | Target depth ($h_{\text{inlay}}$) of the female receiving pocket below `Z = 0.0`. Deeper inlays survive more sanding/planing on cutting boards. |
| **Glue Gap** | `inlay.glueGapMm` | `mm` | `0.5 mm` | Clearance pocket space reserved underneath the bottom of the seated male plug (`mateDepth = inlayDepth - glueGap`). Stored here so switching to `inlay_male_plug` keeps mating dimensions synchronized. |
| **Top Air Gap** | `inlay.topAirGapMm` | `mm` | `1.0 mm` | Extra standoff height left on the male plug above the base board surface for bandsaw resawing/planing. Synchronized with `inlay_male_plug`. |
| **Max Depth Clamp** | `maxCutDepthMm` | `mm` | `6.0 mm` | Hard safety ceiling on Z plunge depth: `femaleTargetDepth = min(inlayDepthMm, maxCutDepthMm)`. Keep `>= Inlay Depth`. |
| **Medial-Axis Corner Ramps** | `inlay.useMedialAxis` | boolean | `true` | Enables Voronoi medial-axis passes that taper thin strokes and ramp cleanly up into sharp inside corners so corners mate tightly without rounded gaps. |
| **Two-Bit Flat Cleanup Bit** | `clearanceTool` | `ToolBit` / `None` | `None` | Optional flat end mill that clears the wide flat bottom area safely inset from the sloped V-walls, followed by the V-bit finishing walls & corners. |
| **Cleanup Pass Direction** | `cleanupDirection` | `'concentric' \| 'linear_x' \| 'linear_y' \| 'crosshatch'` | `'concentric'` | Controls the flat-bottom floor clearing pattern: inward concentric rings, serpentine **Linear X** (horizontal along wood grain), serpentine **Linear Y** (vertical), or **Crosshatch (X + Y)** for ultra-smooth floors. |

---

## Shop & Hardwood Tips

- **Use the exact same V-bit** (without swapping brands/angles!) for both the Female Pocket and the Male Plug. Even a 1° difference between nominal and actual V-bit angle changes the mating fit.
- **Check `Max Depth Clamp >= Inlay Depth`:** If `Inlay Depth` is `5 mm` but `Max Depth Clamp` is `4 mm`, the pocket is safely clamped at `4 mm`.
- **Two-bit Z-zero repeatability:** When using a **Two-Bit Flat Cleanup Bit**, probe/zero the flat end mill and the V-bit on the exact same uncarved spot of the board so the flat floor and V-bit walls meet flush at `-Inlay Depth`.
