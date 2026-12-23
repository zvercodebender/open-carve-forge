import {
  difference,
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  Path64,
  Paths64,
  union,
} from 'clipper2-ts';
import {
  Contour2D,
  InlayParams,
  JobConfig,
  MOVE_FEED,
  ToolpathSegment,
} from '../types';

/** Integer scaling factor for Clipper2 (1000 units = 1 mm -> 0.001 mm precision). */
export const CLIPPER_SCALE = 1000;

const DEFAULT_INLAY: InlayParams = {
  inlayDepthMm: 4.0,
  glueGapMm: 0.5,
  topAirGapMm: 1.0,
  mirrorAxis: 'x',
};

const MAX_OFFSET_RINGS = 500;
const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;

export interface InlayAllowanceMetrics {
  halfAngleRad: number;
  tanAlpha: number;
  tipRadiusMm: number;
  femaleTargetDepthMm: number;
  malePlugDepthMm: number;
  maleOutwardOffsetMm: number;
}

/**
 * Computes F-Engrave prismatic V-carve inlay geometric allowances for a given job.
 */
export function computeInlayMetrics(job: JobConfig): InlayAllowanceMetrics {
  const inlay = job.inlay ?? DEFAULT_INLAY;
  const angleDeg = job.tool.angleDeg ?? 60;
  const halfAngleRad = ((angleDeg / 2) * Math.PI) / 180;
  const tanAlpha = Math.tan(halfAngleRad);
  const tipRadiusMm = Math.max(0, (job.tool.tipDiameterMm ?? 0) / 2);
  const maxDepth = Math.abs(job.maxCutDepthMm);

  const femaleTargetDepthMm = Math.min(Math.max(0.05, Math.abs(inlay.inlayDepthMm)), maxDepth);
  const mateDepthMm = Math.max(0, Math.abs(inlay.inlayDepthMm) - Math.max(0, inlay.glueGapMm));
  const rawPlugDepthMm = Math.max(0.05, mateDepthMm + Math.max(0, inlay.topAirGapMm));
  const malePlugDepthMm = Math.min(rawPlugDepthMm, maxDepth);
  const maleOutwardOffsetMm = mateDepthMm * tanAlpha;

  return {
    halfAngleRad,
    tanAlpha,
    tipRadiusMm,
    femaleTargetDepthMm,
    malePlugDepthMm,
    maleOutwardOffsetMm,
  };
}

function contoursToNormalizedPaths64(
  contours: Contour2D[],
  mirrorAxis: 'x' | 'y' | null,
  stockWidthMm: number,
  stockHeightMm: number
): Paths64 {
  const rawPaths: Paths64 = [];

  for (const contour of contours) {
    if (contour.points.length < 3) continue;
    const path: Path64 = contour.points.map((pt) => {
      const x = mirrorAxis === 'x' ? stockWidthMm - pt.x : pt.x;
      const y = mirrorAxis === 'y' ? stockHeightMm - pt.y : pt.y;
      return {
        x: Math.round(x * CLIPPER_SCALE),
        y: Math.round(y * CLIPPER_SCALE),
      };
    });
    rawPaths.push(path);
  }

  if (rawPaths.length === 0) return [];

  // Normalize arbitrary input/mirrored windings and nested holes via EvenOdd union
  return union(rawPaths, FillRule.EvenOdd);
}

function emitClosedPathsAtZ(
  paths: Paths64,
  z: number,
  feedRate: number,
  out: ToolpathSegment[]
): void {
  for (const path of paths) {
    if (path.length < 3) continue;
    for (let i = 0; i < path.length; i++) {
      const p1 = path[i];
      const p2 = path[(i + 1) % path.length];
      const x1 = p1.x / CLIPPER_SCALE;
      const y1 = p1.y / CLIPPER_SCALE;
      const x2 = p2.x / CLIPPER_SCALE;
      const y2 = p2.y / CLIPPER_SCALE;

      if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) continue;

      out.push({
        type: MOVE_FEED,
        x1,
        y1,
        z1: z,
        x2,
        y2,
        z2: z,
        feedRate,
      });
    }
  }
}

