import { fitArcsToSegments, segmentLengthMm, tessellateArcSegment } from './arcs';
import { applyInvertRaisedContours, resolveOperationContours } from './cad';
import {
  emitGrblGcode,
  emitMultiStepGrblGcode,
  getWorkOriginOffsetMm,
  resolvePostProcessorConfig,
  SolvedOperationStep,
} from './post/grbl';
import { computePreFlightSummary } from './preflight';
import { solvePrismaticInlay, solvePrismaticInlayTwoBit } from './solvers/inlay';
import { solvePocket } from './solvers/pocket';
import { solveRelief } from './solvers/relief';
import { solveMedialAxisVCarve, solveVCarveTwoBit } from './solvers/vcarve';
import { buildStepFilename, createJobForStep } from './templates';
import {
  alignMirroredReliefSegments,
  clipSegmentsToTileBox,
  computeTileGrid,
  generateAlignmentPinSegments,
  orientJobForTwoSidedFlip,
  resolveJobTilingParams,
  resolveTwoSidedFlipParams,
} from './tiling';
import {
  JobConfig,
  MOVE_FEED,
  MOVE_RAPID,
  OperationStep,
  PerStepToolpathFile,
  PostProcessorConfig,
  ToolBit,
  ToolpathResult,
  ToolpathSegment,
  ToolpathToolMeta,
} from './types';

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
      return alignMirroredReliefSegments(solveRelief(job), job);
  }
  return fitArcsToSegments(raw, job.arcFitting);
}

/** Safe height above top-of-stock (`Z = 0.0`, in `mm`) where two-stage rapid plunges switch to controlled feed plunge. */
const PLUNGE_CLEARANCE_MM = 0.5;

/**
 * Inserts explicit safe-Z rapid retracts, lateral rapids at `safeZMm`, and
 * two-stage plunges (vertical `G0` rapid to `Z >= +0.5 mm` clearance height, then
 * controlled `G1` feed plunge into material) between disconnected cutting moves so both
 * 3D preview (`MOVE_RAPID` dashed orange lines) and GRBL emission share exact transitions.
 */
function withSafeTransitions(job: JobConfig, rawSegments: ToolpathSegment[]): ToolpathSegment[] {
  if (rawSegments.length === 0) return [];

  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    job.origin ?? 'bottom_left'
  );
  const post = resolvePostProcessorConfig(job.postProcessor);
  const rapidRate = post.rapidRateXMmMin;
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
          feedRate: post.rapidRateZMmMin,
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
          feedRate: rapidRate,
        });
        curX = seg.x1;
        curY = seg.y1;
      }

      if (Math.abs(seg.z1 - curZ) > 1e-4) {
        if (seg.z1 < curZ) {
          // Two-stage plunge: rapid strictly vertically to +0.5 mm above stock before slow plunge feed
          const plungeClearZ = Math.min(safeZ, Math.max(0, seg.z1) + PLUNGE_CLEARANCE_MM);
          if (curZ > plungeClearZ + 1e-4 && seg.z1 < plungeClearZ - 1e-4) {
            out.push({
              type: MOVE_RAPID,
              x1: curX,
              y1: curY,
              z1: curZ,
              x2: seg.x1,
              y2: seg.y1,
              z2: plungeClearZ,
              feedRate: post.rapidRateZMmMin,
            });
            curZ = plungeClearZ;
          }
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
            feedRate: post.rapidRateZMmMin,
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
      feedRate: post.rapidRateZMmMin,
    });
  }

  return out;
}

/**
 * Estimates execution duration in seconds for a single toolpath segment.
 * For `MOVE_RAPID` (`G0`) moves, computes GRBL axis-synchronized traverse time using
 * per-axis rapid speed limits (`max(|dx|/vx, |dy|/vy, |dz|/vz) * 60`).
 * @param seg Toolpath segment in millimeters (`mm`).
 * @param post Optional GRBL post-processor config with per-axis rapid rates in `mm/min`.
 * @returns Estimated segment duration in seconds (`s`).
 */
