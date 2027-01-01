# How-To Guide: V-Carve Inlay (Mirrored Male Plug)

**Operation Mode:** `inlay_male_plug`  
**Solver:** `src/cam/solvers/inlay.ts`  
**Input Required:** The exact same closed 2D contours used for the Female Pocket  
**Recommended Bit:** The **exact same V-Bit** used for the Female Pocket (+ optional flat end mill for clearing the surrounding relief trench)  
**Companion Mode:** [V-Carve Inlay (Female Pocket)](./inlay-female-pocket.md)

![Interactive 2D Inlay Mating Cross-Section Diagram](../screenshots/inlay-cross-section.png)

---

## Overview & When to Use

**V-Carve Inlay (Mirrored Male Plug)** carves the raised, **mirrored mating plug** from your contrasting inlay wood (for example, maple or purpleheart) that flips upside-down and wedges tightly into the Female Pocket:

1. **Mirroring:** Automatically flips all contours across the configured **Mirror Axis** (`X` left-to-right or `Y` top-to-bottom) so the plug reads right-side-up once inverted into the female cavity.
2. **Prismatic Outward Allowance (F-Engrave Math):**
   - Mating engagement depth: $h_{\text{mate}} = \min(\max(0,\, h_{\text{inlay}} - g_{\text{glue}}),\, h_{\text{female}})$
   - Total plug relief cut depth: $h_{\text{plug}} = \min(h_{\text{mate}} + g_{\text{air}},\, \text{MaxDepthClamp})$
   - Effective top air gap: $g_{\text{air,eff}} = \max(0,\, h_{\text{plug}} - h_{\text{mate}})$
   - Outward base expansion at `Z = -h_plug`: $\Delta_{\text{out}} = g_{\text{air,eff}} \cdot \tan(\alpha)$ (plus V-bit tip radius $d_{\text{tip}} / 2$)
   - Because the V-bit traces this expanded base boundary at the bottom of the plug cut (`Z = -h_plug`), its conical flank tapers inward as it rises to `Z = 0.0`: it matches the exact artwork outline at `Z = -h_mate` (the show surface) and narrows to $W - h_{\text{mate}} \cdot \tan(\alpha)$ at the plug nose (`Z = 0.0`). When flipped upside down, the plug drops all the way into the female pocket until its tapered walls wedge tight with **zero gap at the surface**, leaving **$g_{\text{glue}}$** of glue clearance underneath and **$g_{\text{air,eff}}$** of saw-kerf clearance above the base board!
3. **Surrounding Relief Trench / Border:** Clears away the waste material outside the proud plug down to `-h_plug` inside either a contour-hugging trench (`Contour Trench`), a `Bounding Box`, or a `Bounding Circle` (with optional **Two-Bit Flat Cleanup Bit** for fast waste removal).

---

## Step-by-Step How-To

1. **Keep Identical Geometry & V-Bit:**
   - Start from the **exact same project/contours** you used for the Female Pocket (do not manually mirror the contours on the 2D canvas — the solver mirrors them automatically!).
   - Verify the **V-Bit Angle** and **Tip Dia** match the physical bit used on the female pocket.
2. **Switch Operation Mode:**
   - Select **`V-Carve Inlay (Mirrored Male Plug)`** under **Operation Mode**.
3. **Verify Prismatic Inlay Allowances:**
   - Keep **Inlay Depth** identical to the Female Pocket (e.g., `4.0 mm`).
   - Set **Glue Gap** (`0.5–1.0 mm`): leaves room at the bottom of the female pocket for excess wood glue so the plug never bottoms out prematurely.
   - Set **Top Air Gap** (`1.0–2.0 mm`): controls how high the plug stands proud above the base board during glue-up (gives clearance for bandsaw/flush-trim removal).
   - Ensure **Max Depth Clamp** is `>= (Inlay Depth - Glue Gap) + Top Air Gap` (e.g., for `4.0 - 0.5 + 1.0 = 4.5 mm`, keep Max Depth Clamp `>= 5.0 mm`).
   - Inspect the live **Mating Cross-Section** diagram at the bottom of **Prismatic Inlay Allowances** (or click the expand icon for the full interactive diagram with **Fit** slider and **Stroke Width** scrub) to verify that the flipped maple plug locks flush at `Z = 0.0` with visible Glue Gap and Top Air Gap and zero clamp warnings.
