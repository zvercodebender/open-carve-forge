import { tessellateArcSegment } from '../arcs';
import {
  JobConfig,
  MOVE_ARC,
  MOVE_RAPID,
  OperationStep,
  ToolpathSegment,
  WorkOrigin,
} from '../types';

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
  for (const seg of segments) {
    const sx1 = seg.x1 - offsetX;
    const sy1 = seg.y1 - offsetY;
    const sx2 = seg.x2 - offsetX;
    const sy2 = seg.y2 - offsetY;

    const needsStartMove =
      Math.hypot(sx1 - state.curX, sy1 - state.curY) > 1e-4 ||
      Math.abs(seg.z1 - state.curZ) > 1e-4;

    if (needsStartMove) {
      if (state.curZ < job.safeZMm - 1e-4) {
        lines.push(`G0 Z${fmt(job.safeZMm)}`);
        state.curZ = job.safeZMm;
      }
      if (Math.hypot(sx1 - state.curX, sy1 - state.curY) > 1e-4) {
        lines.push(`G0 X${fmt(sx1)} Y${fmt(sy1)}`);
        state.curX = sx1;
        state.curY = sy1;
      }

      if (seg.z1 < job.safeZMm - 1e-4) {
        const plunge = Math.round(job.tool.plungeRateMmMin);
        lines.push(`G1 Z${fmt(seg.z1)} F${plunge}`);
        state.lastFeed = plunge;
        state.curZ = seg.z1;
      }
    }

    if (seg.type === MOVE_RAPID) {
      const lateralMove = Math.hypot(sx2 - state.curX, sy2 - state.curY) > 1e-4;
      const zMove = Math.abs(seg.z2 - state.curZ) > 1e-4;

      if (lateralMove && state.curZ < job.safeZMm - 1e-4) {
        lines.push(`G0 Z${fmt(job.safeZMm)}`);
        state.curZ = job.safeZMm;
      }

      if (lateralMove && zMove) {
        lines.push(`G0 X${fmt(sx2)} Y${fmt(sy2)} Z${fmt(seg.z2)}`);
      } else if (lateralMove) {
        lines.push(`G0 X${fmt(sx2)} Y${fmt(sy2)}`);
      } else if (zMove) {
        lines.push(`G0 Z${fmt(seg.z2)}`);
      }
    } else if (
      seg.type === MOVE_ARC &&
      seg.cx !== undefined &&
      seg.cy !== undefined &&
      seg.clockwise !== undefined
    ) {
      const feed = Math.round(seg.feedRate);
      const feedToken = feed !== state.lastFeed ? ` F${feed}` : '';
      const rx1 = round3(state.curX);
      const ry1 = round3(state.curY);
      const rx2 = round3(sx2);
      const ry2 = round3(sy2);
      const rz2 = round3(seg.z2);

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
      if (lateralMove) {
        lines.push(`G1 X${fmt(sx2)} Y${fmt(sy2)} Z${fmt(seg.z2)}${feedToken}`);
      } else {
        lines.push(`G1 Z${fmt(seg.z2)}${feedToken}`);
      }
      state.lastFeed = feed;
    }

    state.curX = round3(sx2);
    state.curY = round3(sy2);
    state.curZ = round3(seg.z2);
  }
}

/**
 * Emits deterministic GRBL 1.1+ G-code compatible with CNCjs.
 * Guarantees safe Z retracts before any lateral rapid move and applies `job.origin`.
 */
export function emitGrblGcode(job: JobConfig, segments: ToolpathSegment[]): string {
  const origin = job.origin ?? 'bottom_left';
  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    origin
  );

  const lines: string[] = [
    '; Generated by OpenCarveForge (GRBL Post-Processor)',
    `; Mode: ${job.mode} | Tool: ${job.tool.name} | Origin: ${origin}`,
    'G21 ; Millimeters',
    'G90 ; Absolute positioning',
    'G17 ; XY plane',
    `G0 Z${fmt(job.safeZMm)}`,
    `M3 S${Math.round(job.tool.spindleRpm)}`,
  ];

  const state: MachineState = {
    curX: 0,
    curY: 0,
    curZ: job.safeZMm,
    lastFeed: -1,
  };

  appendSegmentLines(job, segments, state, lines, offsetX, offsetY);

  if (state.curZ < job.safeZMm - 1e-4) {
    lines.push(`G0 Z${fmt(job.safeZMm)}`);
  }
  lines.push('M5 ; Spindle stop');
  lines.push('G0 X0.000 Y0.000');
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
 * inserting safe Z retracts, `M5`, `(MSG, Change tool to ...)`, and `M0` pause
 * blocks whenever the active tool changes between steps.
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
  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    baseJob.stockWidthMm,
    baseJob.stockHeightMm,
    origin
  );

  const lines: string[] = [
    '; Generated by OpenCarveForge (GRBL Multi-Operation Post-Processor)',
    `; Operations: ${solvedSteps.length} | Origin: ${origin}`,
    'G21 ; Millimeters',
    'G90 ; Absolute positioning',
    'G17 ; XY plane',
    `G0 Z${fmt(baseJob.safeZMm)}`,
  ];

  const state: MachineState = {
    curX: 0,
    curY: 0,
    curZ: baseJob.safeZMm,
    lastFeed: -1,
  };

  let activeToolId: string | null = null;

  solvedSteps.forEach(({ step, job, segments }, idx) => {
    const safeZ = Math.max(baseJob.safeZMm, job.safeZMm);

    if (idx === 0) {
      lines.push(`M3 S${Math.round(job.tool.spindleRpm)}`);
      activeToolId = job.tool.id;
    } else if (job.tool.id !== activeToolId) {
      if (state.curZ < safeZ - 1e-4) {
        lines.push(`G0 Z${fmt(safeZ)}`);
        state.curZ = safeZ;
      }
      lines.push('M5 ; Spindle stop for tool change');
      lines.push('G0 X0.000 Y0.000');
      state.curX = 0;
      state.curY = 0;
      lines.push(`(MSG, Change tool to ${job.tool.name})`);
      lines.push('M0 ; Pause for manual tool change');
      lines.push(`G0 Z${fmt(safeZ)}`);
      lines.push(`M3 S${Math.round(job.tool.spindleRpm)}`);
      state.curZ = safeZ;
      state.lastFeed = -1;
      activeToolId = job.tool.id;
    } else if (state.curZ < safeZ - 1e-4) {
      lines.push(`G0 Z${fmt(safeZ)}`);
      state.curZ = safeZ;
    }

    lines.push(`; Step ${idx + 1}: ${step.name} | Mode: ${step.mode} | Tool: ${job.tool.name}`);
    appendSegmentLines(job, segments, state, lines, offsetX, offsetY);
  });

  if (state.curZ < baseJob.safeZMm - 1e-4) {
    lines.push(`G0 Z${fmt(baseJob.safeZMm)}`);
  }
  lines.push('M5 ; Spindle stop');
  lines.push('G0 X0.000 Y0.000');
  lines.push('M2 ; Program end');

  return lines.join('\n') + '\n';
}