export function estimateSegmentSeconds(
  seg: ToolpathSegment,
  post?: PostProcessorConfig
): number {
  if (seg.type === MOVE_RAPID) {
    const resolved = resolvePostProcessorConfig(post);
    const tx = Math.abs(seg.x2 - seg.x1) / resolved.rapidRateXMmMin;
    const ty = Math.abs(seg.y2 - seg.y1) / resolved.rapidRateYMmMin;
    const tz = Math.abs(seg.z2 - seg.z1) / resolved.rapidRateZMmMin;
    return Math.max(tx, ty, tz) * 60;
  }
  const dist = segmentLengthMm(seg);
  return (dist / Math.max(1, seg.feedRate)) * 60;
}

/**
 * Estimates total runtime in seconds across a sequence of toolpath segments,
 * using per-axis rapid rates for `G0` moves and adding spindle spin-up dwell (`G4 P<sec>`) per spindle start.
 * @param segments Toolpath segments in millimeters (`mm`).
 * @param post Optional GRBL post-processor config (`mm/min` rapid rates, `s` dwell).
 * @param spindleStarts Number of `M3` spindle starts in the program (default `1` when segments non-empty, else `0`).
 * @returns Total estimated runtime in seconds (`s`).
 */
export function estimateToolpathSeconds(
  segments: ToolpathSegment[],
  post?: PostProcessorConfig,
  spindleStarts?: number
): number {
  const resolved = resolvePostProcessorConfig(post);
  let total = 0;
  for (const seg of segments) {
    total += estimateSegmentSeconds(seg, resolved);
  }
  const starts = spindleStarts ?? (segments.length > 0 ? 1 : 0);
  if (starts > 0 && resolved.spindleDwellSec > 0) {
    total += starts * resolved.spindleDwellSec;
  }
  return total;
}

interface ToolSegmentBatchInput {
  tool: ToolBit;
  stepName: string;
  segments: ToolpathSegment[];
}

function packSegmentBatches(
  batches: ToolSegmentBatchInput[],
  post?: PostProcessorConfig,
  spindleStarts?: number
): {
  vertexBuffer: Float32Array;
  moveTypeBuffer: Uint8Array;
  toolIndexBuffer: Uint8Array;
  toolPalette: ToolpathToolMeta[];
  estimatedSeconds: number;
} {
  // Assign stable zero-based toolIndex per distinct tool.id in order of first appearance
  const toolIndexById = new Map<string, number>();
  const toolPalette: ToolpathToolMeta[] = [];
  const allRawSegments: ToolpathSegment[] = [];
  const displaySegments: ToolpathSegment[] = [];
  const displayToolIndices: number[] = [];

  for (const batch of batches) {
    let toolIdx = toolIndexById.get(batch.tool.id);
    if (toolIdx === undefined) {
      toolIdx = Math.min(255, toolPalette.length);
      toolIndexById.set(batch.tool.id, toolIdx);
      toolPalette.push({
        toolIndex: toolIdx,
        toolId: batch.tool.id,
        toolName: batch.tool.name,
        tool: { ...batch.tool },
        segmentCount: 0,
        stepNames: batch.stepName ? [batch.stepName] : [],
      });
    } else if (
      batch.stepName &&
      !toolPalette[toolIdx].stepNames.includes(batch.stepName)
    ) {
      toolPalette[toolIdx].stepNames.push(batch.stepName);
    }

    for (const seg of batch.segments) {
      allRawSegments.push(seg);
      // Expand MOVE_ARC segments into smooth tessellated preview chords while preserving MOVE_ARC flag (2)
      if (seg.type === 2 && seg.cx !== undefined && seg.cy !== undefined) {
        const chords = tessellateArcSegment(seg, 0.12);
        for (const chord of chords) {
          displaySegments.push(chord);
          displayToolIndices.push(toolIdx);
        }
        toolPalette[toolIdx].segmentCount += chords.length;
      } else {
        displaySegments.push(seg);
        displayToolIndices.push(toolIdx);
        toolPalette[toolIdx].segmentCount += 1;
      }
    }
  }

  const vertexBuffer = new Float32Array(displaySegments.length * 6);
  const moveTypeBuffer = new Uint8Array(displaySegments.length);
  const toolIndexBuffer = new Uint8Array(displaySegments.length);

  displaySegments.forEach((seg, idx) => {
    const offset = idx * 6;
    vertexBuffer[offset] = seg.x1;
    vertexBuffer[offset + 1] = seg.y1;
    vertexBuffer[offset + 2] = seg.z1;
    vertexBuffer[offset + 3] = seg.x2;
    vertexBuffer[offset + 4] = seg.y2;
    vertexBuffer[offset + 5] = seg.z2;
    moveTypeBuffer[idx] = seg.type;
    toolIndexBuffer[idx] = displayToolIndices[idx];
  });

  return {
    vertexBuffer,
    moveTypeBuffer,
    toolIndexBuffer,
    toolPalette,
    estimatedSeconds: estimateToolpathSeconds(allRawSegments, post, spindleStarts),
  };
}

