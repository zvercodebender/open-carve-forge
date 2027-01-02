---
layout: home

hero:
  name: OpenCarveForge
  text: User Manual & CAM Reference
  tagline: Zero-install browser 2.5D CNC CAM for V-carving, prismatic hardwood inlays, 2D pocketing, profile cutouts, and 3D relief carving — outputting deterministic GRBL 1.1+ G-code for CNCjs.
  actions:
    - theme: brand
      text: Operation Mode Guides
      link: /guides/vcarve
    - theme: alt
      text: CAM Parameter Glossary
      link: /guides/parameters
    - theme: alt
      text: Operations, Layers & Tiling
      link: /guides/operations-and-contours

features:
  - title: Medial-Axis V-Carving & Cleanup
    details: Voronoi medial-axis depth math with object-angle spur pruning, depth-first multi-pass ping-pong, two-bit flat clearance roughing, and Invert / Raised Text plaques.
    link: /guides/vcarve
  - title: Prismatic V-Carve Inlays
    details: F-Engrave-style female pockets and mirrored proud male plugs with synchronized Inlay Depth, Glue Gap, Top Air Gap, and live cross-section diagram.
    link: /guides/inlay-female-pocket
  - title: 2D Pocketing, Rest Machining & Tabs
    details: Clipper2 concentric and serpentine pocket clearing, automatic small-bit rest machining, 3D helical G2/G3 entries, and draggable canvas holding tabs.
    link: /guides/pocket
  - title: 3D Relief Carving (PNG/TIFF & STL)
    details: Direct 16-bit grayscale heightmap and binary/ASCII STL rastering with tapered ball-nose collision dilation, Z-level roughing, and X/Y/45° finishing.
    link: /guides/relief
  - title: Multi-Op Templates, Flip & XY Tiling
    details: Combine multiple bits and layers per board, drill symmetric two-sided alignment dowel pins, and split oversized boards into indexed per-tile .nc files.
    link: /guides/operations-and-contours
  - title: Core CAM Parameter Glossary
    details: Deep-linkable plain-English definitions for Safe Z, Work Origin, Stepover %, Cleanup Direction, Glue Gap, Top Air Gap, Ramp Entry, and Holding Tabs.
    link: /guides/parameters
---

![OpenCarveForge 2D vector layout and 3D carved wood simulation workspace](./screenshots/workspace-split-inlay.png)

## Exporting `.nc`, `.ocf` & Template Files (Browser Save Dialogs)

OpenCarveForge runs 100% locally in your browser and uses the **File System Access API** when available, falling back seamlessly to standard browser downloads elsewhere:

- **Chrome, Edge, Brave & Chromium (Windows, Linux, macOS):** Over `https://` (GitHub Pages) or `http://localhost` / `127.0.0.1`, exporting `.nc` G-code, `.ocf` projects, `.ocf-template.json` templates, or Tool Library `.json` backups opens your **native OS Save File dialog** (`showSaveFilePicker`). Multi-file per-tool or per-tile `.nc` exports open a **native Folder Picker** (`showDirectoryPicker`) so every numbered file saves cleanly into one directory.
  - *LAN dev-server note:* Plain `http://<LAN-IP>` is not a browser secure context, so Chromium browsers also fall back to standard downloads when accessed over a raw LAN IP.
- **Firefox & Safari (Linux, Windows, macOS):** Neither browser implements `showSaveFilePicker` / `showDirectoryPicker`, so exports fall back to standard browser downloads (`<a download>`) into your default **Downloads** folder unless you enable download prompts in your browser settings:
  - **Firefox (Fedora/Linux, Windows, macOS):** Open **Settings → General → Files and Applications → Downloads** and check **"Always ask you where to save files."**
  - **Safari (macOS):** Open **Safari → Settings → General → File download location** and select **"Ask for each download."**
