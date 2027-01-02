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
      text: Workspace, 3D Playback & Export
      link: /guides/workspace-and-export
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
    details: F-Engrave-style female pockets and mirrored proud male plugs with exact wall-mating allowances, full two-bit perimeter & interior pocket cleanup, and live cross-section diagram.
    link: /guides/inlay-female-pocket
  - title: 2D Pocketing, Rest Machining & Tabs
    details: Clipper2 concentric and serpentine pocket clearing, automatic small-bit rest machining, 3D helical G2/G3 entries, and draggable canvas holding tabs.
    link: /guides/pocket
  - title: 3D Relief Carving (PNG/TIFF & STL)
    details: Direct 16-bit grayscale heightmap and binary/ASCII STL rastering with tapered ball-nose collision dilation, Z-level roughing, and X/Y/45° finishing.
    link: /guides/relief
  - title: Workspace, 3D Playback & G-Code Inspector
    details: Work-Origin rulers & smart guides, Quick-Start Example Projects, Bright/Dark workshop themes, multi-bit color & carved wood isolation, live bit-swap playback, virtualized G-code inspector, and Pre-Flight safety checks.
    link: /guides/workspace-and-export
  - title: Multi-Op Templates, Flip & XY Tiling
    details: Combine multiple bits and layers per board, inspect multi-bit jobs by tool, drill symmetric two-sided alignment dowel pins, and split oversized boards into indexed per-tile .nc files.
    link: /guides/operations-and-contours
  - title: Core CAM Parameter Glossary
    details: Deep-linkable plain-English definitions for Safe Z, Work Origin, Stepover %, Cleanup Direction, Glue Gap, Top Air Gap, Ramp Entry, and Holding Tabs.
    link: /guides/parameters
  - title: Persistent Custom Tool Library
    details: Keep per-project tool edits across bit switches, save custom browser-wide defaults with one-click factory Reset, and export/import portable Tool Library .json backups.
    link: /guides/workspace-and-export#6-grbl-post-processor-customization-file-export
---

![OpenCarveForge 2D vector layout and 3D carved wood simulation workspace](./screenshots/workspace-split-inlay.png)

## Exporting `.nc`, `.ocf` & Template Files (Browser Save Dialogs)

OpenCarveForge runs 100% locally in your browser with zero cloud uploads. When you export GRBL `.nc` G-code, `.ocf` project files, `.ocf-template.json` templates, or Tool Library `.json` backups (`src/utils/fileDialog.ts`), OpenCarveForge automatically selects the best file-saving mechanism supported by your browser and connection context.

### How the File System Access API Is Used

1. **Single-File Exports (`showSaveFilePicker`):** When exporting one `.nc` file, saving a `.ocf` project, or exporting a template/tool library JSON, OpenCarveForge checks whether `window.showSaveFilePicker` is available.
   - If supported, it opens your **native OS Save File dialog** pre-populated with a sanitized filename and file-type filter, writes the file directly through a `FileSystemWritableFileStream`, and exits cleanly if you click **Cancel** (`AbortError`).
   - If unavailable (or blocked by an unsupported origin), OpenCarveForge falls back to a standard browser `<a download>` download.
2. **Multi-File Exports (`showDirectoryPicker`):** When exporting multiple numbered `.nc` files at once (for example, `01-…nc`, `02-…nc` in **`Separate .nc`** mode or tiled `R1C1` / `R1C2` files), OpenCarveForge checks for `window.showDirectoryPicker`.
   - If supported, it opens a **native OS Folder Picker** (`mode: 'readwrite'`) so you pick one destination folder once and every numbered `.nc` file is written into it cleanly.
   - If unavailable, OpenCarveForge automatically triggers sequential standard `<a download>` downloads (one per `.nc` file).
3. **Secure-Context Requirement (`https://` or `localhost`):** Browsers only expose the File System Access API in a **secure context** — meaning `https://` (such as the hosted GitHub Pages app) or `http://localhost` / `http://127.0.0.1`. If you access a local dev server over plain `http://<LAN-IP>`, even Chromium browsers hide `showSaveFilePicker` / `showDirectoryPicker` and fall back to standard downloads.

| Browser & Origin | Single-File Export (`.nc`, `.ocf`, `.json`) | Multi-File Export (`Separate .nc` / Tiling) |
| --- | --- | --- |
| **Chrome, Edge, Brave, Chromium** (`https://` or `localhost`) | Native OS **Save File** dialog (`showSaveFilePicker`) | Native OS **Folder Picker** (`showDirectoryPicker`) — all files saved into one chosen folder |
| **Chrome, Edge, Brave, Chromium** (plain `http://<LAN-IP>`) | Standard browser download (`<a download>`) | Sequential per-file browser downloads |
| **Firefox** (Linux/Fedora, Windows, macOS) | Standard browser download (`<a download>`) | Sequential per-file browser downloads *(or save individual steps from the list)* |
| **Safari** (macOS) | Standard browser download (`<a download>`) | Sequential per-file browser downloads *(or save individual steps from the list)* |

### Enabling Save Location Prompts in Firefox & Safari

Because Firefox and Safari do not implement the File System Access API, standard downloads save immediately to your browser's default **Downloads** folder unless you enable download location prompts:

#### Firefox (Fedora / Linux, Windows, and macOS)
1. Click the **menu button** (`☰`) in the top-right corner and open **Settings** (or navigate directly to `about:preferences`).
2. In the **General** tab, scroll down to **Files and Applications → Downloads**.
3. Select **"Always ask you where to save files."**
4. The next time you click **Export GRBL (.nc)** or **Save `.ocf`**, Firefox will open your OS Save File dialog so you can choose any folder (such as a USB drive or CNCjs job folder) and rename the file before saving.
   - *Multi-file tip:* When exporting multiple `Separate .nc` files in Firefox with prompts enabled, Firefox prompts once per file — or you can click individual step download buttons in the **`Separate Per-Tool Files (.nc)`** list one at a time.

#### Safari (macOS)
1. In the top macOS menu bar, click **Safari → Settings…** (or press `Cmd + ,`).
2. Open the **General** tab.
3. Next to **File download location**, change the dropdown from `Downloads` to **"Ask for each download."**
4. *(Optional for multi-file `.nc` exports)* Open **Settings → Websites → Downloads** and ensure `zvercodebender.github.io` (or `localhost`) is set to **Allow** so Safari does not block multiple `.nc` files downloaded in sequence.