function buildMultiStepResult(
  baseJob: JobConfig,
  solvedSteps: SolvedOperationStep[],
  projectName?: string
): ToolpathResult {
  const stepFiles: PerStepToolpathFile[] = [];
  const allSegments: ToolpathSegment[] = [];
  const batches: ToolSegmentBatchInput[] = [];
  let spindleStarts = 0;
  let lastToolId: string | null = null;

  solvedSteps.forEach(({ step, job: stepJob, segments }, idx) => {
    const stepGcode = emitGrblGcode(stepJob, segments);
    const stepPost = stepJob.postProcessor ?? baseJob.postProcessor;
    if (idx === 0 || stepJob.tool.id !== lastToolId) {
      spindleStarts += 1;
      lastToolId = stepJob.tool.id;
    }
    stepFiles.push({
      stepId: step.id,
      stepName: step.name,
      toolId: step.tool.id,
      toolName: step.tool.name,
      mode: step.mode,
      filename: buildStepFilename(idx, step, projectName),
      segments,
      gcode: stepGcode,
      estimatedSeconds: estimateToolpathSeconds(segments, stepPost, segments.length > 0 ? 1 : 0),
    });
    allSegments.push(...segments);
    batches.push({ tool: stepJob.tool, stepName: step.name, segments });
  });

  const packed = packSegmentBatches(
    batches,
    baseJob.postProcessor,
    baseJob.multiToolOutputMode === 'separate' ? solvedSteps.length : spindleStarts
  );
  const combinedGcode =
    baseJob.multiToolOutputMode === 'separate' && stepFiles.length > 0
      ? stepFiles[0].gcode
      : emitMultiStepGrblGcode(baseJob, solvedSteps);

  return {
    segments: allSegments,
    vertexBuffer: packed.vertexBuffer,
    moveTypeBuffer: packed.moveTypeBuffer,
    toolIndexBuffer: packed.toolIndexBuffer,
    toolPalette: packed.toolPalette,
    gcode: combinedGcode,
    estimatedSeconds: packed.estimatedSeconds,
    stepFiles,
    preflight: computePreFlightSummary(
      baseJob,
      allSegments,
      packed.estimatedSeconds,
      stepFiles
    ),
  };
}

