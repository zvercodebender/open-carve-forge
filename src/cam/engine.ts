import {
  emitGrblGcode,
  emitMultiStepGrblGcode,
  getWorkOriginOffsetMm,
  SolvedOperationStep,
} from './post/grbl';
import { solvePrismaticInlay } from './solvers/inlay';
import { solvePocket } from './solvers/pocket';
import { solveRelief } from './solvers/relief';
import { solveMedialAxisVCarve } from './solvers/vcarve';
import { buildStepFilename, createJobForStep } from './templates';
import {
  JobConfig,
  MOVE_FEED,
  MOVE_RAPID,
  PerStepToolpathFile,
  ToolpathResult,
  ToolpathSegment,
} from './types';

const RAPID_RATE_MM_MIN = 3000;

function dispatchSolver(job: JobConfig): ToolpathSegment[] {
  switch (job.mode) {
    case 'inlay_female_pocket':
    case 'inlay_male_plug':
      return solvePrismaticInlay(job);
    case 'vcarve':
      return solveMedialAxisVCarve(job);
    case 'pocket':
    case 'profile':
      return solvePocket(job);
    case 'relief':
      return solveRelief(job);
  }
}

/**
 * Inserts explicit safe-Z rapid retracts, lateral rapids at `safeZMm`, and
 * controlled feed plunges between disconnected cutting moves so both 3D preview
 * (`MOVE_RAPID` dashed orange lines) and GRBL emission share exact transitions.
 */
function withSafeTransitions(job: JobConfig, rawSegments: ToolpathSegment[]): ToolpathSegment[] {
  if (rawSegments.length === 0) return [];

  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    job.origin ?? 'bottom_left'
  );
  const safeZ = job.safeZMm;
  const out: ToolpathSegment[] = [];

  let curX = offsetX;
  let curY = offsetY;
  let curZ = safeZ;

  for (const seg of rawSegments) {
    const lateralGap = Math.hypot(seg.x1 - curX, seg.y1 - curY) > 1e-4;
    const zGap = Math.abs(seg.z1 - curZ) > 1e-4;

    if (lateralGap || zGap) {
      if (lateralGap && curZ < safeZ - 1e-4) {
        out.push({
          type: MOVE_RAPID,
          x1: curX,
          y1: curY,
          z1: curZ,
          x2: curX,
          y2: curY,
          z2: safeZ,
          feedRate: RAPID_RATE_MM_MIN,
        });
        curZ = safeZ;
      }

      if (lateralGap) {
        out.push({
          type: MOVE_RAPID,
          x1: curX,
          y1: curY,
          z1: curZ,
          x2: seg.x1,
          y2: seg.y1,
          z2: curZ,
          feedRate: RAPID_RATE_MM_MIN,
        });
        curX = seg.x1;
        curY = seg.y1;
      }

      if (Math.abs(seg.z1 - curZ) > 1e-4) {
        if (seg.z1 < curZ) {
          out.push({
            type: MOVE_FEED,
            x1: curX,
            y1: curY,
            z1: curZ,
            x2: seg.x1,
            y2: seg.y1,
            z2: seg.z1,
            feedRate: job.tool.plungeRateMmMin,
          });
        } else {
          out.push({
            type: MOVE_RAPID,
            x1: curX,
            y1: curY,
            z1: curZ,
            x2: seg.x1,
            y2: seg.y1,
            z2: seg.z1,
            feedRate: RAPID_RATE_MM_MIN,
          });
        }
        curZ = seg.z1;
      }
    }

    out.push(seg);
    curX = seg.x2;
    curY = seg.y2;
    curZ = seg.z2;
  }

  // Final retract to safe Z
  if (curZ < safeZ - 1e-4) {
    out.push({
      type: MOVE_RAPID,
      x1: curX,
      y1: curY,
      z1: curZ,
      x2: curX,
      y2: curY,
      z2: safeZ,
      feedRate: RAPID_RATE_MM_MIN,
    });
  }

  return out;
}

function packSegments(segments: ToolpathSegment[]): {
  vertexBuffer: Float32Array;
  moveTypeBuffer: Uint8Array;
  estimatedSeconds: number;
} {
  const vertexBuffer = new Float32Array(segments.length * 6);
  const moveTypeBuffer = new Uint8Array(segments.length);
  let totalSeconds = 0;

  segments.forEach((seg, idx) => {
    const offset = idx * 6;
    vertexBuffer[offset] = seg.x1;
    vertexBuffer[offset + 1] = seg.y1;
    vertexBuffer[offset + 2] = seg.z1;
    vertexBuffer[offset + 3] = seg.x2;
    vertexBuffer[offset + 4] = seg.y2;
    vertexBuffer[offset + 5] = seg.z2;
    moveTypeBuffer[idx] = seg.type;

    const dist = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1, seg.z2 - seg.z1);
    totalSeconds += (dist / Math.max(1, seg.feedRate)) * 60;
  });

  return { vertexBuffer, moveTypeBuffer, estimatedSeconds: totalSeconds };
}

/**
 * Main CAM pipeline entry point.
 * Dispatches single-operation jobs or ordered multi-operation template stacks
 * (`job.operations`), injects explicit safe-Z rapid transitions, packs transferable
 * TypedArrays for Three.js, and emits deterministic GRBL 1.1+ G-code.
 */
export function computeJob(job: JobConfig): ToolpathResult {
  const enabledOps = job.operations?.filter((s) => s.enabled !== false) ?? [];

  if (enabledOps.length > 0) {
    const solvedSteps: SolvedOperationStep[] = [];
    const stepFiles: PerStepToolpathFile[] = [];
    const allSegments: ToolpathSegment[] = [];

    enabledOps.forEach((step, idx) => {
      const stepJob = createJobForStep(job, step);
      const stepSegments = withSafeTransitions(stepJob, dispatchSolver(stepJob));
      const stepGcode = emitGrblGcode(stepJob, stepSegments);
      const stepEstSeconds = stepSegments.reduce((acc, seg) => {
        const dist = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1, seg.z2 - seg.z1);
        return acc + (dist / Math.max(1, seg.feedRate)) * 60;
      }, 0);

      solvedSteps.push({ step, job: stepJob, segments: stepSegments });
      stepFiles.push({
        stepId: step.id,
        stepName: step.name,
        toolId: step.tool.id,
        toolName: step.tool.name,
        mode: step.mode,
        filename: buildStepFilename(idx, step),
        segments: stepSegments,
        gcode: stepGcode,
        estimatedSeconds: stepEstSeconds,
      });
      allSegments.push(...stepSegments);
    });

    const packed = packSegments(allSegments);
    const combinedGcode =
      job.multiToolOutputMode === 'separate' && stepFiles.length > 0
        ? stepFiles[0].gcode
        : emitMultiStepGrblGcode(job, solvedSteps);

    return {
      segments: allSegments,
      vertexBuffer: packed.vertexBuffer,
      moveTypeBuffer: packed.moveTypeBuffer,
      gcode: combinedGcode,
      estimatedSeconds: packed.estimatedSeconds,
      stepFiles,
    };
  }

  const segments = withSafeTransitions(job, dispatchSolver(job));
  const packed = packSegments(segments);
  const gcode = emitGrblGcode(job, segments);

  return {
    segments,
    vertexBuffer: packed.vertexBuffer,
    moveTypeBuffer: packed.moveTypeBuffer,
    gcode,
    estimatedSeconds: packed.estimatedSeconds,
  };
}
