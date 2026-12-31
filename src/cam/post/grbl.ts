import { tessellateArcSegment } from '../arcs';
import {
  CoolantMode,
  JobConfig,
  MOVE_ARC,
  MOVE_RAPID,
  OperationStep,
  PostProcessorConfig,
  ToolpathSegment,
  WorkOrigin,
} from '../types';

/**
 * Default GRBL 1.1+ post-processor settings (`mm/min` rapid rates, `0 s` spindle dwell, no coolant relay).
 */
export const DEFAULT_POST_PROCESSOR: Required<PostProcessorConfig> = {
  preamble: '',
  postamble: '',
  spindleDwellSec: 0,
  coolantMode: 'none',
  rapidRateXMmMin: 3000,
  rapidRateYMmMin: 3000,
  rapidRateZMmMin: 1000,
};

const VALID_COOLANT_MODES = new Set<CoolantMode>(['none', 'm7', 'm8', 'both']);

function getAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__
    ? __APP_VERSION__
    : 'v1.1.1-dev';
}

/**
 * Resolves an optional `PostProcessorConfig` into a validated, complete configuration
 * with positive per-axis rapid rates (`mm/min`) and non-negative dwell (`s`).
 * @param cfg Optional user post-processor overrides.
 * @returns Fully populated `Required<PostProcessorConfig>`.
 */
export function resolvePostProcessorConfig(
  cfg?: PostProcessorConfig
): Required<PostProcessorConfig> {
  const clampRate = (v: number | undefined, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
  const dwell =
    typeof cfg?.spindleDwellSec === 'number' &&
    Number.isFinite(cfg.spindleDwellSec) &&
    cfg.spindleDwellSec >= 0
      ? cfg.spindleDwellSec
      : DEFAULT_POST_PROCESSOR.spindleDwellSec;
  const coolantMode: CoolantMode =
    cfg?.coolantMode && VALID_COOLANT_MODES.has(cfg.coolantMode)
      ? cfg.coolantMode
      : DEFAULT_POST_PROCESSOR.coolantMode;

  return {
    preamble: typeof cfg?.preamble === 'string' ? cfg.preamble : '',
    postamble: typeof cfg?.postamble === 'string' ? cfg.postamble : '',
    spindleDwellSec: dwell,
    coolantMode,
    rapidRateXMmMin: clampRate(cfg?.rapidRateXMmMin, DEFAULT_POST_PROCESSOR.rapidRateXMmMin),
    rapidRateYMmMin: clampRate(cfg?.rapidRateYMmMin, DEFAULT_POST_PROCESSOR.rapidRateYMmMin),
    rapidRateZMmMin: clampRate(cfg?.rapidRateZMmMin, DEFAULT_POST_PROCESSOR.rapidRateZMmMin),
  };
}

const DEFAULT_MAX_COMMENT_LENGTH = 80;

/**
 * Sanitizes untrusted user/project metadata (such as tool names, step titles, or version strings)
 * before embedding it inside GRBL `; ...` or `(MSG, ...)` comments.
 * Strips line breaks (`\r`, `\n`), ASCII control characters, and GRBL comment delimiters
 * (`(`, `)`, `;`) so crafted `.ocf` or template metadata cannot break out of a comment and
 * inject raw motion or spindle G-code commands.
 * @param raw Untrusted metadata value.
 * @param fallback Fallback label when the sanitized string is empty (default `'Unnamed'`).
 * @param maxLength Maximum character length of the returned comment fragment (default `80`).
 * @returns Single-line, delimiter-free GRBL comment fragment.
 */
export function sanitizeGrblComment(
  raw: unknown,
  fallback = 'Unnamed',
  maxLength = DEFAULT_MAX_COMMENT_LENGTH
): string {
  const safeFallback =
    typeof fallback === 'string' && fallback.trim().length > 0 ? fallback.trim() : 'Unnamed';
  if (typeof raw !== 'string') return safeFallback;

  const limit =
    typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0
      ? Math.floor(maxLength)
      : DEFAULT_MAX_COMMENT_LENGTH;

  // Replace control chars (including \r, \n, \t) and GRBL comment/delimiter chars '(', ')', ';'
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x28 || code === 0x29 || code === 0x3b) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }

  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return safeFallback;
  return cleaned.length > limit ? cleaned.slice(0, limit).trimEnd() || safeFallback : cleaned;
}