function expandStepsForTiling(
  baseJob: JobConfig,
  solvedSteps: SolvedOperationStep[],
  projectName?: string
): PerStepToolpathFile[] | undefined {
  if (!baseJob.tiling?.enabled) return undefined;
  const tilingCfg = resolveJobTilingParams(baseJob.tiling);
  const tiles = computeTileGrid(baseJob.stockWidthMm, baseJob.stockHeightMm, tilingCfg);
  if (tiles.length <= 1) return undefined;

  const shiftOrigin = tilingCfg.originMode === 'per_tile';
  const tileFiles: PerStepToolpathFile[] = [];
  let fileIdx = 0;

  for (const tile of tiles) {
    for (const { step, job: stepJob, segments } of solvedSteps) {
      const clipped = clipSegmentsToTileBox(segments, tile, shiftOrigin);
      if (clipped.length === 0) continue;

      const tileJob: JobConfig = {
        ...stepJob,
        origin: shiftOrigin ? 'bottom_left' : stepJob.origin,
      };
      const safeTileSegs = withSafeTransitions(tileJob, clipped);
      const tileStep: OperationStep = {
        ...step,
        id: `${step.id}-${tile.label.toLowerCase()}`,
        name: `${tile.label} ${step.name}`,
      };
      const spanNote =
        tile.tileSpanXMm < tilingCfg.tileWidthMm - 1e-3 ||
        tile.tileSpanYMm < tilingCfg.tileHeightMm - 1e-3
          ? `, span ${tile.tileSpanXMm.toFixed(1)}x${tile.tileSpanYMm.toFixed(1)}mm`
          : '';
      const tileHeader = `; Tile ${tile.label} (Col ${tile.col + 1}/${tile.cols}, Row ${tile.row + 1}/${tile.rows}${spanNote})${
        shiftOrigin
          ? ` — Index board X=${tile.originXMm.toFixed(1)}mm, Y=${tile.originYMm.toFixed(1)}mm`
          : ' — Global stock origin'
      }\n`;
      const tileGcode = tileHeader + emitGrblGcode(tileJob, safeTileSegs);
      const stepPost = tileJob.postProcessor ?? baseJob.postProcessor;

      tileFiles.push({
        stepId: tileStep.id,
        stepName: tileStep.name,
        toolId: tileStep.tool.id,
        toolName: tileStep.tool.name,
        mode: tileStep.mode,
        filename: buildStepFilename(fileIdx++, tileStep, projectName),
        segments: safeTileSegs,
        gcode: tileGcode,
        estimatedSeconds: estimateToolpathSeconds(
          safeTileSegs,
          stepPost,
          safeTileSegs.length > 0 ? 1 : 0
        ),
      });
    }
  }

  return tileFiles.length > 0 ? tileFiles : undefined;
}

function buildAlignmentPinStep(baseJob: JobConfig): SolvedOperationStep | null {
  if (!baseJob.twoSidedFlip?.enabled || !baseJob.twoSidedFlip.includeAlignmentPins) {
    return null;
  }
  const flipCfg = resolveTwoSidedFlipParams(baseJob.twoSidedFlip);
  const drillTool =
    baseJob.clearanceTool &&
    (baseJob.clearanceTool.type === 'endmill' || baseJob.clearanceTool.type === 'surfacing')
      ? baseJob.clearanceTool
      : baseJob.tool;

  const pinJob: JobConfig = {
    ...baseJob,
    mode: 'profile',
    tool: drillTool,
    maxCutDepthMm: flipCfg.pinDepthMm,
  };
  const rawPinSegs = generateAlignmentPinSegments(pinJob, flipCfg, drillTool);
  if (rawPinSegs.length === 0) return null;

  const pinStep: OperationStep = {
    id: 'two-sided-alignment-pins',
    name: `Alignment Dowel Pins (${flipCfg.pinCount}x ${flipCfg.flipAxis.toUpperCase()}-Flip)`,
    enabled: true,
    mode: 'profile',
    tool: drillTool,
    maxCutDepthMm: flipCfg.pinDepthMm,
  };

  return {
    step: pinStep,
    job: pinJob,
    segments: withSafeTransitions(pinJob, rawPinSegs),
  };
}

