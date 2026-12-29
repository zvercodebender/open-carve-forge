import { arcSweepRad } from '../cam/arcs';

export type GCodeFilterKind = 'all' | 'M0' | 'M3' | 'G0';

export type GCodeLineCategory =
  | 'comment'
  | 'pause'
  | 'spindle'
  | 'rapid'
  | 'feed'
  | 'arc'
  | 'other';

export interface GCodeHighlightMove {
  /** 1-based line number in the active `.nc` file. */
  lineNumber: number;
  /** Trimmed G-code text on that line. */
  text: string;
  /** Semantic move type for styling and HUD badges. */
  kind: 'rapid' | 'feed' | 'arc' | 'command';
  /** Motion start point in stock coordinates (`mm`, `Z = 0.0` at top-of-stock). */
  x1: number;
  y1: number;
  z1: number;
  /** Motion end point in stock coordinates (`mm`, `Z = 0.0` at top-of-stock). */
  x2: number;
  y2: number;
  z2: number;
  /** Optional flat `[x, y, z, ...]` tessellated curve points for `G2`/`G3` arc highlights (`mm`). */
  arcPoints?: number[];
}

export interface GCodeDocumentIndex {
  /** All lines of the `.nc` program (0-based array). */
  lines: string[];
  /** Per-line visual syntax category (`lines.length` entries). */
  categories: GCodeLineCategory[];
  /** 0-based line indices matching `M0` tool-change pause commands. */
  m0Indices: number[];
  /** 0-based line indices matching `M3` spindle-start commands. */
  m3Indices: number[];
  /** 0-based line indices matching `G0` rapid-positioning commands. */
  g0Indices: number[];
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  offsetY: number;
  totalHeight: number;
}

/**
 * Strips inline `; ...` and `(...)` comments from a single GRBL G-code line and returns
 * the uppercase executable command portion.
 */
export function stripGcodeComments(rawLine: string): string {
  const semiIdx = rawLine.indexOf(';');
  const beforeSemi = semiIdx >= 0 ? rawLine.slice(0, semiIdx) : rawLine;
  return beforeSemi.replace(/\([^)]*\)/g, '').trim().toUpperCase();
}

/**
 * Classifies a single GRBL line for dark-workshop syntax coloring and quick-jump filtering.
 */
export function classifyGcodeLine(rawLine: string): GCodeLineCategory {
  const code = stripGcodeComments(rawLine);
  if (!code) return 'comment';
  if (/\bM0(?:0)?\b/.test(code)) return 'pause';
  if (/\bM0?[35789]\b/.test(code)) return 'spindle';
  if (/\bG0?0\b/.test(code)) return 'rapid';
  if (/\bG0?[23]\b/.test(code)) return 'arc';
  if (/\bG0?1\b/.test(code)) return 'feed';
  return 'other';
}

/**
 * Indexes a full `.nc` GRBL program in a single O(N) pass for instant virtualized rendering
 * and `M0` / `M3` / `G0` quick-jump filtering even on 50,000+ line 3D relief files.
 */
export function indexGcodeDocument(gcode: string): GCodeDocumentIndex {
  const normalized = gcode ? gcode.replace(/\r\n/g, '\n') : '';
  const lines = normalized.length > 0 ? normalized.split('\n') : [];
  // Drop trailing empty line caused by final `\n` so line count matches visible lines
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const categories: GCodeLineCategory[] = new Array(lines.length);
  const m0Indices: number[] = [];
  const m3Indices: number[] = [];
  const g0Indices: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const code = stripGcodeComments(lines[i]);
    const cat = classifyGcodeLine(lines[i]);
    categories[i] = cat;
    if (!code) continue;
    if (/\bM0(?:0)?\b/.test(code)) m0Indices.push(i);
    if (/\bM0?3\b/.test(code)) m3Indices.push(i);
    if (/\bG0?0\b/.test(code)) g0Indices.push(i);
  }

  return { lines, categories, m0Indices, m3Indices, g0Indices };
}