/**
 * Counts non-empty custom G-code lines configured in a `PostProcessorConfig`'s
 * header `preamble` and footer `postamble`.
 * @param cfg Optional post-processor configuration.
 * @returns Non-empty line counts `{ preambleLines, postambleLines, totalLines }`.
 */
export function countCustomPostGcodeLines(cfg?: PostProcessorConfig): {
  preambleLines: number;
  postambleLines: number;
  totalLines: number;
} {
  const post = resolvePostProcessorConfig(cfg);
  const preambleLines = parseCustomLines(post.preamble).length;
  const postambleLines = parseCustomLines(post.postamble).length;
  return {
    preambleLines,
    postambleLines,
    totalLines: preambleLines + postambleLines,
  };
}

function parseCustomLines(block: string): string[] {
  if (!block) return [];
  return block
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function fmtDwellSec(seconds: number): string {
  const rounded = Math.round(seconds * 1000) / 1000;
  return String(rounded);
}

function appendSpindleStartAndCoolant(
  lines: string[],
  spindleRpm: number,
  post: Required<PostProcessorConfig>
): void {
  const safeRpm = Number.isFinite(spindleRpm) && spindleRpm > 0 ? Math.round(spindleRpm) : 0;
  lines.push(`M3 S${safeRpm}`);
  if (post.spindleDwellSec > 0) {
    lines.push(`G4 P${fmtDwellSec(post.spindleDwellSec)} ; Spindle spin-up dwell`);
  }
  if (post.coolantMode === 'm7' || post.coolantMode === 'both') {
    lines.push('M7 ; Mist coolant / aux relay on');
  }
  if (post.coolantMode === 'm8' || post.coolantMode === 'both') {
    lines.push('M8 ; Flood coolant / vacuum relay on');
  }
}

function appendSpindleAndCoolantStop(
  lines: string[],
  post: Required<PostProcessorConfig>,
  comment: string
): void {
  lines.push(`M5 ; ${comment}`);
  if (post.coolantMode !== 'none') {
    lines.push('M9 ; Coolant / vacuum relay off');
  }
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3) : '0.000';
}

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

/**
 * Returns the stock-space (X, Y) coordinates in mm of the selected work coordinate zero.
 * Emitted GRBL coordinates are shifted by `(x - offsetX, y - offsetY)`.
 */
export function getWorkOriginOffsetMm(
  stockWidthMm: number,
  stockHeightMm: number,
  origin: WorkOrigin = 'bottom_left'
): { offsetX: number; offsetY: number } {
  switch (origin) {
    case 'center':
      return { offsetX: stockWidthMm / 2, offsetY: stockHeightMm / 2 };
    case 'top_left':
      return { offsetX: 0, offsetY: stockHeightMm };
    case 'bottom_right':
      return { offsetX: stockWidthMm, offsetY: 0 };
    case 'top_right':
      return { offsetX: stockWidthMm, offsetY: stockHeightMm };
    case 'bottom_left':
    default:
      return { offsetX: 0, offsetY: 0 };
  }
}

interface MachineState {
  curX: number;
  curY: number;
  curZ: number;
  lastFeed: number;
}