function solveFemalePocket(job: JobConfig, metrics: InlayAllowanceMetrics): ToolpathSegment[] {
  const normalized = contoursToNormalizedPaths64(
    job.contours,
    null,
    job.stockWidthMm,
    job.stockHeightMm
  );
  if (normalized.length === 0) return [];

  const segments: ToolpathSegment[] = [];
  const stepdown = Math.max(0.2, job.tool.stepdownMm);
  const stepover = Math.max(0.25, job.tool.diameterMm * Math.max(0.05, job.tool.stepoverRatio));
  const passes = Math.max(1, Math.ceil(metrics.femaleTargetDepthMm / stepdown));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  for (let pass = 1; pass <= passes; pass++) {
    const cutDepth = Math.min(metrics.femaleTargetDepthMm, pass * stepdown);
    const z = -cutDepth;

    // Exact V-bit inward boundary offset: d_in(z) = |z| * tan(alpha) + r_tip
    const inwardOffsetMm = cutDepth * metrics.tanAlpha + metrics.tipRadiusMm;

    // Emit prismatic boundary pass (k=0) and concentric interior clearing rings (k>=1)
    // computed directly from normalized contours to prevent cumulative offset drift
    for (let k = 0; k < MAX_OFFSET_RINGS; k++) {
      const totalInwardMm = inwardOffsetMm + k * stepover;
      const ring = inflatePaths(
        normalized,
        -totalInwardMm * CLIPPER_SCALE,
        JoinType.Miter,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );
      if (ring.length === 0) break;
      emitClosedPathsAtZ(ring, z, job.tool.feedRateMmMin, segments);
    }
  }

  return segments;
}

function solveMalePlug(job: JobConfig, metrics: InlayAllowanceMetrics): ToolpathSegment[] {
  const inlay = job.inlay ?? DEFAULT_INLAY;
  const mirrored = contoursToNormalizedPaths64(
    job.contours,
    inlay.mirrorAxis,
    job.stockWidthMm,
    job.stockHeightMm
  );
  if (mirrored.length === 0) return [];

  const segments: ToolpathSegment[] = [];
  const stepdown = Math.max(0.2, job.tool.stepdownMm);
  const stepover = Math.max(0.25, job.tool.diameterMm * Math.max(0.05, job.tool.stepoverRatio));
  const passes = Math.max(1, Math.ceil(metrics.malePlugDepthMm / stepdown));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  // Outward expansion for the male plug prism boundary:
  // Delta_out = (inlayDepthMm - glueGapMm) * tan(alpha), plus r_tip for V-bit tip clearance
  const boundaryOffsetMm = metrics.maleOutwardOffsetMm + metrics.tipRadiusMm;
  const plugBoundary = inflatePaths(
    mirrored,
    boundaryOffsetMm * CLIPPER_SCALE,
    JoinType.Miter,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );

  if (plugBoundary.length === 0) return [];

  // Surrounding relief pocket/trench around the expanded male plug
  const trenchWidthMm = Math.max(job.tool.diameterMm, 6.0);
  const trenchOuter = inflatePaths(
    plugBoundary,
    trenchWidthMm * CLIPPER_SCALE,
    JoinType.Round,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );
  const trenchRegion = difference(trenchOuter, plugBoundary, FillRule.EvenOdd);

  // Precompute concentric clearing rings directly from trenchRegion to avoid cumulative vertex jitter
  const trenchClearingRings: Paths64[] = [];
  if (trenchRegion.length > 0) {
    for (let k = 1; k <= MAX_OFFSET_RINGS; k++) {
      const ring = inflatePaths(
        trenchRegion,
        -k * stepover * CLIPPER_SCALE,
        JoinType.Round,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );
      if (ring.length === 0) break;
      trenchClearingRings.push(ring);
    }
  }

  for (let pass = 1; pass <= passes; pass++) {
    const cutDepth = Math.min(metrics.malePlugDepthMm, pass * stepdown);
    const z = -cutDepth;

    // 1. Trace the expanded male plug perimeter wall
    emitClosedPathsAtZ(plugBoundary, z, job.tool.feedRateMmMin, segments);

    // 2. Clear the surrounding relief trench so the male prism stands proud
    for (const ring of trenchClearingRings) {
      emitClosedPathsAtZ(ring, z, job.tool.feedRateMmMin, segments);
    }
  }

  return segments;
}

/**
 * Solves F-Engrave-style prismatic V-carve inlays (female pocket & mirrored male plug)
 * using Clipper2 integer-scaled polygon offsets (scale = 1000 -> 0.001 mm precision).
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function solvePrismaticInlay(job: JobConfig): ToolpathSegment[] {
  const metrics = computeInlayMetrics(job);

  if (job.mode === 'inlay_male_plug') {
    return solveMalePlug(job, metrics);
  }

  return solveFemalePocket(job, metrics);
}
