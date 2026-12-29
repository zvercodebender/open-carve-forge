import { arcSweepRad } from '../cam/arcs';
import { MultiToolOutputMode, PerStepToolpathFile } from '../cam/types';

export type InspectorStepFile = Omit<PerStepToolpathFile, 'segments'>;

export interface InspectorTab {
  id: string;
  label: string;
  sublabel?: string;
  filename: string;
  gcode: string;
}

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

export interface GCodeModalState {
  modalMotion: 'G0' | 'G1' | 'G2' | 'G3';
  curX: number;
  curY: number;
  curZ: number;
  isInches: boolean;
  isIncremental: boolean;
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
  /**
   * Periodic modal-state snapshots recorded every `checkpointStride` lines so clicking
   * or arrow-stepping deep inside 50,000+ line 3D relief `.nc` files resolves in O(1) time.
   */
  checkpointStride: number;
  checkpoints: GCodeModalState[];
  /** Default `safeZMm` used to seed `checkpoints[0]` (invalidated automatically if caller passes a different `safeZMm`). */
  checkpointSafeZMm: number;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  offsetY: number;
  totalHeight: number;
}

const CHECKPOINT_STRIDE = 512;
const MM_PER_INCH = 25.4;

// Precompiled word tokenizer & comment strippers (zero per-line RegExp allocations)
const RE_PAREN_COMMENT = /\([^)]*\)/g;
const RE_UNCLOSED_PAREN = /\([^)]*$/;
const RE_WORD = /([A-Z])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/g;

interface ParsedGcodeLine {
  hasWords: boolean;
  motion?: 'G0' | 'G1' | 'G2' | 'G3';
  isM0: boolean;
  isM3: boolean;
  isSpindleOrCoolant: boolean;
  setUnits?: 'mm' | 'in';
  setDistanceMode?: 'abs' | 'inc';
  x?: number;
  y?: number;
  z?: number;
  i?: number;
  j?: number;
}

/**
 * Strips inline `; ...`, `(...)`, and unclosed `(...` comments plus `%` program delimiters
 * from a single GRBL G-code line and returns the uppercase executable command portion.
 */
export function stripGcodeComments(rawLine: string): string {
  const semiIdx = rawLine.indexOf(';');
  const beforeSemi = semiIdx >= 0 ? rawLine.slice(0, semiIdx) : rawLine;
  const cleaned = beforeSemi
    .replace(RE_PAREN_COMMENT, ' ')
    .replace(RE_UNCLOSED_PAREN, '')
    .trim()
    .toUpperCase();
  if (!cleaned || cleaned === '%') return '';
  return cleaned;
}

/**
 * Tokenizes a single GRBL G-code line into numeric words (`G`, `M`, `X`, `Y`, `Z`, `I`, `J`),
 * supporting both spaced (`G1 X10 Y20`) and compact (`G1X10Y20`) GRBL formatting, `N` line
 * numbers, leading-dot decimals (`X.5`), and gracefully ignoring malformed/unsupported words.
 */
function parseGcodeWords(rawLine: string): ParsedGcodeLine {
  const result: ParsedGcodeLine = {
    hasWords: false,
    isM0: false,
    isM3: false,
    isSpindleOrCoolant: false,
  };
  const code = stripGcodeComments(rawLine);
  if (!code) return result;

  RE_WORD.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RE_WORD.exec(code)) !== null) {
    const letter = match[1];
    const value = Number.parseFloat(match[2]);
    if (!Number.isFinite(value)) continue;
    // Reject malformed trailing-word characters directly attached to a number like `X12..3`
    const nextChar = code[RE_WORD.lastIndex];
    if (nextChar === '.') continue;

    if (letter === 'N') continue; // Line number prefix (e.g. N100)
    result.hasWords = true;

    switch (letter) {
      case 'G': {
        const gCode = Math.round(value * 10) / 10;
        if (gCode === 0) result.motion = 'G0';
        else if (gCode === 1) result.motion = 'G1';
        else if (gCode === 2) result.motion = 'G2';
        else if (gCode === 3) result.motion = 'G3';
        else if (gCode === 20) result.setUnits = 'in';
        else if (gCode === 21) result.setUnits = 'mm';
        else if (gCode === 90) result.setDistanceMode = 'abs';
        else if (gCode === 91) result.setDistanceMode = 'inc';
        break;
      }
      case 'M': {
        const mCode = Math.round(value);
        if (mCode === 0) result.isM0 = true;
        else if (mCode === 3) {
          result.isM3 = true;
          result.isSpindleOrCoolant = true;
        } else if (mCode === 4 || mCode === 5 || mCode === 7 || mCode === 8 || mCode === 9) {
          result.isSpindleOrCoolant = true;
        }
        break;
      }
      case 'X':
        result.x = value;
        break;
      case 'Y':
        result.y = value;
        break;
      case 'Z':
        result.z = value;
        break;
      case 'I':
        result.i = value;
        break;
      case 'J':
        result.j = value;
        break;
    }
  }

  return result;
}

