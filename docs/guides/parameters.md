# CAM Parameter Glossary & Reference

Concise plain-English definitions, safe hardwood defaults, and coordinate conventions for OpenCarveForge's core CNC CAM parameters. All internal solver math runs in **millimeters (`mm`)** with **`Z = 0.0` at top-of-stock** (`Z < 0` cuts into wood, `Z > 0` is safe air clearance); when you switch the UI toggle to **`in`**, values convert automatically in the browser UI.

---

### Safe Z

- **Internal field:** `safeZMm` (`mm`, default `5.0 mm` / `0.197 in`)
- **What it controls:** Clearance height above top-of-stock (`Z = 0.0`) that the bit must retract to before **every** lateral `G0` rapid move across the board.
- **How OpenCarveForge uses it:** Whenever the bit finishes one disconnected contour or letter and moves to another, it retracts vertically to `Z = Safe Z`, rapids laterally in `XY`, rapids vertically down to `+0.5 mm` above stock (two-stage rapid plunge), then switches to controlled plunge feed (`G1 F<plunge>`).
- **Shop tip:** Keep `Safe Z` high enough to clear any protruding hold-down clamps or screws on your work area (`5–10 mm` with low-profile clamps, or `2.5–3 mm` with tape-and-CA hold-down to save vertical travel time).

---

### Work Origin

- **Internal field:** `origin` (`'bottom_left' | 'center' | 'top_left' | 'bottom_right' | 'top_right'`, default `'center'`)
- **What it controls:** Which physical point on your stock corresponds to **`(X0, Y0)`** in your exported GRBL `.nc` G-code and CNCjs workspace.
- **How OpenCarveForge uses it:** All emitted G-code coordinates are shifted by `(x - offsetX, y - offsetY)` relative to the selected corner or stock center. Both the 2D canvas and 3D viewport show the red/green `(X0, Y0)` origin gizmo directly on the board.
- **Shop tip:** Use **`Center`** for decorative plaques and V-carved signs (easy to find by drawing diagonal pencil lines across the board), and **`Bottom-Left`** when indexing against a fixed fence, two-sided dowel jig, or XY tiled board.

---

### Stepover

- **Internal field:** `tool.stepoverRatio` (`%` of bit diameter; typical defaults: `12–15%` for V-bits, `35–40%` for end mills, `10%` for tapered ball-nose, `65%` for surfacing bits)
- **What it controls:** Lateral spacing between adjacent clearing rings, scanlines, or 3D relief raster lines (`stepoverMm = diameterMm × stepoverRatio`).
- **How OpenCarveForge uses it:**
  - **2D Pockets & Flat V-Carve Floors:** Controls concentric ring spacing and `Linear X` / `Linear Y` / `Crosshatch` scanline pitch. Keep `<= 45%` for end mills so sharp interior corners never leave unmachined ridges.
  - **3D Relief Finishing:** Smaller stepovers (`8–12%` of tip diameter on a `0.5 mm` tapered ball nose) yield smoother sculpted curves at longer runtimes.
- **Shop tip:** If pocket bottoms show faint tooling ridges, drop **Stepover %** to `30–35%` or switch **Cleanup Direction** to `Linear X` aligned with the wood grain.

---

### Cleanup Direction

- **Internal field:** `cleanupDirection` (`'concentric' | 'linear_x' | 'linear_y' | 'crosshatch'`, default `'concentric'`)
- **What it controls:** Toolpath pattern used to clear flat-bottom interiors during V-Carve and Prismatic Inlay jobs (both for optional **Flat-Bottom Clearance Bits** and single-bit V-carve floors).
- **Available patterns:**
  - **Concentric:** Inward offset rings following the shape outline (alternating `outer → inner` and `inner → outer` depth-first across Z passes).
  - **Linear X:** Serpentine horizontal passes aligned along the X-axis (ideal for cutting parallel to horizontal wood grain to minimize fuzz).
  - **Linear Y:** Serpentine vertical passes aligned along the Y-axis (for vertically grained boards).
  - **Crosshatch (X + Y):** Horizontal passes followed by perpendicular vertical passes + perimeter cleanup for ultra-crisp flat bottoms.
