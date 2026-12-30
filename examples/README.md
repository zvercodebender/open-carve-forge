# OpenCarveForge Starter Example Projects (`.ocf`)

These self-contained `.ocf` project files showcase every major OpenCarveForge machining mode. You can either:

1. **Load them in 1 click inside the app** using the **Examples** button in the top workspace toolbar or sidebar project bar, **or**
2. **Download any `.ocf` file** below and open it locally via **Open `.ocf`**.

| File | Mode | Stock (`mm`) | Recommended Tooling | Highlights |
| --- | --- | --- | --- | --- |
| [`prismatic-inlay.ocf`](./prismatic-inlay.ocf) | Prismatic V-Carve Inlay (`inlay_female_pocket`) | `100 × 100 × 19` | `60° V-Bit` + `1/16"` Flat Clearance End Mill | Interactive Inlay Cross-Section Diagram, `0.5 mm` glue gap, `1.0 mm` top air gap, two-bit concentric cleanup |
| [`raised-text-plaque.ocf`](./raised-text-plaque.ocf) | V-Carve · Invert / Raised Text (`vcarve`) | `180 × 80 × 19` | `60° V-Bit` + `1/4"` Flat Clearance End Mill | One-click Invert / Raised Text (`"FORGE"`), preserved interior letter holes (`O`, `R`), Linear X clearing |
| [`profile-with-tabs.ocf`](./profile-with-tabs.ocf) | 2D Profile Cutout (`profile`) | `100 × 100 × 12` | `1/4"` Upcut End Mill | `76 × 76 mm` rounded coaster + `Ø 32 mm` center cutout (inner-before-outer), 4 pre-placed `8 × 2 mm` holding tabs |
| [`cxf-stick-engraving.ocf`](./cxf-stick-engraving.ocf) | Single-Line Stick Engraving (`vcarve`) | `120 × 55 × 10` | `30° V-Bit` (`0.8 mm` depth) | Open centerline strokes (`"WORKSHOP / CNC 01"`) using built-in Hershey Simplex stick font + chamfered border |
| [`relief-medallion.ocf`](./relief-medallion.ocf) | 3D Relief Carving (`relief`) | `100 × 100 × 19` | `0.5 mm` Tapered Ball Nose + `1/4"` Roughing Bit | Lossless `96 × 96` Base64 `Float32Array` heightmap (`-6.0 mm` to `0.0 mm`) with Z-level roughing + `Raster X` finishing |

> All internal `.ocf` geometry is stored in **millimeters (`mm`)** with `Z = 0.0` at top-of-stock and automatically converts to inches (`in`) when the UI unit toggle is switched. Every file in this folder is continuously validated by `tests/example-projects.test.ts` through `parseProjectFromJson()` and `computeJob()`.
