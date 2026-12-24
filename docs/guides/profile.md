# How-To Guide: 2D Profile Cutout (+ Holding Tabs)

**Operation Mode:** `profile`  
**Solver:** `src/cam/solvers/pocket.ts` (`solveProfileCutout`)  
**Input Required:** Closed 2D vector contours (`SVG`, `DXF`, `Text`, `Trace`, or `+ Frame` in Layers)  
**Recommended Bit:** `1/4" (6.35mm) Upcut End Mill` or `1/16" (1.59mm) Upcut End Mill`

![2D Profile Cutout with Interactive Holding Tabs](../screenshots/profile-holding-tabs.png)

---

## Overview & When to Use

**2D Profile Cutout** cuts around the **outside** of outer contours (expanding the toolpath outward by `+toolRadius`) and around the **inside** of nested holes (shrinking inner holes inward by `-toolRadius`) so your finished cut-out part matches exact CAD dimensions:

- **Interactive Holding Tabs:** Keeps the freed part attached to the surrounding waste stock during the final through-cut passes by smoothly lifting the Z axis (`trapezoidal ramps`) over small wood bridges (`tabTopZ = -MaxDepth + tabHeightMm`).
- **Click-to-Place & Drag Tabs on Canvas:** Place tabs on flat straight sides (away from corners!) by clicking anywhere along a contour, drag green tab pills along paths to reposition, or right-click any tab to delete.
- **Ramp-Safe Tab Protection:** Even if a manual tab is placed right at the start of a loop or corner, ramp entries automatically clamp above the tab height so tabs are never accidentally sliced through.
- **Helical Entries on Circular Cutouts:** Tab-free circular profiles/holes automatically use continuous 3D helical `G2`/`G3` descents.

**Best for:** Cutting finished plaques, coasters, sign outlines, mounting holes, and multi-part sheet layouts out of stock.

---

## Step-by-Step How-To

1. **Create or Select Your Cutout Contour:**
   - Import a contour (`SVG`/`DXF`) or click **`+ Frame`** in the **Layers** panel to add an outer rectangular cutout border on its own `Cutout` layer.
   - If you also have engraving contours on the same board, use **[Operations & Contour Assignments](operations-and-contours.md)** (`Assign Selected` or `+ Add Op` → `Assign Layer: Cutout`) so only the cutout boundary is profiled!
2. **Set Stock & Machine Parameters:**
   - Set **Max Depth** equal to your board **Thick** (or `+0.2–0.5 mm` into a spoilboard for a clean through-cut).
   - Keep **G2/G3 Arcs** and **Helical Entry** enabled.
3. **Select Mode & End Mill:**
   - Choose **`2D Profile Cutout (+ Tabs)`** in **Operation Mode**.
   - Select **`1/4" (6.35mm) Upcut End Mill`** (or **`1/16" (1.59mm)`** for tight internal corners/small holes).
4. **Configure & Interactively Position Holding Tabs:**
   - Check **Holding Tabs** and set **Count** (e.g., `4`), **Width** (`8–10 mm`), and **Height** (`2.0–3.0 mm`).
   - Click **`Auto-Place Draggable Tabs`** then **`Edit on Canvas`** (or switch the 2D canvas toolbar to **Tabs**):
     - **Drag** any green tab pill smoothly along the contour perimeter to move tabs onto straight edges where they are easy to saw/sand flush!
     - **Click** any closed contour edge to add a new tab.
     - **Right-click** any tab pill to delete it.
     - Click **`Reset Auto`** anytime to revert to evenly auto-spaced tabs.
5. **Preview & Export:**
   - Inspect the **3D Preview** — verify the uncut wood tab bridges appear in the final cut channel at the exact locations you placed them!
   - Click **Export GRBL (.nc)**.

---

## Complete Parameter Reference