/**
 * Returns the list of 0-based line indices visible under the active quick-jump filter.
 */
export function getFilteredLineIndices(
  doc: GCodeDocumentIndex,
  filter: GCodeFilterKind
): number[] | null {
  switch (filter) {
    case 'M0':
      return doc.m0Indices;
    case 'M3':
      return doc.m3Indices;
    case 'G0':
      return doc.g0Indices;
    case 'all':
    default:
      return null;
  }
}

/**
 * Computes the visible row slice for a fixed-height virtualized G-code viewport.
 */
export function computeVirtualWindow(
  totalRows: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = 20,
  overscan = 8
): VirtualWindow {
  const safeTotal = Math.max(0, Math.floor(totalRows));
  const safeRowH = Math.max(1, rowHeight);
  const totalHeight = safeTotal * safeRowH;
  if (safeTotal === 0) {
    return { startIndex: 0, endIndex: 0, offsetY: 0, totalHeight: 0 };
  }

  const clampedScroll = Math.max(0, Math.min(scrollTop, Math.max(0, totalHeight - viewportHeight)));
  const rawStart = Math.floor(clampedScroll / safeRowH);
  const visibleCount = Math.ceil(Math.max(safeRowH, viewportHeight) / safeRowH);
  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(safeTotal, rawStart + visibleCount + overscan);

  return {
    startIndex,
    endIndex,
    offsetY: startIndex * safeRowH,
    totalHeight,
  };
}

/**
 * Parses an optional per-tile board index header emitted by OpenCarveForge XY tiling
 * (`; Tile R1C2 ... — Index board X=300.0mm, Y=0.0mm`) so per-tile G-code highlights
 * map back to the exact stock-space location in `Viewport3D`.
 */
export function parseTileOriginHeader(firstLine: string | undefined): {
  isPerTile: boolean;
  tileOffsetX: number;
  tileOffsetY: number;
} {
  if (!firstLine) return { isPerTile: false, tileOffsetX: 0, tileOffsetY: 0 };
  const match = firstLine.match(/Index board X=(-?\d+(?:\.\d+)?)mm,\s*Y=(-?\d+(?:\.\d+)?)mm/i);
  if (!match) return { isPerTile: false, tileOffsetX: 0, tileOffsetY: 0 };
  const tileOffsetX = Number.parseFloat(match[1]);
  const tileOffsetY = Number.parseFloat(match[2]);
  if (!Number.isFinite(tileOffsetX) || !Number.isFinite(tileOffsetY)) {
    return { isPerTile: false, tileOffsetX: 0, tileOffsetY: 0 };
  }
  return { isPerTile: true, tileOffsetX, tileOffsetY };
}

function parseWord(code: string, letter: string): number | undefined {
  const re = new RegExp(`\\b${letter}(-?\\d+(?:\\.\\d+)?)`);
  const m = code.match(re);
  if (!m) return undefined;
  const v = Number.parseFloat(m[1]);
  return Number.isFinite(v) ? v : undefined;
}

/**
 * Walks modal GRBL motion state from line 0 through `targetLineIndex` (0-based) and
 * returns the exact stock-space 3D move (`mm`, `Z = 0.0` at top-of-stock) executed by
 * `lines[targetLineIndex]`, ready to highlight in `Viewport3D`.
 *
 * @param lines Split `.nc` program lines (0-based).
 * @param targetLineIndex 0-based line index clicked by the user.
 * @param originOffsetX Stock-space X of work zero (`mm`, from `getWorkOriginOffsetMm`).
 * @param originOffsetY Stock-space Y of work zero (`mm`, from `getWorkOriginOffsetMm`).
 * @param safeZMm Safe retract height in millimeters (`mm`) used as initial modal Z.
 * @returns `GCodeHighlightMove` in stock coordinates (`mm`), or `null` if out of bounds.
 */