function finalizeSolvedSteps(
  baseJob: JobConfig,
  solvedSteps: SolvedOperationStep[],
  projectName?: string
): ToolpathResult {
  const pinStep = buildAlignmentPinStep(baseJob);
  const stepsWithPins = pinStep ? [pinStep, ...solvedSteps] : solvedSteps;
  const tiledStepFiles = expandStepsForTiling(baseJob, stepsWithPins, projectName);

  if (stepsWithPins.length === 1 && !tiledStepFiles) {
    const only = stepsWithPins[0];
    const packed = packSegmentBatches(
      [{ tool: only.job.tool, stepName: only.step.name, segments: only.segments }],
      baseJob.postProcessor
    );
    const gcode = emitGrblGcode(only.job, only.segments);
    return {
      segments: only.segments,
      vertexBuffer: packed.vertexBuffer,
      moveTypeBuffer: packed.moveTypeBuffer,
      toolIndexBuffer: packed.toolIndexBuffer,
      toolPalette: packed.toolPalette,
      gcode,
      estimatedSeconds: packed.estimatedSeconds,
      preflight: computePreFlightSummary(baseJob, only.segments, packed.estimatedSeconds),
    };
  }

  const baseResult = buildMultiStepResult(baseJob, stepsWithPins, projectName);
  if (tiledStepFiles) {
    return {
      ...baseResult,
      stepFiles: tiledStepFiles,
      gcode: tiledStepFiles[0].gcode,
      preflight: computePreFlightSummary(
        baseJob,
        baseResult.segments,
        baseResult.estimatedSeconds,
        tiledStepFiles
      ),
    };
  }
  return baseResult;
}

/**
 * Main CAM pipeline entry point.
 * Dispatches single-operation jobs, two-bit V-carve/inlay cleanup jobs (flat clearance bit + V-bit),
 * or ordered multi-operation template stacks (`job.operations`), applies optional two-sided flip
 * mirroring + alignment dowel pin holes and XY job tiling, injects explicit safe-Z rapid
 * transitions, packs transferable TypedArrays for Three.js, and emits deterministic GRBL 1.1+ G-code.
 */
export function computeJob(job: JobConfig, projectName?: string): ToolpathResult {
  // Apply optional two-sided bottom-side mirroring (contours, manual holding tabs, heightmap)
  const orientedJob = orientJobForTwoSidedFlip(job);

  const enabledOps = orientedJob.operations?.filter((s) => s.enabled !== false) ?? [];

  if (enabledOps.length > 0) {
    const solvedSteps: SolvedOperationStep[] = enabledOps.map((step) => {
      const stepJob = createJobForStep(orientedJob, step);
      const stepSegments = withSafeTransitions(stepJob, dispatchSolver(stepJob));
      return { step, job: stepJob, segments: stepSegments };
    });
    return finalizeSolvedSteps(orientedJob, solvedSteps, projectName);
  }

  // Apply layer visibility and optional single-operation contour subset filtering
  const resolvedContours = resolveOperationContours(
    orientedJob.contours,
    orientedJob.layers,
    orientedJob.targetContourIds
  );
  const activeContours =
    (orientedJob.mode === 'vcarve' || orientedJob.mode === 'pocket') &&
    orientedJob.invertRaised?.enabled
      ? applyInvertRaisedContours(resolvedContours, orientedJob.invertRaised)
      : resolvedContours;
  const activeJob: JobConfig =
    activeContours === orientedJob.contours
      ? orientedJob
      : { ...orientedJob, contours: activeContours };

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
      return finalizeSolvedSteps(activeJob, solvedSteps, projectName);
    }

    // Clearance bit could not fit inside narrow geometry -> fall through with V-bit only
    const segments = withSafeTransitions(
      activeJob,
      fitArcsToSegments(twoBit.vbitSegments, activeJob.arcFitting)
    );
    return finalizeSolvedSteps(
      activeJob,
      [
        {
          step: {
            id: `single-${activeJob.mode}`,
            name: activeJob.mode,
            mode: activeJob.mode,
            tool: activeJob.tool,
          },
          job: activeJob,
          segments,
        },
      ],
      projectName
    );
  }

  const segments = withSafeTransitions(activeJob, dispatchSolver(activeJob));
  return finalizeSolvedSteps(
    activeJob,
    [
      {
        step: {
          id: `single-${activeJob.mode}`,
          name: activeJob.mode,
          mode: activeJob.mode,
          tool: activeJob.tool,
        },
        job: activeJob,
        segments,
      },
    ],
    projectName
  );
}