function appendSegmentLines(
  job: JobConfig,
  segments: ToolpathSegment[],
  state: MachineState,
  lines: string[],
  offsetX: number,
  offsetY: number
): void {
  const safeZRounded = round3(job.safeZMm);

  for (const seg of segments) {
    // Quantize both start and end coordinates to the 0.001 mm G-code grid so consecutive
    // connected segments match `state.curX/Y/Z` identically and never trigger spurious
    // retract/rapid/plunge cycles from sub-micron floating-point rounding drift.
    const sx1 = round3(seg.x1 - offsetX);
    const sy1 = round3(seg.y1 - offsetY);
    const sz1 = round3(seg.z1);
    const sx2 = round3(seg.x2 - offsetX);
    const sy2 = round3(seg.y2 - offsetY);
    const sz2 = round3(seg.z2);

    const startLateralGap = Math.hypot(sx1 - state.curX, sy1 - state.curY) > 1e-4;
    const startZGap = Math.abs(sz1 - state.curZ) > 1e-4;

    if (startLateralGap || startZGap) {
      if (startLateralGap && state.curZ < safeZRounded - 1e-4) {
        lines.push(`G0 Z${fmt(safeZRounded)}`);
        state.curZ = safeZRounded;
      }
      if (startLateralGap) {
        lines.push(`G0 X${fmt(sx1)} Y${fmt(sy1)}`);
        state.curX = sx1;
        state.curY = sy1;
      }

      if (Math.abs(sz1 - state.curZ) > 1e-4) {
        if (sz1 < state.curZ) {
          const plunge = Math.round(job.tool.plungeRateMmMin);
          lines.push(`G1 Z${fmt(sz1)} F${plunge}`);
          state.lastFeed = plunge;
        } else {
          lines.push(`G0 Z${fmt(sz1)}`);
        }
        state.curZ = sz1;
      }
    }

    if (seg.type === MOVE_RAPID) {
      const lateralMove = Math.hypot(sx2 - state.curX, sy2 - state.curY) > 1e-4;
      const zMove = Math.abs(sz2 - state.curZ) > 1e-4;

      if (lateralMove && state.curZ < safeZRounded - 1e-4) {
        lines.push(`G0 Z${fmt(safeZRounded)}`);
        state.curZ = safeZRounded;
      }

      if (lateralMove && zMove) {
        lines.push(`G0 X${fmt(sx2)} Y${fmt(sy2)} Z${fmt(sz2)}`);
      } else if (lateralMove) {
        lines.push(`G0 X${fmt(sx2)} Y${fmt(sy2)}`);
      } else if (zMove) {
        lines.push(`G0 Z${fmt(sz2)}`);
      }
    } else if (
      seg.type === MOVE_ARC &&
      seg.cx !== undefined &&
      seg.cy !== undefined &&
      seg.clockwise !== undefined
    ) {
      const feed = Math.round(seg.feedRate);
      const feedToken = feed !== state.lastFeed ? ` F${feed}` : '';
      const rx1 = state.curX;
      const ry1 = state.curY;
      const rx2 = sx2;
      const ry2 = sy2;
      const rz2 = sz2;

      let scx = seg.cx - offsetX;
      let scy = seg.cy - offsetY;

      // Project center onto exact perpendicular bisector of rounded endpoints for GRBL Error-33 safety
      const chordDx = rx2 - rx1;
      const chordDy = ry2 - ry1;
      const chordLen = Math.hypot(chordDx, chordDy);
      if (chordLen > 1e-4) {
        const mx = 0.5 * (rx1 + rx2);
        const my = 0.5 * (ry1 + ry2);
        const nx = -chordDy / chordLen;
        const ny = chordDx / chordLen;
        const h = (scx - mx) * nx + (scy - my) * ny;
        scx = mx + h * nx;
        scy = my + h * ny;
      }

      const iVal = round3(scx - rx1);
      const jVal = round3(scy - ry1);
      const rStart = Math.hypot(iVal, jVal);
      const rEnd = Math.hypot(rx2 - (rx1 + iVal), ry2 - (ry1 + jVal));
      const radErr = Math.abs(rStart - rEnd);

      if (rStart >= 0.05 && radErr <= 0.004) {
        const gCode = seg.clockwise ? 'G2' : 'G3';
        lines.push(
          `${gCode} X${fmt(rx2)} Y${fmt(ry2)} Z${fmt(rz2)} I${fmt(iVal)} J${fmt(jVal)}${feedToken}`
        );
        state.lastFeed = feed;
      } else {
        // Degenerate or microscopic arc fallback -> smooth G1 chords
        const chords = tessellateArcSegment(seg, 0.05);
        for (const ch of chords) {
          const cx2 = round3(ch.x2 - offsetX);
          const cy2 = round3(ch.y2 - offsetY);
          const cz2 = round3(ch.z2);
          const ft = feed !== state.lastFeed ? ` F${feed}` : '';
          lines.push(`G1 X${fmt(cx2)} Y${fmt(cy2)} Z${fmt(cz2)}${ft}`);
          state.lastFeed = feed;
        }
      }
    } else {
      const feed = Math.round(seg.feedRate);
      const feedToken = feed !== state.lastFeed ? ` F${feed}` : '';
      const lateralMove = Math.hypot(sx2 - state.curX, sy2 - state.curY) > 1e-4;
      const zMove = Math.abs(sz2 - state.curZ) > 1e-4;
      if (lateralMove) {
        lines.push(`G1 X${fmt(sx2)} Y${fmt(sy2)} Z${fmt(sz2)}${feedToken}`);
        state.lastFeed = feed;
      } else if (zMove) {
        lines.push(`G1 Z${fmt(sz2)}${feedToken}`);
        state.lastFeed = feed;
      }
    }

    state.curX = sx2;
    state.curY = sy2;
    state.curZ = sz2;
  }
}