- **See also:** [V-Carve Guide](/guides/vcarve#complete-parameter-reference) and [Female Inlay Guide](/guides/inlay-female-pocket#complete-parameter-reference).

---

### Glue Gap

- **Internal field:** `inlay.glueGapMm` (`mm`, default `0.5 mm` / `0.020 in`)
- **What it controls:** Vertical clearance reserved beneath the seated male inlay plug inside the female pocket (`mateDepth = inlayDepthMm - glueGapMm`).
- **Why it matters:** Without a glue gap, wood glue hydraulic pressure and bottom fuzz prevent the tapered V-walls from seating tightly together, leaving visible seam gaps on the finished face.
- **Shop tip:** `0.5–1.0 mm` works reliably for `4–6 mm` deep hardwood cutting-board inlays. Keep the exact same **Glue Gap** and **V-bit angle** across both the [Female Pocket](/guides/inlay-female-pocket) and [Male Plug](/guides/inlay-male-plug) files (OpenCarveForge keeps them synchronized automatically).

---

### Top Air Gap

- **Internal field:** `inlay.topAirGapMm` (`mm`, default `1.0 mm` / `0.039 in`)
- **What it controls:** Extra proud height left on the male plug above the base board surface after seating (`maleTotalDepth = mateDepth + topAirGapMm`).
- **Why it matters:** Guarantees the male plug backing board stays slightly off the base board surface during clamping so all clamping pressure drives the angled V-walls tight — and gives safe blade clearance for bandsaw resawing or flush-trimming/planing.
- **Shop tip:** Use `1.0–1.5 mm` when planing/sanding off the backing, or `2.0–3.0 mm` if resawing the backing off cleanly on a bandsaw. See the live cross-section diagram in [Male Plug Guide](/guides/inlay-male-plug).

---

### Ramp Entry

- **Internal field:** `helicalEntry` (boolean, default `true` in `pocket` and `profile` modes)
- **What it controls:** Smooth sloped or 3D helical (`G2`/`G3`) entry into solid hardwood instead of plunging straight down vertically.
- **How OpenCarveForge uses it:**
  - Circular pockets and tab-free circular holes enter via a continuous `<= 5°` 3D helical spiral (`G2`/`G3`) followed by a flat cleanup circle at pass depth.
  - Non-circular pockets and profiles ramp smoothly along the first perimeter edge at `min(feedRate, plungeRate)`.
  - V-carve and inlay rapid transitions use two-stage vertical approaches (`G0` to `Z = +0.5 mm`, then controlled `G1 F<plunge>`).
- **Shop tip:** Leaving **Helical Entry** enabled dramatically reduces bit chatter, burning, and router collet deflection in dense hardwoods like walnut, maple, and oak. See [2D Pocket Guide](/guides/pocket#complete-parameter-reference) and [2D Profile Guide](/guides/profile#complete-parameter-reference).

---

### Holding Tabs

- **Internal field:** `profileTabs` (`tabCount`, `tabWidthMm`, `tabHeightMm`, `manualTabs[]`, active in `profile` mode)
- **What it controls:** Small uncut wood bridges left at the bottom of a through-profile cutout so the finished part cannot break loose and collide with the spinning bit on the final pass.
- **Key dimensions:**
  - **Width (`tabWidthMm`, default `8.0 mm`):** Bridge length along the perimeter (includes smooth trapezoidal ramp-up/down transitions). Because the end mill removes half its diameter on each side of the ramp, size `Width >= tool.diameterMm + 2 mm`.
  - **Height (`tabHeightMm`, default `2.0 mm`):** Uncut bridge thickness measured upward from `-Max Depth`.
  - **Manual Canvas Tabs (`manualTabs`):** Drag, add, or remove exact tab positions directly on the 2D canvas — they automatically follow contours when moved, scaled, rotated, or mirrored (including bottom-side two-sided flip jobs!).
- **Shop tip:** Place tabs on straight edges rather than tight corners or decorative curves so they flush-trim cleanly in seconds. See [2D Profile Guide](/guides/profile#mode-specific-parameters-holding-tabs).
