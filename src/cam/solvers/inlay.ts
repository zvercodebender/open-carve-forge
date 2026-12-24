import {
  difference,
  EndType,
  FillRule,
  getBoundsPaths,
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
  PlugBorderShape,
  ToolBit,
  ToolpathSegment,
} from '../types';
import { extractMedialAxisFromPaths } from './vcarve';

/** Integer scaling factor for Clipper2 (1000 units = 1 mm -> 0.001 mm precision). */
export const CLIPPER_SCALE = 1000;

const DEFAULT_INLAY: InlayParams = {
  inlayDepthMm: 4.0,
  glueGapMm: 0.5,
  topAirGapMm: 1.0,
  mirrorAxis: 'x',
  plugBorderShape: 'none',
  useMedialAxis: true,
};

const MAX_OFFSET_RINGS = 500;
const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;
const REST_OVERLAP_MM = 0.15;
const CIRCLE_BORDER_SEGMENTS = 64;

export interface InlayAllowanceMetrics {
  halfAngleRad: number;
  tanAlpha: number;
  tipRadiusMm: number;
  femaleTargetDepthMm: number;
  malePlugDepthMm: number;
  maleOutwardOffsetMm: number;
}

export interface TwoBitInlayResult {
  /** Flat end-mill roughing / floor clearing segments (empty when no separate clearanceTool is set) */
  clearanceSegments: ToolpathSegment[];
  /** V-bit prismatic walls, medial-axis thin-stroke/corner ramps, and rest cleanup */
  vbitSegments: ToolpathSegment[];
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

function emitConcentricClearing(
  region: Paths64,
  targetDepthMm: number,
  tool: ToolBit,
  joinType: JoinType,
  out: ToolpathSegment[],
  skipOuterBoundary = false
): void {
  if (region.length === 0) return;
  const stepdown = Math.max(0.2, tool.stepdownMm);
  const stepover = Math.max(0.25, tool.diameterMm * Math.max(0.05, tool.stepoverRatio));
  const passes = Math.max(1, Math.ceil(targetDepthMm / stepdown));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  const rings: Paths64[] = [];
  const startK = skipOuterBoundary ? 1 : 0;
  for (let k = startK; k < MAX_OFFSET_RINGS; k++) {
    const ring =
      k === 0
        ? region
        : inflatePaths(
            region,
            -k * stepover * CLIPPER_SCALE,
            joinType,
            EndType.Polygon,
            MITER_LIMIT,
            arcTol
          );
    if (ring.length === 0) break;
    rings.push(ring);
  }

  for (let pass = 1; pass <= passes; pass++) {
    const z = -Math.min(targetDepthMm, pass * stepdown);
    for (const ring of rings) {
      emitClosedPathsAtZ(ring, z, tool.feedRateMmMin, out);
    }
  }
}

/**
 * Builds the outer relief pocket boundary around `plugBoundary` for `inlay_male_plug`:
 * - `'none'`: contour-hugging rounded relief trench
 * - `'box'`: F-Engrave-style rectangular bounding box frame
 * - `'circle'`: F-Engrave-style circular bounding frame
 */
export function buildMalePlugOuterBorder(
  plugBoundary: Paths64,
  borderShape: PlugBorderShape,
  marginMm: number
): Paths64 {
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  if (borderShape === 'box') {
    const bounds = getBoundsPaths(plugBoundary);
    const pad = Math.round(marginMm * CLIPPER_SCALE);
    const left = bounds.left - pad;
    const right = bounds.right + pad;
    const top = bounds.top - pad;
    const bottom = bounds.bottom + pad;

    const boxPath: Path64 = [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ];
    return union([boxPath], FillRule.EvenOdd);
  }

  if (borderShape === 'circle') {
    const bounds = getBoundsPaths(plugBoundary);
    const cx = (bounds.left + bounds.right) / 2;
    const cy = (bounds.top + bounds.bottom) / 2;

    let maxDistSq = 0;
    for (const path of plugBoundary) {
      for (const pt of path) {
        const dSq = (pt.x - cx) * (pt.x - cx) + (pt.y - cy) * (pt.y - cy);
        if (dSq > maxDistSq) maxDistSq = dSq;
      }
    }

    const radius = Math.sqrt(maxDistSq) + marginMm * CLIPPER_SCALE;
    const circlePath: Path64 = [];
    for (let i = 0; i < CIRCLE_BORDER_SEGMENTS; i++) {
      const angle = (2 * Math.PI * i) / CIRCLE_BORDER_SEGMENTS;
      circlePath.push({
        x: Math.round(cx + Math.cos(angle) * radius),
        y: Math.round(cy + Math.sin(angle) * radius),
      });
    }
    return union([circlePath], FillRule.EvenOdd);
  }

  return inflatePaths(
    plugBoundary,
    marginMm * CLIPPER_SCALE,
    JoinType.Round,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );
}

function solveFemalePocketTwoBit(
  job: JobConfig,
  metrics: InlayAllowanceMetrics,
  flatClearanceBit?: ToolBit
): TwoBitInlayResult {
  const inlay = job.inlay ?? DEFAULT_INLAY;
  const normalized = contoursToNormalizedPaths64(
    job.contours,
    null,
    job.stockWidthMm,
    job.stockHeightMm
  );
  if (normalized.length === 0) {
    return { clearanceSegments: [], vbitSegments: [] };
  }

  const clearanceSegments: ToolpathSegment[] = [];
  const vbitSegments: ToolpathSegment[] = [];

  const stepdown = Math.max(0.2, job.tool.stepdownMm);
  const stepover = Math.max(0.25, job.tool.diameterMm * Math.max(0.05, job.tool.stepoverRatio));
  const passes = Math.max(1, Math.ceil(metrics.femaleTargetDepthMm / stepdown));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  // 1. Optional flat end-mill bulk floor clearing (strictly inside final V-bit sloped wall)
  const finalInwardOffsetMm = metrics.femaleTargetDepthMm * metrics.tanAlpha + metrics.tipRadiusMm;
  const finalFlatFloor = inflatePaths(
    normalized,
    -finalInwardOffsetMm * CLIPPER_SCALE,
    JoinType.Miter,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );

  let flatClearedArea: Paths64 = [];
  const useTwoBit = Boolean(flatClearanceBit && flatClearanceBit.id !== job.tool.id);

  if (useTwoBit && flatClearanceBit && finalFlatFloor.length > 0) {
    const flatR = flatClearanceBit.diameterMm / 2;
    const flatCenters = inflatePaths(
      finalFlatFloor,
      -flatR * CLIPPER_SCALE,
      JoinType.Miter,
      EndType.Polygon,
      MITER_LIMIT,
      arcTol
    );

    if (flatCenters.length > 0) {
      emitConcentricClearing(
        flatCenters,
        metrics.femaleTargetDepthMm,
        flatClearanceBit,
        JoinType.Miter,
        clearanceSegments,
        false
      );

      flatClearedArea = inflatePaths(
        flatCenters,
        Math.max(0, flatR - REST_OVERLAP_MM) * CLIPPER_SCALE,
        JoinType.Round,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );
    }
  }

  // 2. V-bit prismatic walls + unmachined interior floor clearing at each Z pass
  for (let pass = 1; pass <= passes; pass++) {
    const cutDepth = Math.min(metrics.femaleTargetDepthMm, pass * stepdown);
    const z = -cutDepth;

    // Exact V-bit inward boundary offset: d_in(z) = |z| * tan(alpha) + r_tip
    const inwardOffsetMm = cutDepth * metrics.tanAlpha + metrics.tipRadiusMm;
    const wallBoundary = inflatePaths(
      normalized,
      -inwardOffsetMm * CLIPPER_SCALE,
      JoinType.Miter,
      EndType.Polygon,
      MITER_LIMIT,
      arcTol
    );

    if (wallBoundary.length === 0) continue;

    // Always trace exact prismatic wall boundary at this Z level
    emitClosedPathsAtZ(wallBoundary, z, job.tool.feedRateMmMin, vbitSegments);

    // Clear remaining floor: if flat end mill cleared the center, only rest-clear remaining corners
    const interiorTarget =
      flatClearedArea.length > 0
        ? difference(wallBoundary, flatClearedArea, FillRule.EvenOdd)
        : wallBoundary;

    const startK = flatClearedArea.length > 0 ? 0 : 1;
    for (let k = startK; k < MAX_OFFSET_RINGS; k++) {
      const ring =
        k === 0
          ? interiorTarget
          : inflatePaths(
              interiorTarget,
              -k * stepover * CLIPPER_SCALE,
              JoinType.Miter,
              EndType.Polygon,
              MITER_LIMIT,
              arcTol
            );
      if (ring.length === 0) break;
      emitClosedPathsAtZ(ring, z, job.tool.feedRateMmMin, vbitSegments);
    }
  }

  // 3. Medial-axis corner sharpening & thin-stroke tapering (so strokes narrower than
  //    2 * d_in(targetDepth) carve smoothly up toward Z=0 instead of vanishing)
  if (inlay.useMedialAxis !== false) {
    const medialSegs = extractMedialAxisFromPaths(
      normalized,
      job.tool.angleDeg ?? 60,
      job.tool.tipDiameterMm ?? 0,
      metrics.femaleTargetDepthMm,
      stepdown,
      job.tool.feedRateMmMin,
      0.25,
      finalInwardOffsetMm + 0.3
    );
    vbitSegments.push(...medialSegs);
  }

  return { clearanceSegments, vbitSegments };
}

function solveMalePlugTwoBit(
  job: JobConfig,
  metrics: InlayAllowanceMetrics,
  flatClearanceBit?: ToolBit
): TwoBitInlayResult {
  const inlay = job.inlay ?? DEFAULT_INLAY;
  const mirrored = contoursToNormalizedPaths64(
    job.contours,
    inlay.mirrorAxis,
    job.stockWidthMm,
    job.stockHeightMm
  );
  if (mirrored.length === 0) {
    return { clearanceSegments: [], vbitSegments: [] };
  }

  const clearanceSegments: ToolpathSegment[] = [];
  const vbitSegments: ToolpathSegment[] = [];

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

  if (plugBoundary.length === 0) {
    return { clearanceSegments: [], vbitSegments: [] };
  }

  // Surrounding relief pocket/trench (contour-hugging, rectangular box, or circular frame)
  const borderShape: PlugBorderShape = inlay.plugBorderShape ?? 'none';
  const trenchMarginMm = Math.max(
    1.0,
    inlay.plugBorderMarginMm ?? Math.max(job.tool.diameterMm, 6.0)
  );
  const trenchOuter = buildMalePlugOuterBorder(plugBoundary, borderShape, trenchMarginMm);
  const trenchRegion = difference(trenchOuter, plugBoundary, FillRule.EvenOdd);

  // 1. Optional flat end-mill bulk trench clearing around the proud male plug
  let flatClearedArea: Paths64 = [];
  const useTwoBit = Boolean(flatClearanceBit && flatClearanceBit.id !== job.tool.id);

  if (useTwoBit && flatClearanceBit && trenchRegion.length > 0) {
    const flatR = flatClearanceBit.diameterMm / 2;
    const flatCenters = inflatePaths(
      trenchRegion,
      -flatR * CLIPPER_SCALE,
      JoinType.Round,
      EndType.Polygon,
      MITER_LIMIT,
      arcTol
    );

    if (flatCenters.length > 0) {
      emitConcentricClearing(
        flatCenters,
        metrics.malePlugDepthMm,
        flatClearanceBit,
        JoinType.Round,
        clearanceSegments,
        false
      );

      flatClearedArea = inflatePaths(
        flatCenters,
        Math.max(0, flatR - REST_OVERLAP_MM) * CLIPPER_SCALE,
        JoinType.Round,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );
    }
  }

  // 2. V-bit plug perimeter + remaining unmachined trench rings
  const vbitTrenchTarget =
    flatClearedArea.length > 0
      ? difference(trenchRegion, flatClearedArea, FillRule.EvenOdd)
      : trenchRegion;

  const trenchClearingRings: Paths64[] = [];
  if (vbitTrenchTarget.length > 0) {
    const startK = flatClearedArea.length > 0 ? 0 : 1;
    for (let k = startK; k < MAX_OFFSET_RINGS; k++) {
      const ring =
        k === 0
          ? vbitTrenchTarget
          : inflatePaths(
              vbitTrenchTarget,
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

    // Trace the expanded male plug perimeter wall
    emitClosedPathsAtZ(plugBoundary, z, job.tool.feedRateMmMin, vbitSegments);

    // Clear surrounding relief trench (or unmachined corners in two-bit mode)
    for (const ring of trenchClearingRings) {
      emitClosedPathsAtZ(ring, z, job.tool.feedRateMmMin, vbitSegments);
    }
  }

  // 3. Medial-axis tapering inside tight concave notches/channels of trenchRegion
  //    (strictly outside plugBoundary so the proud male prism is never gouged)
  if (inlay.useMedialAxis !== false && trenchRegion.length > 0) {
    const maxCornerRadiusMm = metrics.malePlugDepthMm * metrics.tanAlpha + metrics.tipRadiusMm;
    const medialSegs = extractMedialAxisFromPaths(
      trenchRegion,
      job.tool.angleDeg ?? 60,
      job.tool.tipDiameterMm ?? 0,
      metrics.malePlugDepthMm,
      stepdown,
      job.tool.feedRateMmMin,
      0.25,
      maxCornerRadiusMm + 0.3
    );
    vbitSegments.push(...medialSegs);
  }

  return { clearanceSegments, vbitSegments };
}

/**
 * Solves F-Engrave-style prismatic V-carve inlays with optional two-bit flat end-mill
 * roughing/floor cleanup, plug bounding box/circle borders, and medial-axis thin-stroke
 * and sharp-corner ramping.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function solvePrismaticInlayTwoBit(
  job: JobConfig,
  clearanceTool?: ToolBit
): TwoBitInlayResult {
  const metrics = computeInlayMetrics(job);
  const flatBit = clearanceTool ?? job.clearanceTool;

  if (job.mode === 'inlay_male_plug') {
    return solveMalePlugTwoBit(job, metrics, flatBit);
  }

  return solveFemalePocketTwoBit(job, metrics, flatBit);
}

/**
 * Single-array entry point returning combined clearance + V-bit segments.
 */
export function solvePrismaticInlay(job: JobConfig, clearanceTool?: ToolBit): ToolpathSegment[] {
  const { clearanceSegments, vbitSegments } = solvePrismaticInlayTwoBit(job, clearanceTool);
  return [...clearanceSegments, ...vbitSegments];
}