function classifyParsedLine(parsed: ParsedGcodeLine): GCodeLineCategory {
  if (!parsed.hasWords) return 'comment';
  if (parsed.isM0) return 'pause';
  if (parsed.isSpindleOrCoolant) return 'spindle';
  if (parsed.motion === 'G0') return 'rapid';
  if (parsed.motion === 'G2' || parsed.motion === 'G3') return 'arc';
  if (parsed.motion === 'G1') return 'feed';
  return 'other';
}

/**
 * Classifies a single GRBL line for dark-workshop syntax coloring and quick-jump filtering.
 */
export function classifyGcodeLine(rawLine: string): GCodeLineCategory {
  return classifyParsedLine(parseGcodeWords(rawLine));
}

function advanceModalState(state: GCodeModalState, parsed: ParsedGcodeLine): void {
  if (parsed.setUnits === 'in') state.isInches = true;
  else if (parsed.setUnits === 'mm') state.isInches = false;

  if (parsed.setDistanceMode === 'inc') state.isIncremental = true;
  else if (parsed.setDistanceMode === 'abs') state.isIncremental = false;

  if (parsed.motion) {
    state.modalMotion = parsed.motion;
  }

  const unitScale = state.isInches ? MM_PER_INCH : 1;
  if (parsed.x !== undefined) {
    const val = parsed.x * unitScale;
    state.curX = state.isIncremental ? state.curX + val : val;
  }
  if (parsed.y !== undefined) {
    const val = parsed.y * unitScale;
    state.curY = state.isIncremental ? state.curY + val : val;
  }
  if (parsed.z !== undefined) {
    const val = parsed.z * unitScale;
    state.curZ = state.isIncremental ? state.curZ + val : val;
  }
}

/**
 * Indexes a full `.nc` GRBL program in a single O(N) pass for instant virtualized rendering,
 * `M0` / `M3` / `G0` quick-jump filtering, and O(1)-amortized modal-state checkpoints on
 * 50,000+ line 3D relief files.
 *
 * @param gcode Raw GRBL `.nc` program text.
 * @param safeZMm Safe retract height (`mm`, default `5.0`) used to seed initial modal Z checkpoints.
 */
