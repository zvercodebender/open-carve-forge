---
name: docs-screenshots
description: Capture and refresh standardized 1440x900 workspace screenshots in docs/screenshots/ and public/og-preview.png whenever UI panels, canvas tools, or 3D viewport visuals change.
---

# Documentation & Social Preview Screenshot Skill

Run this workflow whenever UI layout, sidebar panels, 2D canvas interactions, 3D viewport styling, or interactive diagrams change enough that existing documentation images are outdated:

## 1. Launch the Local App
- Start a local Vite dev or preview server (e.g., `npm run dev -- --port 5173`) and wait until it is reachable.
- Use the `browser` subagent at a consistent desktop viewport of **1440 × 900** (dark theme) so every screenshot has uniform framing, crisp typography, and readable sidebar controls.
- Wait for the Web Worker to finish computing toolpaths and 3D carved wood previews before capturing—never capture a blank canvas, loading spinner, or error banner.

## 2. Canonical Screenshot Catalog
Keep filenames stable so links across `README.md` and `docs/guides/*` stay valid:

| File | What to Stage | Referenced In |
| :--- | :--- | :--- |
| `docs/screenshots/workspace-split-inlay.png` | Split 2D/3D workspace showing a prismatic V-carve inlay with toolpaths and carved stock preview (also used as social preview hero image) | `README.md`, `docs/guides/inlay-female-pocket.md`, `public/og-preview.png` |
| `docs/screenshots/inlay-cross-section.png` | Interactive 2D Inlay Mating Cross-Section Diagram (showing female pocket, flipped male plug, glue gap, top air gap, and fit slider) | `README.md`, `docs/guides/inlay-female-pocket.md`, `docs/guides/inlay-male-plug.md` |
| `docs/screenshots/profile-holding-tabs.png` | 2D Profile cutout mode with interactive holding tabs visible on the 2D canvas and/or 3D toolpath preview | `README.md`, `docs/guides/profile.md` |
| `docs/screenshots/text-vcarve-3d.png` | TTF Text Engraving (`OPEN CARVE FORGE` or clean sample text) with medial-axis V-carve 3D preview | `README.md`, `docs/guides/vcarve.md` |
| `docs/screenshots/operations-multi-op-stack.png` | Operations & Contour Assignments panel showing a multi-operation stack with per-op contour/layer assignments | `README.md`, `docs/guides/operations-and-contours.md` |
| `docs/screenshots/operations-single-contour-subset.png` | Single-operation contour subset selection highlighted on the 2D canvas and Operations panel | `README.md`, `docs/guides/operations-and-contours.md` |

## 3. Synchronize Social Preview Asset
Whenever `docs/screenshots/workspace-split-inlay.png` is refreshed, copy it to `public/og-preview.png` so Open Graph / Twitter Cards (`index.html`) stay current:

```bash
cp docs/screenshots/workspace-split-inlay.png public/og-preview.png
```

## 4. Visual & Build Verification
- Inspect every updated PNG with `read_file` to verify there is no clipped text, overlapping modal, or missing 3D render.
- Verify all Markdown image links in `README.md` and `docs/guides/*.md` resolve to existing files in `docs/screenshots/`.
- Stop the temporary local dev/preview server cleanly.
- Run `npm run build` and confirm `dist/og-preview.png` matches the updated hero image.