/**
 * Emits deterministic GRBL 1.1+ G-code compatible with CNCjs.
 * Guarantees safe Z retracts before any lateral rapid move, applies `job.origin`,
 * and honors `job.postProcessor` (preamble, postamble, `G4 P<sec>` spindle dwell, and `M7`/`M8`/`M9` coolant relays).
 * @param job Job configuration in millimeters (`mm`).
 * @param segments Ordered toolpath segments in stock coordinates (`mm`, `Z = 0.0` at top of stock).
 * @returns Complete GRBL 1.1+ `.nc` program string ending with `M2`.
 */
export function emitGrblGcode(job: JobConfig, segments: ToolpathSegment[]): string {
  const origin = job.origin ?? 'bottom_left';
  const post = resolvePostProcessorConfig(job.postProcessor);
  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    origin
  );

  const safeVersion = sanitizeGrblComment(getAppVersion(), 'v1.1.1-dev');
  const safeToolName = sanitizeGrblComment(job.tool.name, 'Tool');
  const lines: string[] = [
    `; Generated by OpenCarveForge ${safeVersion} (GRBL Post-Processor)`,
    `; Mode: ${job.mode} | Tool: ${safeToolName} | Origin: ${origin}`,
    'G21 ; Millimeters',
    'G90 ; Absolute positioning',
    'G17 ; XY plane',
    `G0 Z${fmt(job.safeZMm)}`,
  ];

  lines.push(...parseCustomLines(post.preamble));
  appendSpindleStartAndCoolant(lines, job.tool.spindleRpm, post);

  const state: MachineState = {
    curX: 0,
    curY: 0,
    curZ: round3(job.safeZMm),
    lastFeed: -1,
  };

  appendSegmentLines(job, segments, state, lines, offsetX, offsetY);

  const safeZRounded = round3(job.safeZMm);
  if (state.curZ < safeZRounded - 1e-4) {
    lines.push(`G0 Z${fmt(safeZRounded)}`);
  }
  appendSpindleAndCoolantStop(lines, post, 'Spindle stop');
  lines.push('G0 X0.000 Y0.000');
  lines.push(...parseCustomLines(post.postamble));
  lines.push('M2 ; Program end');

  return lines.join('\n') + '\n';
}

export interface SolvedOperationStep {
  step: OperationStep;
  job: JobConfig;
  segments: ToolpathSegment[];
}