export function indexGcodeDocument(gcode: string, safeZMm = 5.0): GCodeDocumentIndex {
  const normalized = gcode ? gcode.replace(/\r\n/g, '\n') : '';
  const lines = normalized.length > 0 ? normalized.split('\n') : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const categories: GCodeLineCategory[] = new Array(lines.length);
  const m0Indices: number[] = [];
  const m3Indices: number[] = [];
  const g0Indices: number[] = [];
  const checkpoints: GCodeModalState[] = [];
  const initSafeZ = Number.isFinite(safeZMm) ? safeZMm : 5.0;

  const state: GCodeModalState = {
    modalMotion: 'G0',
    curX: 0,
    curY: 0,
    curZ: initSafeZ,
    isInches: false,
    isIncremental: false,
  };

  for (let i = 0; i < lines.length; i++) {
    if (i % CHECKPOINT_STRIDE === 0) {
      checkpoints.push({ ...state });
    }
    const parsed = parseGcodeWords(lines[i]);
    categories[i] = classifyParsedLine(parsed);
    if (parsed.isM0) m0Indices.push(i);
    if (parsed.isM3) m3Indices.push(i);
    if (parsed.motion === 'G0') g0Indices.push(i);
    advanceModalState(state, parsed);
  }

  return {
    lines,
    categories,
    m0Indices,
    m3Indices,
    g0Indices,
    checkpointStride: CHECKPOINT_STRIDE,
    checkpoints,
    checkpointSafeZMm: initSafeZ,
  };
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
 * Binary-searches a strictly sorted index array (`m0Indices`, `m3Indices`, `g0Indices`)
 * in O(log N) time to avoid linear scans on large files.
 */
export function findIndexInSorted(sorted: ReadonlyArray<number>, target: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = sorted[mid];
    if (v === target) return mid;
    if (v < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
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

/**
 * Walks modal GRBL motion state to `targetLineIndex` (0-based) and returns the exact
 * stock-space 3D move (`mm`, `Z = 0.0` at top-of-stock) executed by `lines[targetLineIndex]`.
 *
 * When `docIndex` is provided, seeks directly to the nearest cached checkpoint
 * (`<= 512` lines walked) for O(1) responsiveness on 50,000+ line 3D relief `.nc` files.
 *
 * @param lines Split `.nc` program lines (0-based).
 * @param targetLineIndex 0-based line index clicked by the user.
 * @param originOffsetX Stock-space X of work zero (`mm`, from `getWorkOriginOffsetMm`).
 * @param originOffsetY Stock-space Y of work zero (`mm`, from `getWorkOriginOffsetMm`).
 * @param safeZMm Safe retract height in millimeters (`mm`) used as initial modal Z.
 * @param docIndex Optional precomputed `GCodeDocumentIndex` with modal-state checkpoints.
 * @returns `GCodeHighlightMove` in stock coordinates (`mm`), or `null` if out of bounds.
 */
export function resolveGcodeLineMove(
  lines: ReadonlyArray<string>,
  targetLineIndex: number,
  originOffsetX: number,
  originOffsetY: number,
  safeZMm: number,
  docIndex?: GCodeDocumentIndex
): GCodeHighlightMove | null {
  if (targetLineIndex < 0 || targetLineIndex >= lines.length) return null;

  const tileInfo = parseTileOriginHeader(lines[0]);
  const shiftX = tileInfo.isPerTile ? tileInfo.tileOffsetX : originOffsetX;
  const shiftY = tileInfo.isPerTile ? tileInfo.tileOffsetY : originOffsetY;
  const initSafeZ = Number.isFinite(safeZMm) ? safeZMm : 5.0;

  let startLine = 0;
  let state: GCodeModalState = {
    modalMotion: 'G0',
    curX: 0,
    curY: 0,
    curZ: initSafeZ,
    isInches: false,
    isIncremental: false,
  };

  if (
    docIndex &&
    docIndex.checkpoints.length > 0 &&
    docIndex.checkpointStride > 0 &&
    Math.abs(docIndex.checkpointSafeZMm - initSafeZ) < 1e-6
  ) {
    const cpIdx = Math.min(
      docIndex.checkpoints.length - 1,
      Math.floor(targetLineIndex / docIndex.checkpointStride)
    );
    startLine = cpIdx * docIndex.checkpointStride;
    state = { ...docIndex.checkpoints[cpIdx] };
  }

  for (let i = startLine; i <= targetLineIndex; i++) {
    const rawLine = lines[i];
    const parsed = parseGcodeWords(rawLine);

    if (i < targetLineIndex) {
      advanceModalState(state, parsed);
      continue;
    }

    // Apply modal unit/distance/motion words before evaluating target line endpoints
    if (parsed.setUnits === 'in') state.isInches = true;
    else if (parsed.setUnits === 'mm') state.isInches = false;
    if (parsed.setDistanceMode === 'inc') state.isIncremental = true;
    else if (parsed.setDistanceMode === 'abs') state.isIncremental = false;
    if (parsed.motion) state.modalMotion = parsed.motion;

    const unitScale = state.isInches ? MM_PER_INCH : 1;
    const hasCoords =
      parsed.x !== undefined || parsed.y !== undefined || parsed.z !== undefined;

    const nextX =
      parsed.x !== undefined
        ? state.isIncremental
          ? state.curX + parsed.x * unitScale
          : parsed.x * unitScale
        : state.curX;
    const nextY =
      parsed.y !== undefined
        ? state.isIncremental
          ? state.curY + parsed.y * unitScale
          : parsed.y * unitScale
        : state.curY;
    const nextZ =
      parsed.z !== undefined
        ? state.isIncremental
          ? state.curZ + parsed.z * unitScale
          : parsed.z * unitScale
        : state.curZ;

    const sx1 = state.curX + shiftX;
    const sy1 = state.curY + shiftY;
    const sz1 = state.curZ;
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
      (state.modalMotion === 'G2' || state.modalMotion === 'G3') &&
      (parsed.i !== undefined || parsed.j !== undefined)
    ) {
      const iMm = (parsed.i ?? 0) * unitScale;
      const jMm = (parsed.j ?? 0) * unitScale;
      const cx = sx1 + iMm;
      const cy = sy1 + jMm;
      const r1 = Math.hypot(sx1 - cx, sy1 - cy);
      const r2 = Math.hypot(sx2 - cx, sy2 - cy);

      if (Number.isFinite(r1) && Number.isFinite(r2) && r1 > 1e-4 && r2 > 1e-4) {
        const clockwise = state.modalMotion === 'G2';
        const sweep = arcSweepRad(sx1, sy1, sx2, sy2, cx, cy, clockwise);
        const startAng = Math.atan2(sy1 - cy, sx1 - cx);
        const avgR = 0.5 * (r1 + r2);
        const arcLen = Math.abs(sweep) * avgR;
        const steps = Math.max(12, Math.min(128, Math.ceil(arcLen / 0.25)));
        const arcPoints: number[] = [];

        for (let s = 0; s <= steps; s++) {
          if (s === 0) {
            arcPoints.push(sx1, sy1, sz1);
          } else if (s === steps) {
            arcPoints.push(sx2, sy2, sz2);
          } else {
            const frac = s / steps;
            const ang = startAng + sweep * frac;
            const r = r1 + (r2 - r1) * frac;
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
          arcPoints,
        };
      }
      // Degenerate zero-radius G2/G3 arc (I0 J0) -> safe linear fallback without NaN
      return {
        lineNumber: i + 1,
        text: rawLine.trim(),
        kind: 'feed',
        x1: sx1,
        y1: sy1,
        z1: sz1,
        x2: sx2,
        y2: sy2,
        z2: sz2,
      };
    }

    return {
      lineNumber: i + 1,
      text: rawLine.trim(),
      kind: state.modalMotion === 'G0' ? 'rapid' : 'feed',
      x1: sx1,
      y1: sy1,
      z1: sz1,
      x2: sx2,
      y2: sy2,
      z2: sz2,
    };
  }

  return null;
}

/**
 * Builds the ordered tab list for `GCodeInspectorPanel` from combined G-code and per-step / per-tile
 * `.nc` files. Defaults an omitted `multiToolOutputMode` (e.g., from legacy `.ocf` or IndexedDB
 * snapshots) to `'combined'` to match `computeJob()`, and disambiguates duplicate or empty `stepId`s
 * so every tab carries a unique stable key.
 */
export function buildInspectorTabs(
  combinedGcode: string,
  stepFiles: InspectorStepFile[],
  multiToolOutputMode?: MultiToolOutputMode
): InspectorTab[] {
  if (stepFiles.length === 0) {
    return [
      {
        id: 'single',
        label: 'Program (.nc)',
        filename: 'toolpath.nc',
        gcode: combinedGcode,
      },
    ];
  }

  const resolvedMode: MultiToolOutputMode =
    multiToolOutputMode === 'separate' ? 'separate' : 'combined';
  const list: InspectorTab[] = [];
  const usedIds = new Set<string>();

  const hasDistinctCombined =
    resolvedMode === 'combined' &&
    combinedGcode.length > 0 &&
    combinedGcode !== stepFiles[0]?.gcode;

  if (hasDistinctCombined) {
    usedIds.add('combined');
    list.push({
      id: 'combined',
      label: 'Combined (M0)',
      sublabel: `${stepFiles.length} steps`,
      filename: 'combined.nc',
      gcode: combinedGcode,
    });
  }

  stepFiles.forEach((sf, idx) => {
    const baseId = sf.stepId?.trim() || `step-${idx}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix++}`;
    }
    usedIds.add(id);

    list.push({
      id,
      label: `${String(idx + 1).padStart(2, '0')} · ${sf.stepName || `Step ${idx + 1}`}`,
      sublabel: sf.toolName,
      filename: sf.filename || `step-${idx + 1}.nc`,
      gcode: sf.gcode,
    });
  });

  return list;
}
