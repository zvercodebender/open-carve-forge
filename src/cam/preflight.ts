/**
 * Pure TypeScript pre-flight CNC safety analysis and job summary computation.
 * Evaluates solved toolpaths inside the Web Worker (zero DOM/React/Three imports)
 * using millimeter (`mm`) stock coordinates with `Z = 0.0` at top-of-stock.
 */

import { tessellateArcSegment } from './arcs';
import { computeLateralRapidDistanceMm } from './optimize';
import { countCustomPostGcodeLines } from './post/grbl';
import {
  JobConfig,
  MOVE_ARC,
  MOVE_RAPID,
  PerStepToolpathFile,
  PreFlightSummary,
  PreFlightToolSummary,
  PreFlightWarning,
  ToolBit,
  ToolpathSegment,
} from './types';

const EPS_MM = 0.05;

function computeCuttingMetrics(segments: ReadonlyArray<ToolpathSegment>): {
  hasCuttingMoves: boolean;
  deepestZMm: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let hasCuttingMoves = false;
  let deepestZMm = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const includePoint = (x: number, y: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < deepestZMm) deepestZMm = z;
  };

  for (const seg of segments) {
    if (seg.type === MOVE_RAPID) continue;
    // Only consider segments that actually descend below top-of-stock (or cut on surface)
    if (seg.z1 > 1e-4 && seg.z2 > 1e-4) continue;
    hasCuttingMoves = true;

    if (seg.type === MOVE_ARC && seg.cx !== undefined && seg.cy !== undefined) {
      const chords = tessellateArcSegment(seg, 0.25);
      for (const ch of chords) {
        includePoint(ch.x1, ch.y1, ch.z1);
        includePoint(ch.x2, ch.y2, ch.z2);
      }
    } else {
      includePoint(seg.x1, seg.y1, seg.z1);
      includePoint(seg.x2, seg.y2, seg.z2);
    }
  }

  return { hasCuttingMoves, deepestZMm, minX, maxX, minY, maxY };
}

function computeVBitFluteCapacityMm(tool: ToolBit): number | null {
  if (tool.type !== 'vbit') return null;
  const angleDeg = tool.angleDeg ?? 60;
  const halfRad = ((angleDeg / 2) * Math.PI) / 180;
  const tanHalf = Math.tan(halfRad);
  if (tanHalf <= 1e-6) return null;
  const tipMm = Math.max(0, tool.tipDiameterMm ?? 0);
  const usableRadiusMm = Math.max(0, (tool.diameterMm - tipMm) / 2);
  return usableRadiusMm / tanHalf;
}

/**
 * Computes a deterministic pre-flight CNC safety summary and actionable warning checklist
 * directly from solved job segments and optional multi-step files.
 * All dimensions and depths are in millimeters (`mm`) with `Z = 0.0` at top-of-stock.
 * @param job Active job configuration (`mm`).
 * @param segments Combined solved toolpath segments (including safe-Z rapids).
 * @param estimatedSeconds Total estimated machine runtime in seconds (`s`).
 * @param stepFiles Optional per-step files for multi-tool / two-bit jobs.
 * @returns `PreFlightSummary` ready for UI rendering.
 */