export function resolveGcodeLineMove(
  lines: ReadonlyArray<string>,
  targetLineIndex: number,
  originOffsetX: number,
  originOffsetY: number,
  safeZMm: number
): GCodeHighlightMove | null {
  if (targetLineIndex < 0 || targetLineIndex >= lines.length) return null;

  const tileInfo = parseTileOriginHeader(lines[0]);
  const shiftX = tileInfo.isPerTile ? tileInfo.tileOffsetX : originOffsetX;
  const shiftY = tileInfo.isPerTile ? tileInfo.tileOffsetY : originOffsetY;

  let modalMotion: 'G0' | 'G1' | 'G2' | 'G3' = 'G0';
  let curX = 0;
  let curY = 0;
  let curZ = Number.isFinite(safeZMm) ? safeZMm : 5.0;

  for (let i = 0; i <= targetLineIndex; i++) {
    const rawLine = lines[i];
    const code = stripGcodeComments(rawLine);

    if (code) {
      if (/\bG0?0\b/.test(code)) modalMotion = 'G0';
      else if (/\bG0?1\b/.test(code)) modalMotion = 'G1';
      else if (/\bG0?2\b/.test(code)) modalMotion = 'G2';
      else if (/\bG0?3\b/.test(code)) modalMotion = 'G3';
    }

    const xWord = code ? parseWord(code, 'X') : undefined;
    const yWord = code ? parseWord(code, 'Y') : undefined;
    const zWord = code ? parseWord(code, 'Z') : undefined;
    const iWord = code ? parseWord(code, 'I') : undefined;
    const jWord = code ? parseWord(code, 'J') : undefined;

    const nextX = xWord ?? curX;
    const nextY = yWord ?? curY;
    const nextZ = zWord ?? curZ;
    const hasCoords = xWord !== undefined || yWord !== undefined || zWord !== undefined;

    if (i === targetLineIndex) {
      const sx1 = curX + shiftX;
      const sy1 = curY + shiftY;
      const sz1 = curZ;
      const sx2 = nextX + shiftX;
      const sy2 = nextY + shiftY;
      const sz2 = nextZ;

      if (!hasCoords) {
        return {
          lineNumber: i + 1,
          text: rawLine.trim(),
          kind: 'command',
          x1: sx1,
          y1: sy1,
          z1: sz1,
          x2: sx1,
          y2: sy1,
          z2: sz1,
        };
      }

      if (
        (modalMotion === 'G2' || modalMotion === 'G3') &&
        (iWord !== undefined || jWord !== undefined)
      ) {
        const cx = sx1 + (iWord ?? 0);
        const cy = sy1 + (jWord ?? 0);
        const r = Math.hypot(sx1 - cx, sy1 - cy);
        const arcPoints: number[] = [];
        if (r > 1e-4) {
          const clockwise = modalMotion === 'G2';
          const sweep = arcSweepRad(sx1, sy1, sx2, sy2, cx, cy, clockwise);
          const startAng = Math.atan2(sy1 - cy, sx1 - cx);
          const steps = Math.max(8, Math.min(64, Math.ceil((Math.abs(sweep) * r) / 0.5)));
          for (let s = 0; s <= steps; s++) {
            const frac = s / steps;
            const ang = startAng + sweep * frac;
            arcPoints.push(
              cx + r * Math.cos(ang),
              cy + r * Math.sin(ang),
              sz1 + (sz2 - sz1) * frac
            );
          }
        }
        return {
          lineNumber: i + 1,
          text: rawLine.trim(),
          kind: 'arc',
          x1: sx1,
          y1: sy1,
          z1: sz1,
          x2: sx2,
          y2: sy2,
          z2: sz2,
          arcPoints: arcPoints.length >= 6 ? arcPoints : undefined,
        };
      }

      return {
        lineNumber: i + 1,
        text: rawLine.trim(),
        kind: modalMotion === 'G0' ? 'rapid' : 'feed',
        x1: sx1,
        y1: sy1,
        z1: sz1,
        x2: sx2,
        y2: sy2,
        z2: sz2,
      };
    }

    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }

  return null;
}