4. **Choose Mirror Axis & Plug Relief Border:**
   - **Mirror Axis:** `X` (flips horizontally — standard when flipping the plug over left-to-right like turning a book page) or `Y` (flips vertically).
   - **Plug Relief Border:**
     - `Contour Trench` — clears a uniform channel around the outside of the plug plus **100% of every interior pocket** (fastest cut time, with zero uncut center islands).
     - `Bounding Box` — clears a full rectangular pad around the plug (easiest to clamp flat during glue-up).
     - `Bounding Circle` — clears a circular pad around the plug.
   - **Border Margin:** Width of cleared space outside the expanded plug wall (default `>= max(bit diameter, 6 mm)` so the V-bit fully clears the base of the plug).
5. **Select Optional Two-Bit Flat Cleanup Bit:**
   - Strongly recommended for `Bounding Box`, `Bounding Circle`, and `Contour Trench` borders! A `1/4"` end mill automatically ensures enough outer relief margin (`>= bit diameter + 0.5 mm`) to clear the full 360° perimeter plus any interior cavities where it fits, while the V-bit focuses strictly on the tapered mating plug walls, sharp concave corners, and tight unmachined pockets (skipping unnecessary passes on the outer scrap border).
6. **Preview & Export:**
   - Check the **3D Preview** to confirm the artwork is mirrored and stands proud inside its cleared trench/border. On two-bit jobs, click the tool pills in the 2D/3D **Tool Filter Legend** to toggle the flat Cleanup Bit and V-Bit independently (updating both toolpaths and the **3D Carved Wood** preview), or use the colored tool-change markers on the 3D playback scrubber — see [Inspecting Multi-Bit Jobs by Tool](./operations-and-contours.md#inspecting-multi-bit-jobs-by-tool-2d-3d-carved-stock-simulation).
   - Click **Export GRBL (.nc)** (or individual per-tool `.nc` files).

---

## Complete Parameter Reference

### Stock & Machine

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Width / Height / Thick** | `stockWidthMm`, `stockHeightMm`, `stockThicknessMm` | `mm` | `100 × 100 × 19 mm` | Contrasting plug board dimensions. Mirroring reflects across `stockWidthMm` (`X`) or `stockHeightMm` (`Y`). |
| **Safe Z** | `safeZMm` | `mm` | `5.0 mm` | Clearance height above `Z = 0.0` before every lateral `G0` rapid. |
| **Work Origin (X0, Y0)** | `origin` | enum | `center` | Work coordinate zero location on the plug stock. |
| **G2/G3 Arcs** | `arcFitting.enabled` | boolean | `true` | Fits tangent `G2`/`G3` arcs along curved plug walls and borders. |

### Tool Geometry & Feeds

| UI Label | Internal Field | Unit | Default (`60° V-Bit`) | What It Does |
| --- | --- | --- | --- | --- |
| **Bit Type / Angle / Tip Dia** | `tool.type`, `angleDeg`, `tipDiameterMm` | `deg`, `mm` | `vbit`, `60°`, `0.1 mm` | Must match the exact V-bit used for the Female Pocket. Angle determines the prismatic base offset $\Delta_{\text{out}} = g_{\text{air,eff}} \cdot \tan(\theta / 2)$ and wall taper. |
| **Diameter** | `tool.diameterMm` | `mm` | `12.7 mm` | Outer V-bit diameter (also used as minimum default border margin). |
| **Stepdown** | `tool.stepdownMm` | `mm` | `2.0 mm` | Max Z cut per pass down to `-h_plug`. |
| **Stepover (%)** | `tool.stepoverRatio` | `%` | `15%` | Lateral ring spacing when clearing the relief trench/border with the V-bit. |
| **Feed / Plunge / RPM** | `feedRateMmMin`, `plungeRateMmMin`, `spindleRpm` | `mm/min`, `RPM` | `1200 / 400 / 16000` | Cutting feed, plunge rate, and spindle speed. |

### Mode-Specific Parameters (Prismatic Inlay Allowances)

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Inlay Depth** | `inlay.inlayDepthMm` | `mm` | `4.0 mm` | Must match the Female Pocket's `Inlay Depth`. |
| **Glue Gap** | `inlay.glueGapMm` | `mm` | `0.5 mm` | Subtracted from `Inlay Depth` to compute mating engagement depth (`mateDepth = inlayDepth - glueGap`), creating a glue reservoir beneath the plug. |
| **Top Air Gap** | `inlay.topAirGapMm` | `mm` | `1.0 mm` | Added to `mateDepth` (`plugDepth = mateDepth + topAirGap`) so extra base clearance exists above the female board surface during glue-up & clamping. |
| **Max Depth Clamp** | `maxCutDepthMm` | `mm` | `6.0 mm` | Hard Z limit: `malePlugDepth = min(mateDepth + topAirGap, maxCutDepthMm)`. Must be `>= mateDepth + topAirGap` so the full air gap is carved! |
| **Medial-Axis Corner Ramps** | `inlay.useMedialAxis` | boolean | `true` | Ramps the V-bit up into sharp concave plug corners and tapers thin strokes to match the female pocket's medial ramps. |
| **Mirror Axis** | `inlay.mirrorAxis` | `'x' \| 'y'` | `'x'` | Axis along which contours are mirrored (`x`: horizontal flip left↔right; `y`: vertical flip top↔bottom). |
| **Plug Relief Border** | `inlay.plugBorderShape` | `'none' \| 'box' \| 'circle'` | `'none'` (`Contour Trench`) | Outer boundary of the waste region cleared around the proud male plug (`Contour Trench`, `Bounding Box`, or `Bounding Circle`). |
| **Border Margin** | `inlay.plugBorderMarginMm` | `mm` | `max(tool.diameterMm, 6.0)` | Distance cleared outward past the expanded plug outline. When a **Two-Bit Flat Cleanup Bit** is selected, automatically ensures at least `flatBit.diameter + 0.5 mm` so the flat end mill clears the full 360° outer perimeter without pinching out around tips or shoulders. |
| **Two-Bit Flat Cleanup Bit** | `clearanceTool` | `ToolBit` / `None` | `None` | Optional flat end mill that clears the full 360° outer relief trench plus every interior pocket/cavity where it physically fits. The V-bit then focuses strictly on the tapered mating plug walls, sharp concave corners, and tight unmachined mating zones (such as acute inner corners or holes smaller than the flat bit), skipping unnecessary passes on outer scrap borders. |
| **Cleanup Pass Direction** | `cleanupDirection` | `'concentric' \| 'linear_x' \| 'linear_y' \| 'crosshatch'` | `'concentric'` | Controls the flat trench/floor clearing pattern: inward concentric rings, serpentine **Linear X**, serpentine **Linear Y**, or **Crosshatch (X + Y)**. |

---

## Shop & Hardwood Tips

- **Dry-fit before gluing!** After cutting both halves, lightly knock off fuzzies with a nylon brush and press the dry plug into the female pocket: you should see a uniform **Top Air Gap** (`~1 mm`) all the way around and zero sideways wobble.
- **Avoid brittle plug tips:** Use dense, tight-grained hardwoods (hard maple, walnut, cherry, purpleheart) for the male plug, and keep **Stepdown** moderate (`1.5–2.0 mm`) so delicate tips don't snap during cutting.
- **Removing the plug backing:** After clamping and full glue cure, resaw the proud backing block off just above the **Top Air Gap** on a bandsaw (or surface it down with the `24mm Spoilboard Surfacing Bit`), then sand flush to reveal the razor-sharp inlay!