/**
 * Emits a combined GRBL 1.1+ G-code file for an ordered multi-operation stack,
 * inserting safe Z retracts, `M5`, optional `M9`, `(MSG, Change tool to ...)`, `M0` pause,
 * and `M3` + optional `G4 P<sec>` / `M7` / `M8` blocks whenever the active tool changes between steps.
 * @param baseJob Base job configuration in millimeters (`mm`) including `origin` and `postProcessor`.
 * @param solvedSteps Ordered solved operation steps.
 * @returns Combined GRBL 1.1+ `.nc` program string ending with `M2`.
 */
export function emitMultiStepGrblGcode(
  baseJob: JobConfig,
  solvedSteps: SolvedOperationStep[]
): string {
  if (solvedSteps.length === 0) {
    return emitGrblGcode(baseJob, []);
  }
  if (solvedSteps.length === 1) {
    return emitGrblGcode(solvedSteps[0].job, solvedSteps[0].segments);
  }

  const origin = baseJob.origin ?? 'bottom_left';
  const post = resolvePostProcessorConfig(baseJob.postProcessor);
  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    baseJob.stockWidthMm,
    baseJob.stockHeightMm,
    origin
  );

  const safeVersion = sanitizeGrblComment(getAppVersion(), 'v1.1.1-dev');
  const lines: string[] = [
    `; Generated by OpenCarveForge ${safeVersion} (GRBL Multi-Operation Post-Processor)`,
    `; Operations: ${solvedSteps.length} | Origin: ${origin}`,
    'G21 ; Millimeters',
    'G90 ; Absolute positioning',
    'G17 ; XY plane',
    `G0 Z${fmt(baseJob.safeZMm)}`,
  ];

  lines.push(...parseCustomLines(post.preamble));

  const state: MachineState = {
    curX: 0,
    curY: 0,
    curZ: round3(baseJob.safeZMm),
    lastFeed: -1,
  };

  let activeToolId: string | null = null;

  solvedSteps.forEach(({ step, job, segments }, idx) => {
    const safeZ = round3(Math.max(baseJob.safeZMm, job.safeZMm));

    if (idx === 0) {
      appendSpindleStartAndCoolant(lines, job.tool.spindleRpm, post);
      activeToolId = job.tool.id;
    } else if (job.tool.id !== activeToolId) {
      if (state.curZ < safeZ - 1e-4) {
        lines.push(`G0 Z${fmt(safeZ)}`);
        state.curZ = safeZ;
      }
      appendSpindleAndCoolantStop(lines, post, 'Spindle stop for tool change');
      lines.push('G0 X0.000 Y0.000');
      state.curX = 0;
      state.curY = 0;
      const safeToolName = sanitizeGrblComment(job.tool.name, 'Tool');
      lines.push(`(MSG, Change tool to ${safeToolName})`);
      lines.push('M0 ; Pause for manual tool change');
      lines.push(`G0 Z${fmt(safeZ)}`);
      appendSpindleStartAndCoolant(lines, job.tool.spindleRpm, post);
      state.curZ = safeZ;
      state.lastFeed = -1;
      activeToolId = job.tool.id;
    } else if (state.curZ < safeZ - 1e-4) {
      lines.push(`G0 Z${fmt(safeZ)}`);
      state.curZ = safeZ;
    }

    const safeStepName = sanitizeGrblComment(step.name, `Step ${idx + 1}`);
    const safeStepToolName = sanitizeGrblComment(job.tool.name, 'Tool');
    lines.push(`; Step ${idx + 1}: ${safeStepName} | Mode: ${step.mode} | Tool: ${safeStepToolName}`);
    appendSegmentLines(job, segments, state, lines, offsetX, offsetY);
  });

  if (state.curZ < baseJob.safeZMm - 1e-4) {
    lines.push(`G0 Z${fmt(baseJob.safeZMm)}`);
  }
  appendSpindleAndCoolantStop(lines, post, 'Spindle stop');
  lines.push('G0 X0.000 Y0.000');
  lines.push(...parseCustomLines(post.postamble));
  lines.push('M2 ; Program end');

  return lines.join('\n') + '\n';
}
