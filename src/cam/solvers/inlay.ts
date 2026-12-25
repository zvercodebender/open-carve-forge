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

/**
 * 2D cross-section coordinates (`x`, `z` in millimeters, `Z = 0.0` at top of female base board)
 * and diagnostic metrics for visualizing prismatic V-carve inlay mating geometry.
 */
export interface InlayCrossSectionGeometry {
  /** Included V-bit angle in degrees (`deg`). */
  bitAngleDeg: number;
  /** Representative artwork top width at `Z = 0.0` in millimeters (`mm`). */
  featureWidthMm: number;
  /** Actual female cavity bottom depth below `Z = 0.0` in millimeters (`mm`, positive magnitude). */
  femaleDepthMm: number;
  /** Target wall-mating depth below `Z = 0.0` (`max(0, inlayDepth - glueGap)`) in millimeters (`mm`). */
  mateDepthMm: number;
  /** Actual cut depth of the male plug prism in millimeters (`mm`, clamped by `maxCutDepthMm`). */
  malePlugDepthMm: number;
  /** Actual vertical glue-gap clearance underneath the seated male plug in millimeters (`mm`). */
  effectiveGlueGapMm: number;
  /** Actual vertical top air-gap standoff above `Z = 0.0` when seated in millimeters (`mm`). */
  effectiveTopAirGapMm: number;
  /** Horizontal outward allowance applied to the male plug boundary (`mateDepth * tan(alpha)`) in `mm`. */
  maleOutwardOffsetMm: number;
  /** Half-width of the female pocket floor at `z = -femaleDepthMm` in millimeters (`mm`). */
  femaleFloorHalfWidthMm: number;
  /** Half-width of the flipped male plug's flat bottom nose in millimeters (`mm`). */
  maleNoseHalfWidthMm: number;
  /** Half-width of the flipped male plug at `z = +effectiveTopAirGapMm` (backing shoulder) in `mm`. */
  maleShoulderHalfWidthMm: number;
  /** `true` when the feature width is narrower than `2 * femaleTargetDepth * tan(alpha)` (walls meet in a V). */
  isVPointed: boolean;
  /** `true` when `inlayDepthMm` exceeds `maxCutDepthMm` and gets clamped. */
  femaleDepthClamped: boolean;
  /** `true` when `mateDepthMm + topAirGapMm` exceeds `maxCutDepthMm` and gets clamped. */
  maleDepthClamped: boolean;
  /** `true` when the seated male plug bottoms out before walls lock tight (`mateDepthMm >= femaleDepthMm`). */
  bottomsOut: boolean;
  /** Closed polygon `(x, z)` points of the female cavity cross-section (`Z <= 0`, `mm`). */
  femaleCavityPolygon: Array<{ x: number; z: number }>;
  /** Closed polygon `(x, z)` points of the flipped male plug prism in its seated position (`mm`). */
  malePlugPolygon: Array<{ x: number; z: number }>;
  /** Closed polygon `(x, z)` points of the glue-gap reservoir underneath the seated plug (`mm`), empty if `effectiveGlueGapMm <= 0`. */
  glueGapPolygon: Array<{ x: number; z: number }>;
  /** Human-readable safety/fit warnings derived from the current parameters. */
  warnings: string[];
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

/**
 * Computes exact 2D prismatic V-carve inlay mating cross-section geometry in millimeters (`mm`,
 * `Z = 0.0` at the top show-surface of the female base board) matching `solvePrismaticInlay`.
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 * @param job Active job configuration (`tool.angleDeg`, `inlay`, `maxCutDepthMm`).
 * @param featureWidthMm Optional sample artwork width at `Z = 0.0` in millimeters (`mm`).
 * @returns Exact cross-section polygons, clearances, and fit warnings.
 */
export function computeInlayCrossSection(
  job: JobConfig,
  featureWidthMm?: number
): InlayCrossSectionGeometry {
  const inlay = job.inlay ?? DEFAULT_INLAY;
  const metrics = computeInlayMetrics(job);
  const bitAngleDeg = job.tool.angleDeg ?? 60;
  const tanAlpha = Math.max(1e-4, metrics.tanAlpha);
  const maxDepth = Math.abs(job.maxCutDepthMm);

  const requestedInlayDepth = Math.max(0.05, Math.abs(inlay.inlayDepthMm));
  const requestedGlueGap = Math.max(0, inlay.glueGapMm);
  const requestedTopAirGap = Math.max(0, inlay.topAirGapMm);
  const rawMateDepth = Math.max(0, requestedInlayDepth - requestedGlueGap);
  const rawPlugDepth = Math.max(0.05, rawMateDepth + requestedTopAirGap);

  const femaleDepthClamped = requestedInlayDepth > maxDepth + 1e-6;
  const maleDepthClamped = rawPlugDepth > maxDepth + 1e-6;

  // Choose a representative cross-section feature width wide enough to clearly show flat floor & walls
  const autoWidthMm = Math.max(12, Math.ceil((2 * metrics.femaleTargetDepthMm * tanAlpha + 6) * 2) / 2);
  const widthMm =
    typeof featureWidthMm === 'number' && Number.isFinite(featureWidthMm) && featureWidthMm > 0.5
      ? featureWidthMm
      : autoWidthMm;
  const halfTop = widthMm / 2;

  // Depth at which left & right V-walls meet at the center (x = 0)
  const vMeetDepth = halfTop / tanAlpha;
  const isVPointed = vMeetDepth < metrics.femaleTargetDepthMm - 1e-6;
  const femaleDepthMm = Math.min(metrics.femaleTargetDepthMm, vMeetDepth);
  const femaleFloorHalfWidthMm = Math.max(0, halfTop - femaleDepthMm * tanAlpha);

  // Depth of the seated male plug nose below Z = 0
  const maxSeatDepth = Math.min(rawMateDepth, vMeetDepth);
  const bottomsOut = maxSeatDepth >= femaleDepthMm - 1e-4 && requestedGlueGap > 0
    ? true
    : rawMateDepth >= femaleDepthMm - 1e-4;
  const seatedNoseDepthMm = Math.min(maxSeatDepth, femaleDepthMm);
  const effectiveGlueGapMm = Math.max(0, femaleDepthMm - seatedNoseDepthMm);

  // Actual plug protrusion above Z = 0 when seated (limited by actual cut malePlugDepthMm)
  const effectiveTopAirGapMm = Math.max(0, metrics.malePlugDepthMm - seatedNoseDepthMm);
  const maleNoseHalfWidthMm = Math.max(0, halfTop - seatedNoseDepthMm * tanAlpha);
  const maleShoulderHalfWidthMm = halfTop + effectiveTopAirGapMm * tanAlpha;

  const femaleCavityPolygon: Array<{ x: number; z: number }> =
    femaleFloorHalfWidthMm > 1e-4
      ? [
          { x: -halfTop, z: 0 },
          { x: -femaleFloorHalfWidthMm, z: -femaleDepthMm },
          { x: femaleFloorHalfWidthMm, z: -femaleDepthMm },
          { x: halfTop, z: 0 },
        ]
      : [
          { x: -halfTop, z: 0 },
          { x: 0, z: -femaleDepthMm },
          { x: halfTop, z: 0 },
        ];

  const malePlugPolygon: Array<{ x: number; z: number }> =
    maleNoseHalfWidthMm > 1e-4
      ? [
          { x: -maleShoulderHalfWidthMm, z: effectiveTopAirGapMm },
          { x: -maleNoseHalfWidthMm, z: -seatedNoseDepthMm },
          { x: maleNoseHalfWidthMm, z: -seatedNoseDepthMm },
          { x: maleShoulderHalfWidthMm, z: effectiveTopAirGapMm },
        ]
      : [
          { x: -maleShoulderHalfWidthMm, z: effectiveTopAirGapMm },
          { x: 0, z: -seatedNoseDepthMm },
          { x: maleShoulderHalfWidthMm, z: effectiveTopAirGapMm },
        ];

  const glueGapPolygon: Array<{ x: number; z: number }> =
    effectiveGlueGapMm > 1e-4
      ? femaleFloorHalfWidthMm > 1e-4
        ? [
            { x: -maleNoseHalfWidthMm, z: -seatedNoseDepthMm },
            { x: -femaleFloorHalfWidthMm, z: -femaleDepthMm },
            { x: femaleFloorHalfWidthMm, z: -femaleDepthMm },
            { x: maleNoseHalfWidthMm, z: -seatedNoseDepthMm },
          ]
        : [
            { x: -maleNoseHalfWidthMm, z: -seatedNoseDepthMm },
            { x: 0, z: -femaleDepthMm },
            { x: maleNoseHalfWidthMm, z: -seatedNoseDepthMm },
          ]
      : [];

  const warnings: string[] = [];
  if (femaleDepthClamped) {
    warnings.push(
      `Female pocket (${requestedInlayDepth.toFixed(2)} mm) is clamped by Max Depth (${maxDepth.toFixed(2)} mm).`
    );
  }
  if (maleDepthClamped) {
    warnings.push(
      `Male plug cut (${rawPlugDepth.toFixed(2)} mm) is clamped by Max Depth (${maxDepth.toFixed(2)} mm), reducing Top Air Gap.`
    );
  }
  if (effectiveGlueGapMm <= 0.05) {
    warnings.push(
      'Glue gap is 0 mm — the plug may bottom out before the sloped V-walls lock tight.'
    );
  }
  if (effectiveTopAirGapMm <= 0.05) {
    warnings.push(
      'Top air gap is 0 mm — male backing stock may contact the base board before seating.'
    );
  }

  return {
    bitAngleDeg,
    featureWidthMm: widthMm,
    femaleDepthMm,
    mateDepthMm: seatedNoseDepthMm,
    malePlugDepthMm: metrics.malePlugDepthMm,
    effectiveGlueGapMm,
    effectiveTopAirGapMm,
    maleOutwardOffsetMm: metrics.maleOutwardOffsetMm,
    femaleFloorHalfWidthMm,
    maleNoseHalfWidthMm,
    maleShoulderHalfWidthMm,
    isVPointed,
    femaleDepthClamped,
    maleDepthClamped,
    bottomsOut,
    femaleCavityPolygon,
    malePlugPolygon,
    glueGapPolygon,
    warnings,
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