export function computePreFlightSummary(
  job: JobConfig,
  segments: ReadonlyArray<ToolpathSegment>,
  estimatedSeconds: number,
  stepFiles?: ReadonlyArray<PerStepToolpathFile>
): PreFlightSummary {
  const metrics = computeCuttingMetrics(segments);
  const maxCutDepthActualMm = Math.abs(Math.min(0, metrics.deepestZMm));
  const stockThicknessMm = Math.max(0, job.stockThicknessMm);
  const isThroughCut =
    metrics.hasCuttingMoves &&
    stockThicknessMm > 0 &&
    maxCutDepthActualMm >= stockThicknessMm - EPS_MM;

  const cutBoundsMm =
    metrics.hasCuttingMoves && Number.isFinite(metrics.minX) && Number.isFinite(metrics.minY)
      ? {
          minX: metrics.minX,
          maxX: metrics.maxX,
          minY: metrics.minY,
          maxY: metrics.maxY,
          width: Math.max(0, metrics.maxX - metrics.minX),
          height: Math.max(0, metrics.maxY - metrics.minY),
        }
      : null;

  const stockOverhangMm = cutBoundsMm
    ? Math.max(
        0,
        -cutBoundsMm.minX,
        -cutBoundsMm.minY,
        cutBoundsMm.maxX - job.stockWidthMm,
        cutBoundsMm.maxY - job.stockHeightMm
      )
    : 0;

  const perTool: PreFlightToolSummary[] =
    stepFiles && stepFiles.length > 0
      ? stepFiles.map((sf) => {
          const stepMetrics = computeCuttingMetrics(sf.segments);
          return {
            stepId: sf.stepId,
            stepName: sf.stepName,
            toolId: sf.toolId,
            toolName: sf.toolName,
            estimatedSeconds: sf.estimatedSeconds,
            deepestZMm: stepMetrics.deepestZMm,
          };
        })
      : [
          {
            stepId: 'single',
            stepName: job.mode.replace(/_/g, ' '),
            toolId: job.tool.id,
            toolName: job.tool.name,
            estimatedSeconds,
            deepestZMm: metrics.deepestZMm,
          },
        ];

  let toolChangeCount = 0;
  for (let i = 1; i < perTool.length; i++) {
    if (perTool[i].toolId !== perTool[i - 1].toolId) {
      toolChangeCount++;
    }
  }

  const warnings: PreFlightWarning[] = [];

  if (!metrics.hasCuttingMoves) {
    warnings.push({
      id: 'empty_toolpath',
      code: 'empty_toolpath',
      severity: 'warning',
      title: 'No cutting toolpaths generated',
      detail: 'Add or unhide geometry, or check tool diameter vs. feature size.',
      targetTab: 'design',
      targetSection: 'input',
    });
  }

  if (metrics.hasCuttingMoves && stockThicknessMm > 0 && maxCutDepthActualMm > stockThicknessMm + EPS_MM) {
    const excessMm = maxCutDepthActualMm - stockThicknessMm;
    warnings.push({
      id: 'exceeds_stock_thickness',
      code: 'exceeds_stock_thickness',
      severity: 'danger',
      title: 'Cut exceeds stock thickness',
      detail: `Deepest cut exceeds ${stockThicknessMm.toFixed(2)} mm stock by ${excessMm.toFixed(2)} mm (spoilboard/clamp hazard).`,
      targetTab: 'design',
      targetSection: 'stock',
    });
  }

  if (stockOverhangMm > EPS_MM) {
    warnings.push({
      id: 'out_of_stock_bounds',
      code: 'out_of_stock_bounds',
      severity: 'danger',
      title: 'Toolpath extends outside stock',
      detail: `Cut envelope overhangs stock bounds by ${stockOverhangMm.toFixed(2)} mm.`,
      targetTab: 'design',
      targetSection: 'stock',
    });
  }

  // Through-cut profile without holding tabs
  const enabledOps = job.operations?.filter((op) => op.enabled !== false) ?? [];
  const hasProfileThroughWithoutTabs =
    enabledOps.length > 0
      ? enabledOps.some((op) => {
          if (op.mode !== 'profile') return false;
          const depth = Math.abs(op.maxCutDepthMm ?? job.maxCutDepthMm);
          const tabs = op.profileTabs ?? job.profileTabs;
          const hasTabs = Boolean(
            tabs &&
              ((tabs.manualTabs && tabs.manualTabs.length > 0) || tabs.tabCount > 0) &&
              tabs.tabHeightMm > 0.05
          );
          return stockThicknessMm > 0 && depth >= stockThicknessMm - 0.1 && !hasTabs;
        })
      : job.mode === 'profile' &&
        isThroughCut &&
        !(
          job.profileTabs &&
          ((job.profileTabs.manualTabs && job.profileTabs.manualTabs.length > 0) ||
            job.profileTabs.tabCount > 0) &&
          job.profileTabs.tabHeightMm > 0.05
        );

  if (hasProfileThroughWithoutTabs) {
    warnings.push({
      id: 'through_cut_no_tabs',
      code: 'through_cut_no_tabs',
      severity: 'warning',
      title: 'Through-profile with no holding tabs',
      detail: 'Enable holding tabs so the cutout part does not break loose into the spinning bit.',
      targetTab: 'toolpath',
      targetSection: enabledOps.length > 0 ? 'operations' : 'operationParams',
    });
  }

  // Bit-clamped depth checks (V-bit flute capacity or inlay depth clamped by maxCutDepthMm)
  const fluteCapMm = computeVBitFluteCapacityMm(job.tool);
  const inlayDepthClamped =
    enabledOps.length === 0 &&
    job.mode.startsWith('inlay_') &&
    job.inlay &&
    ((job.mode === 'inlay_female_pocket' &&
      job.inlay.inlayDepthMm > Math.abs(job.maxCutDepthMm) + EPS_MM) ||
      (job.mode === 'inlay_male_plug' &&
        job.inlay.inlayDepthMm + job.inlay.topAirGapMm > Math.abs(job.maxCutDepthMm) + EPS_MM));

  if (inlayDepthClamped) {
    warnings.push({
      id: 'bit_clamped_depth',
      code: 'bit_clamped_depth',
      severity: 'warning',
      title: 'Inlay depth clamped by Max Depth',
      detail: 'Increase Max Depth Clamp or reduce Inlay Depth / Top Air Gap to avoid seating issues.',
      targetTab: 'toolpath',
      targetSection: 'operationParams',
    });
  } else if (
    fluteCapMm !== null &&
    metrics.hasCuttingMoves &&
    maxCutDepthActualMm > fluteCapMm + EPS_MM
  ) {
    warnings.push({
      id: 'bit_clamped_depth',
      code: 'bit_clamped_depth',
      severity: 'warning',
      title: 'Cut deeper than V-bit flute capacity',
      detail: `Cut depth (${maxCutDepthActualMm.toFixed(2)} mm) exceeds full V-flute depth (${fluteCapMm.toFixed(2)} mm); shank/shoulder may rub.`,
      targetTab: 'toolpath',
      targetSection: 'tool',
    });
  }

  if (job.safeZMm < 2.0) {
    warnings.push({
      id: 'low_safe_z',
      code: 'low_safe_z',
      severity: 'warning',
      title: 'Low Safe Z clearance',
      detail: `Safe Z is ${job.safeZMm.toFixed(2)} mm — verify clearance above clamps and bowed stock.`,
      targetTab: 'design',
      targetSection: 'stock',
    });
  }

  const customPost = countCustomPostGcodeLines(job.postProcessor);
  if (customPost.totalLines > 0) {
    const parts: string[] = [];
    if (customPost.preambleLines > 0) {
      parts.push(`${customPost.preambleLines} preamble line${customPost.preambleLines === 1 ? '' : 's'}`);
    }
    if (customPost.postambleLines > 0) {
      parts.push(`${customPost.postambleLines} postamble line${customPost.postambleLines === 1 ? '' : 's'}`);
    }
    warnings.push({
      id: 'custom_post_gcode',
      code: 'custom_post_gcode',
      severity: 'warning',
      title: 'Custom G-code preamble/postamble active',
      detail: `Review ${parts.join(' and ')} in GRBL Post-Processor before exporting or running on your CNC.`,
      targetTab: 'export',
      targetSection: 'post',
    });
  }

  if (toolChangeCount > 0) {
    const modeLabel =
      job.multiToolOutputMode === 'separate'
        ? `${perTool.length} separate .nc files`
        : 'combined .nc with M0 pauses';
    warnings.push({
      id: 'multi_bit_tool_change',
      code: 'multi_bit_tool_change',
      severity: 'info',
      title: `${toolChangeCount} tool change${toolChangeCount === 1 ? '' : 's'} required`,
      detail: `Re-zero Z = 0.0 after each bit swap (${modeLabel}).`,
      targetTab: 'export',
      targetSection: 'post',
    });
  }

  return {
    hasCuttingMoves: metrics.hasCuttingMoves,
    deepestZMm: metrics.deepestZMm,
    maxCutDepthActualMm,
    stockThicknessMm,
    isThroughCut,
    cutBoundsMm,
    stockOverhangMm,
    totalEstimatedSeconds: estimatedSeconds,
    lateralRapidDistanceMm: computeLateralRapidDistanceMm([...segments]),
    toolChangeCount,
    perTool,
    warnings,
  };
}
