# How-To Guide: 3D Relief Carving

**Operation Mode:** `relief`  
**Solver:** `src/cam/solvers/relief.ts`  
**Input Required:** 3D heightmap (`16-bit PNG/TIFF` via `src/cam/importers/heightmap.ts`, or `STL Mesh` via `StlHeightmapLoader.tsx`)  
**Recommended Bit:** `0.5mm Tapered Ball Nose` for finishing (+ `1/4" (6.35mm) Upcut End Mill` for optional Z-level roughing)

---

## Overview & When to Use

**3D Relief Carving** machines full sculptural 3D surfaces from either a **16-bit/32-bit grayscale heightmap** (`.png`, `.tif`, `.tiff`) or an uploaded **`.stl` 3D mesh**:

- **Zero 8-Bit Quantization:** The direct binary PNG/TIFF decoder reads all **65,536 Z levels** in 16-bit grayscale (and IEEE float32 TIFFs) directly inside the Web Worker without touching a lossy 8-bit browser canvas.
- **True 3D Tool Collision Dilation:** Before emitting a single move, `applyToolCollisionEnvelope()` dilates the heightmap using your bit's exact spherical tip radius AND conical taper wall angle ($\alpha = \theta / 2$), guaranteeing the tapered flutes NEVER gouge steep relief walls!
- **Optional Z-Level Roughing + Serpentine Finishing:** Removes bulk waste safely with a flat end mill (leaving **Allowance** stock on top of the relief), then sweeps the tapered ball nose smoothly across the surface in `Raster X`, `Raster Y`, or `Raster 45°` with `0.002 mm` collinear Z simplification to keep `.nc` files compact.

**Best for:** 3D carved wildlife scenes, architectural plaques, topographical terrain maps (DEM TIFFs), medallions, bowls, and sculptural bas-reliefs.

---

## Step-by-Step How-To

1. **Load a 3D Heightmap or STL Mesh:**
   - Under **3D Relief Input**:
     - Click **`16-bit PNG/TIFF`** to upload a grayscale PNG (16-bit or 8-bit) or TIFF (16-bit uint / 32-bit float; Uncompressed, LZW, Deflate, or PackBits).
       - Adjust **Relief Depth**, **Max Grid (px)** (`256` balanced, `384–512` ultra-fine), **Invert Z (Black = High)**, or **Auto-Stretch Z Range**, then click **Apply Heightmap to 3D Relief**.
     - **OR** click **`STL Mesh`** to rasterize a binary/ASCII `.stl` model directly into a top-down orthographic Z-depth heightmap.
   - Loading either automatically switches **Operation Mode** to **`3D Relief Carving`**.
2. **Set Stock & Machine Parameters:**
   - Confirm board **Width**, **Height**, **Thick**, **Safe Z**, **Max Depth** (clamps deepest possible Z plunge), and **Work Origin**.
   - *(Notice: 2D-only controls like Layers, Target Contours, G2/G3 Arcs, and Helical Entry are automatically hidden while in Relief mode.)*
3. **Select Finishing Tool:**
   - Under **Tool Geometry & Feeds**, select **`0.5mm Tapered Ball Nose`** (recommended).
   - Set **Stepover (%)** to **`8–12%`** of tip diameter for smooth, sand-free finishing passes (lower = smoother finish, longer runtime).
4. **Configure 3D Relief Strategy:**
   - Choose **Raster Direction**:
     - `Raster X` — cuts along the wood grain (best default when grain runs left-to-right; minimizes tear-out).
     - `Raster Y` — cuts vertically along Y (use when wood grain runs front-to-back).
     - `Raster 45°` — diagonal passes across both axes (great for circular medallions or cross-grain stability).
   - Enable **Include Roughing** for reliefs deeper than `3–4 mm` in hardwood:
     - Pick **`1/4" (6.35mm) Upcut End Mill`** as **Roughing Bit**.
     - Set **Allowance** (`0.5–1.0 mm`) to leave a protective skin of material for the fine ball nose to finish cleanly.
5. **Preview & Export:**
   - Orbit the **3D Preview** (`Carved Wood`) to inspect surface smoothness, relief orientation, and depth.
   - Click **Export GRBL (.nc)**.

---

## Complete Parameter Reference

### Stock & Machine

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Width / Height / Thick** | `stockWidthMm`, `stockHeightMm`, `stockThicknessMm` | `mm` | `100 × 100 × 19 mm` | Board dimensions; uploaded heightmaps and STLs are scaled proportionally to fit within the stock minus margin. |
| **Safe Z** | `safeZMm` | `mm` | `5.0 mm` | Clearance height above `Z = 0.0` before every lateral rapid. |
| **Max Depth** | `maxCutDepthMm` | `mm` | `6.0 mm` | Hard depth floor clamping both roughing and finishing toolpaths (`Z >= -Max Depth`). |
| **Work Origin (X0, Y0)** | `origin` | enum | `center` | Work coordinate zero location on the stock. |

