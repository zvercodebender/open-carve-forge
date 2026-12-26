---
name: cam-security-review
description: Audit client-side file parsers, .ocf JSON deserialization, GRBL G-code comment/preamble sanitization, DOM/XSS hygiene, and supply-chain safety for OpenCarveForge.
---

# Client-Side CAM Security & Machine Safety Review Skill

OpenCarveForge is a 100% browser-only application with no backend or auth layer, so security focuses on **untrusted local file ingestion**, **physical CNC G-code integrity**, **browser XSS/DOM hygiene**, and **dependency safety**. Run this audit whenever modifying file importers (`src/cam/importers/*`), project/template deserialization (`src/cam/project.ts`, `src/cam/templates.ts`), the GRBL post-processor (`src/cam/post/grbl.ts`), file dialogs (`src/utils/fileDialog.ts`), or `package.json`:

## 1. Untrusted File Parser Hardening (`src/cam/importers/*`)
Every imported `.svg`, `.dxf`, `.stl`, `.cxf`, `.ttf`/`.otf`/`.woff`, `.png`, `.jpg`, or `.tif`/`.tiff` must be treated as untrusted input:
- **Decompression & Memory Bounds (`inflate.ts`, `heightmap.ts`, `bitmap.ts`):** Cap decoded image dimensions, pixel counts, and `GrowableBuffer` expansion so malformed/crafted zlib, LZW, or PackBits streams cannot trigger memory-exhaustion (zip-bomb) crashes in the Web Worker.
- **Recursion & Entity Caps (`svg.ts`, `dxf.ts`):** Bound nesting depth for SVG `<g>` transform groups and DXF `BLOCKS`/`INSERT` references (preventing cyclic block references or stack overflow).
- **Safe Numeric Parsing:** Reject or clamp `NaN`, `Infinity`, `-Infinity`, and negative/zero scale factors before geometry enters `clipper2-ts`, `d3-delaunay`, or heightmap buffers.
- **Pure-TS Parsing Only:** Never parse untrusted SVG/XML by injecting markup into `document.createElement` / `innerHTML` or `DOMParser` with script execution; keep all importers pure TypeScript inside `src/cam/importers/`.

## 2. `.ocf` Project & Template Deserialization (`src/cam/project.ts`, `src/cam/templates.ts`)
- **Schema & Finite-Number Validation:** Validate all numeric fields with `Number.isFinite(...)` and clamp ranges (depths, feeds, stepovers, tool angles, dwell seconds, rapid speeds) in `parseProjectFromObject()` and template importers so corrupted `.ocf` files can never emit `NaN` or extreme coordinates into G-code.
- **Prototype Pollution Prevention:** Never blindly `Object.assign` or recursively merge untrusted keys (`__proto__`, `constructor`, `prototype`) onto live store objects; construct clean allowlisted snapshots.
- **Base64 Heightmap Bounds:** Verify `dataBase64` decoded byte length matches `width * height * 4` and dimensions stay within safe upper bounds before allocating `Float32Array`.

## 3. GRBL G-Code Injection & Physical CNC Safety (`src/cam/post/grbl.ts`)
- **Comment Sanitization:** Strip or replace `(`, `)`, `;`, `\r`, and `\n` from any user-controlled metadata embedded inside GRBL comments (`(...)` or `(MSG, ...)`) — including project names, operation titles, tool names, and layer names — so a crafted name can never break out of a comment and inject raw motion or spindle commands (e.g., `M3`, `G0 Z-50`).
- **Explicit Postamble/Preamble Transparency:** Custom `PostProcessorConfig.preamble` and `postamble` lines are intentionally user-authored G-code; trim/normalize line endings cleanly, keep them visible in the UI & G-code inspector, and never silently execute hidden commands when loading an untrusted `.ocf` without showing them in the Post-Processor panel.
- **Zero Non-Finite Coordinates:** Confirm every numeric formatter (`fmt`, `round3`) guards `Number.isFinite(n)` so `NaN` / `Infinity` can never reach `.nc` output.

## 4. DOM, XSS & Filename Hygiene (`src/App.tsx`, `src/components/*`, `src/utils/fileDialog.ts`)
- **No Raw HTML Injection:** Maintain zero occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or `new Function` across `src/`.
- **Download Filename Sanitization:** Sanitize project names and step titles before constructing suggested `.ocf` or `.nc` filenames (strip path separators `/`, `\`, `..`, control characters, and reserved filesystem characters).
- **Offline / Zero-CDN Integrity:** Do not load executable scripts or fonts from untrusted third-party CDNs at runtime; bundle dependencies through Vite so the GitHub Pages app remains self-contained.

## 5. Supply-Chain & Verification Gate
- Run `npm audit --omit=dev` (and review dev advisories) whenever adding or upgrading packages in `package.json`.
- Verify zero raw HTML sinks and run the full test/build gate:
  ```bash
  npm run typecheck && npm test && npm run build
  ```