### Stock & Machine

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Width / Height / Thick** | `stockWidthMm`, `stockHeightMm`, `stockThicknessMm` | `mm` | `100 × 100 × 19 mm` | Stock board dimensions. |
| **Safe Z** | `safeZMm` | `mm` | `5.0 mm` | Clearance height above `Z = 0.0` before lateral rapids. |
| **Max Depth** | `maxCutDepthMm` | `mm` | `6.0 mm` | Final cutout depth (`Z = -Max Depth`). For full through-cuts, set equal to board thickness (+ optional `0.2–0.5 mm` spoilboard kiss). |
| **Work Origin (X0, Y0)** | `origin` | enum | `center` | Work coordinate zero location on the board. |
| **G2/G3 Arcs** | `arcFitting.enabled` | boolean | `true` | Fits tangent `G2`/`G3` arcs along curved cutout perimeters and rounded corners. |
| **Helical Entry** | `helicalEntry` | boolean | `true` | Uses smooth 3D helical `G2`/`G3` entries on tab-free circular holes and circular cutouts. |

### Tool Geometry & Feeds

> Note: **Stepover (%)** is intentionally hidden in `profile` mode because profile cutouts cut a single perimeter channel without lateral clearing rings.

| UI Label | Internal Field | Unit | Default (`1/4" End Mill`) | What It Does |
| --- | --- | --- | --- | --- |
| **Bit Type** | `tool.type` | enum | `endmill` | Straight end mill for vertical cutout walls. |
| **Diameter** | `tool.diameterMm` | `mm` | `6.35 mm` | Tool diameter; outer profiles offset outward by `+diameterMm / 2` and inner holes offset inward by `-diameterMm / 2`. |
| **Stepdown** | `tool.stepdownMm` | `mm` | `2.5 mm` | Depth cut per full perimeter lap (`passes = ceil(maxCutDepthMm / stepdownMm)`). |
| **Feed** | `tool.feedRateMmMin` | `mm/min` | `1800 mm/min` | Perimeter cutting feed rate. |
| **Plunge** | `tool.plungeRateMmMin` | `mm/min` | `500 mm/min` | Sloped/helical ramp entry feed rate. |
| **RPM** | `tool.spindleRpm` | `RPM` | `16000` | Spindle speed (`M3 S<rpm>`). |

### Mode-Specific Parameters (Holding Tabs)

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Holding Tabs** (checkbox) | `profileTabs` | enabled / `undefined` | Enabled (`4` tabs) | Toggles holding tabs on/off. Unchecking cuts completely through with no bridges (only safe if using vacuum hold-down or CA glue + painter's tape!). |
| **Count** | `profileTabs.tabCount` | integer (`1–24`) | `4` | Number of evenly spaced auto-tabs per closed loop (when `manualTabs` is not set), or number of tabs created by **Auto-Place Draggable Tabs**. |
| **Width** | `profileTabs.tabWidthMm` | `mm` | `8.0 mm` | Width of each wood bridge along the toolpath (includes smooth trapezoidal ramp up/down transitions). Note: effective remaining wood bridge is approximately `tabWidthMm - tool.diameterMm` at the very bottom if wider than the bit, so keep `tabWidthMm >= tool.diameterMm + 2 mm` for strong tabs! |
| **Height** | `profileTabs.tabHeightMm` | `mm` | `2.0 mm` | Thickness of the uncut wood bridge measured upward from `-Max Depth` (`tabTopZ = min(0, -MaxDepth + tabHeightMm)`). Passes deeper than `tabTopZ` automatically lift over every tab. |
| **Manual Tabs (Canvas)** | `profileTabs.manualTabs` | `ManualHoldingTab[]` | `undefined` (auto) | Exact user-placed `(x, y)` tab positions projected onto the closest offset profile loop. Automatically follow their parent contour whenever you drag, scale, rotate, mirror, or align on the 2D canvas! |

---

## Shop & Hardwood Tips

- **Place tabs on flat edges, never on curved details or sharp corners** — flat edges take seconds to trim flush with a chisel or flush-trim router bit.
- **Size tabs wider than your bit:** With a `6.35 mm` (1/4") bit, an `8–10 mm` **Width** and `2–3 mm` **Height** holds solid hardwood securely without vibrating loose on the final pass.
- **Cutting full thickness:** Always confirm your spoilboard is sacrificial and double-check **Max Depth** against actual caliper-measured board thickness so you don't mill into aluminum bed tracks or clamps.