### 16-Bit Heightmap Loader Panel (`16-bit PNG/TIFF`)

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Relief Depth** | `options.reliefDepthMm` → `grid.minZMm` | `mm` | `job.maxCutDepthMm` | Physical Z span mapped from pixel intensity `0.0` (`-Relief Depth`) to `1.0` (`Z = 0.0`). |
| **Max Grid (px)** | `options.maxResolution` | pixels | `256` (`128`–`512`) | Maximum heightfield grid resolution along the longest axis. Oversized images are downsampled with float64 area-averaging to preserve 16-bit smoothness. |
| **Invert Z (Black = High)** | `options.invert` | boolean | `false` | By default white (`1.0`) is high (`Z = 0.0`) and black (`0.0`) is deep (`-Relief Depth`). Check to invert heightmaps where darker shades represent raised peaks. |
| **Auto-Stretch Z Range** | `options.normalizeRange` | boolean | `false` (auto for unbounded float32 TIFFs) | Stretches the image's observed `[min, max]` grayscale values across the full `[0, 1]` relief depth when source heightmaps don't use the full 0–65535 dynamic range. |

### Tool Geometry & Feeds (Finishing Bit)

| UI Label | Internal Field | Unit | Default (`0.5mm TBN`) | What It Does |
| --- | --- | --- | --- | --- |
| **Bit Type** | `tool.type` | enum | `tapered_ballnose` | Enables spherical tip + conical taper wall collision dilation (`computeToolTipOffsetMm`). |
| **Diameter** | `tool.diameterMm` | `mm` | `6.35 mm` | Upper shank/flute diameter (limits maximum collision kernel radius). |
| **Angle (°)** | `tool.angleDeg` | `deg` | `10°` | Included taper cone angle of the tapered ball nose (e.g., `5.2°` side angle ≈ `10.4°` included). Prevents side flutes from gouging steep relief cliffs! |
| **Tip Dia** | `tool.tipDiameterMm` | `mm` | `0.5 mm` | Ball nose tip diameter ($2 r_{\text{tip}}$). Controls both collision spherical radius and finishing raster stepover! |
| **Stepdown** | `tool.stepdownMm` | `mm` | `3.0 mm` | Used when finishing bit also roughs (when `Include Roughing` uses no separate roughing tool). |
| **Stepover (%)** | `tool.stepoverRatio` | `%` | `10%` | Distance between adjacent finishing raster lines as a fraction of **Tip Dia** (`stepover = max(0.05, tipDiameterMm * stepoverRatio)`). At `0.5 mm` tip & `10%`, lines are `0.05 mm` apart — ultra-smooth! |
| **Feed / Plunge / RPM** | `feedRateMmMin`, `plungeRateMmMin`, `spindleRpm` | `mm/min`, `RPM` | `2000 / 600 / 18000` | Serpentine raster feed rate, plunge rate, and spindle RPM. |

### Mode-Specific Parameters (3D Relief Strategy)

| UI Label | Internal Field | Unit | Default | What It Does |
| --- | --- | --- | --- | --- |
| **Raster Direction** | `relief.strategy` | `'raster_x' \| 'raster_y' \| 'raster_45'` | `'raster_x'` | Controls serpentine finishing scan direction (`X` horizontal, `Y` vertical, or `45°` diagonal). |
| **Include Roughing** | `relief.includeRoughing` | boolean | `true` | Runs progressive Z-level roughing passes before finishing to remove heavy bulk material safely. |
| **Roughing Bit** | `relief.roughingTool` | `ToolBit` | `1/4" Upcut End Mill` | Flat end mill / surfacing bit used for Z-level roughing passes (dilated by its flat cylindrical envelope so it never touches the finished relief surface). |
| **Allowance** | `relief.roughingAllowanceMm` | `mm` | `0.5 mm` | Vertical stock skin left above the relief surface during roughing so the tapered ball nose takes a uniform, light finishing cut. |

---

## Shop & Hardwood Tips

- **Always run a roughing pass on deep reliefs (`> 4 mm`):** Fine `0.5 mm` tapered ball-nose bits have delicate tips and should only take light finishing cuts (`0.5–1.0 mm` stock skin), never full-depth slotting!
- **Align Raster Direction with the wood grain:** Running `Raster X` parallel to the grain leaves noticeably less fuzzing and requires minimal hand sanding.
- **Prefer 16-bit PNG or 16/32-bit TIFF over 8-bit JPG/PNG:** On a `10 mm` deep carving, an 8-bit image has `0.04 mm` vertical stair steps visible in raking light, whereas a 16-bit heightmap has `0.00015 mm` resolution — silky smooth straight off the CNC!
