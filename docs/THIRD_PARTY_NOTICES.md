# Third-Party Notices & Attributions

This project incorporates open-source libraries and builds upon established 2.5D CNC geometry concepts. All third-party components remain subject to their respective copyrights and license terms.

---

## Core Runtime Dependencies

### 1. `clipper2-ts` (and Angus Johnson's Clipper2)
- **Purpose:** 2D polygon offsetting, boolean difference/union operations, island pocketing, and rest-machining region calculations.
- **License:** Boost Software License 1.0 (BSL-1.0)
- **Upstream Projects:**
  - `clipper2-ts`: https://github.com/ErikVullings/clipper2-ts
  - Clipper2 (Angus Johnson): https://github.com/AngusJohnson/Clipper2
- **Notice:** Permission is granted under the Boost Software License 1.0 to use, copy, modify, distribute, and sell software incorporating Clipper2 without requiring derivative works to adopt a copyleft license, provided the copyright and permission notices remain intact in source distributions.

### 2. `d3-delaunay` (and Mapbox `delaunator`)
- **Purpose:** Fast 2D Delaunay triangulation and Voronoi diagram construction used for medial-axis V-carving skeleton extraction.
- **License:** ISC License
- **Copyright:** Copyright (c) 2018–2024 Observable, Inc. / Mapbox
- **Upstream Project:** https://github.com/d3/d3-delaunay

### 3. `Three.js` (`three`, `@react-three/fiber`, `@react-three/drei`)
- **Purpose:** WebGL 3D stock visualization, toolpath preview rendering (`LineSegments`), and orthographic Z-depth rasterization of STL relief meshes.
- **License:** MIT License
- **Copyright:** Copyright (c) 2010–2026 Three.js Authors; Copyright (c) Poimandres contributors
- **Upstream Project:** https://github.com/mrdoob/three.js

### 4. `opentype.js`
- **Purpose:** TrueType (`.ttf`) and OpenType (`.otf`) glyph outline extraction for vector text V-carving and pocketing.
- **License:** MIT License
- **Copyright:** Copyright (c) 2020 Frederik De Bleser
- **Upstream Project:** https://github.com/opentypejs/opentype.js

### 5. `React`, `Zustand`, and `Lucide Icons`
- **Purpose:** Browser UI components, application state management, and vector iconography.
- **Licenses:** MIT License (`react`, `zustand`) and ISC License (`lucide-react`).

---

## Algorithmic Inspiration & Attribution

### Scorch Works' F-Engrave
- **Upstream Project:** https://www.scorchworks.com/Fengrave/fengrave.html
- **Upstream License:** GNU General Public License, Version 3 (GPLv3)
- **Attribution Note:** The prismatic V-carve inlay workflow (pairing a female V-carve pocket with a mirrored male plug offset by glue-gap and top air-gap allowances) and variable-depth V-carving workflows in this project were inspired by Scorch Works' F-Engrave.
  - *If this repository is distributed under the MIT License, all TypeScript solvers in `src/cam/` were implemented independently from standard trigonometric and Voronoi geometry principles without copying F-Engrave source code.*
  - *If this repository is distributed under GPLv3, any ported logic complies with the terms of the GNU General Public License v3.*

---

## Trademark Disclaimer

This project is an independent open-source software tool and is **not** affiliated with, endorsed by, or sponsored by Vectric Ltd. (`VCarve`, `Aspire`, `Cut2D`), Scorch Works, or any commercial CAM vendor. All product and brand names remain the property of their respective owners.