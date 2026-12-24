import { fitArcsToSegments, segmentLengthMm, tessellateArcSegment } from './arcs';
import { resolveOperationContours } from './cad';
import {
  emitGrblGcode,
  emitMultiStepGrblGcode,
  getWorkOriginOffsetMm,
  SolvedOperationStep,
} from './post/grbl';
import { solvePrismaticInlay, solvePrismaticInlayTwoBit } from './solvers/inlay';
import { solvePocket } from './solvers/pocket';
import { solveRelief } from './solvers/relief';
import { solveMedialAxisVCarve, solveVCarveTwoBit } from './solvers/vcarve';
import { buildStepFilename, createJobForStep } from './templates';
import {
  JobConfig,
  MOVE_FEED,
  MOVE_RAPID,
  OperationStep,
  PerStepToolpathFile,
  ToolpathResult,
  ToolpathSegment,
} from './types';

const RAPID_RATE_MM_MIN = 3000;

function dispatchSolver(job: JobConfig): ToolpathSegment[] {
  let raw: ToolpathSegment[];
  switch (job.mode) {
    case 'inlay_female_pocket':
    case 'inlay_male_plug':
      raw = solvePrismaticInlay(job);
      break;
    case 'vcarve':
      raw = solveMedialAxisVCarve(job);
      break;
    case 'pocket':
    case 'profile':
      raw = solvePocket(job);
      break;
    case 'relief':
      return solveRelief(job);
  }
  return fitArcsToSegments(raw, job.arcFitting);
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

function estimateSegmentsSeconds(segments: ToolpathSegment[]): number {
  let total = 0;
  for (const seg of segments) {
    const dist = segmentLengthMm(seg);
    total += (dist / Math.max(1, seg.feedRate)) * 60;
  }
  return total;
}

function packSegments(segments: ToolpathSegment[]): {
  vertexBuffer: Float32Array;
  moveTypeBuffer: Uint8Array;
  estimatedSeconds: number;
} {
  // Expand MOVE_ARC segments into smooth tessellated preview chords while preserving MOVE_ARC flag (2)
  const displaySegments: ToolpathSegment[] = [];
  for (const seg of segments) {
    if (seg.type === 2 && seg.cx !== undefined && seg.cy !== undefined) {
      displaySegments.push(...tessellateArcSegment(seg, 0.12));
    } else {
      displaySegments.push(seg);
    }
  }

  const vertexBuffer = new Float32Array(displaySegments.length * 6);
  const moveTypeBuffer = new Uint8Array(displaySegments.length);

  displaySegments.forEach((seg, idx) => {
    const offset = idx * 6;
    vertexBuffer[offset] = seg.x1;
    vertexBuffer[offset + 1] = seg.y1;
    vertexBuffer[offset + 2] = seg.z1;
    vertexBuffer[offset + 3] = seg.x2;
    vertexBuffer[offset + 4] = seg.y2;
    vertexBuffer[offset + 5] = seg.z2;
    moveTypeBuffer[idx] = seg.type;
  });

  return {
    vertexBuffer,
    moveTypeBuffer,
    estimatedSeconds: estimateSegmentsSeconds(segments),
  };
}

function buildMultiStepResult(
  baseJob: JobConfig,
  solvedSteps: SolvedOperationStep[]
): ToolpathResult {
  const stepFiles: PerStepToolpathFile[] = [];
  const allSegments: ToolpathSegment[] = [];

  solvedSteps.forEach(({ step, job: stepJob, segments }, idx) => {
    const stepGcode = emitGrblGcode(stepJob, segments);
    stepFiles.push({
      stepId: step.id,
      stepName: step.name,
      toolId: step.tool.id,
      toolName: step.tool.name,
      mode: step.mode,
      filename: buildStepFilename(idx, step),
      segments,
      gcode: stepGcode,
      estimatedSeconds: estimateSegmentsSeconds(segments),
    });
    allSegments.push(...segments);
  });

  const packed = packSegments(allSegments);
  const combinedGcode =
    baseJob.multiToolOutputMode === 'separate' && stepFiles.length > 0
      ? stepFiles[0].gcode
      : emitMultiStepGrblGcode(baseJob, solvedSteps);

  return {
    segments: allSegments,
    vertexBuffer: packed.vertexBuffer,
    moveTypeBuffer: packed.moveTypeBuffer,
    gcode: combinedGcode,
    estimatedSeconds: packed.estimatedSeconds,
    stepFiles,
  };
}

/**
 * Main CAM pipeline entry point.
 * Dispatches single-operation jobs, two-bit V-carve/inlay cleanup jobs (flat clearance bit + V-bit),
 * or ordered multi-operation template stacks (`job.operations`), injects explicit safe-Z rapid
 * transitions, packs transferable TypedArrays for Three.js, and emits deterministic GRBL 1.1+ G-code.
 */
export function computeJob(job: JobConfig): ToolpathResult {
  const enabledOps = job.operations?.filter((s) => s.enabled !== false) ?? [];

  if (enabledOps.length > 0) {
    const solvedSteps: SolvedOperationStep[] = enabledOps.map((step) => {
      const stepJob = createJobForStep(job, step);
      const stepSegments = withSafeTransitions(stepJob, dispatchSolver(stepJob));
      return { step, job: stepJob, segments: stepSegments };
    });
    return buildMultiStepResult(job, solvedSteps);
  }

  // Apply layer visibility and optional single-operation contour subset filtering
  const activeContours = resolveOperationContours(
    job.contours,
    job.layers,
    job.targetContourIds
  );
  const activeJob: JobConfig =
    activeContours === job.contours ? job : { ...job, contours: activeContours };

  // Two-bit roughing/cleanup export for inlays and V-carving when a flat clearance bit is configured
  const isTwoBitEligible =
    (activeJob.mode === 'inlay_female_pocket' ||
      activeJob.mode === 'inlay_male_plug' ||
      activeJob.mode === 'vcarve') &&
    Boolean(activeJob.clearanceTool && activeJob.clearanceTool.id !== activeJob.tool.id);

  if (isTwoBitEligible && activeJob.clearanceTool) {
    const twoBit =
      activeJob.mode === 'vcarve'
        ? solveVCarveTwoBit(activeJob, undefined, activeJob.clearanceTool)
        : solvePrismaticInlayTwoBit(activeJob, activeJob.clearanceTool);

    if (twoBit.clearanceSegments.length > 0) {
      const clearanceJob: JobConfig = {
        ...activeJob,
        tool: activeJob.clearanceTool,
      };
      const clearanceStep: OperationStep = {
        id: 'two-bit-clearance',
        name: 'Flat Clearance Roughing',
        mode: activeJob.mode,
        tool: activeJob.clearanceTool,
      };
      const vbitStep: OperationStep = {
        id: 'two-bit-vbit',
        name:
          activeJob.mode === 'vcarve'
            ? 'V-Bit Carve & Cleanup'
            : 'V-Bit Prismatic Inlay & Cleanup',
        mode: activeJob.mode,
        tool: activeJob.tool,
      };

      const solvedSteps: SolvedOperationStep[] = [
        {
          step: clearanceStep,
          job: clearanceJob,
          segments: withSafeTransitions(
            clearanceJob,
            fitArcsToSegments(twoBit.clearanceSegments, activeJob.arcFitting)
          ),
        },
        {
          step: vbitStep,
          job: activeJob,
          segments: withSafeTransitions(
            activeJob,
            fitArcsToSegments(twoBit.vbitSegments, activeJob.arcFitting)
          ),
        },
      ];
      return buildMultiStepResult(activeJob, solvedSteps);
    }

    // Clearance bit could not fit inside narrow geometry -> fall through with V-bit only
    const segments = withSafeTransitions(
      activeJob,
      fitArcsToSegments(twoBit.vbitSegments, activeJob.arcFitting)
    );
    const packed = packSegments(segments);
    return {
      segments,
      vertexBuffer: packed.vertexBuffer,
      moveTypeBuffer: packed.moveTypeBuffer,
      gcode: emitGrblGcode(activeJob, segments),
      estimatedSeconds: packed.estimatedSeconds,
    };
  }

  const segments = withSafeTransitions(activeJob, dispatchSolver(activeJob));
  const packed = packSegments(segments);
  const gcode = emitGrblGcode(activeJob, segments);

  return {
    segments,
    vertexBuffer: packed.vertexBuffer,
    moveTypeBuffer: packed.moveTypeBuffer,
    gcode,
    estimatedSeconds: packed.estimatedSeconds,
  };
}
