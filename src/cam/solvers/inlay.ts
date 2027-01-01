import {
  area,
  difference,
  EndType,
  FillRule,
  getBoundsPaths,
  inflatePaths,
  intersect,
  JoinType,
  Path64,
  Paths64,
  union,
} from 'clipper2-ts';
import { emitFlatClearingAtZ, emitFlatClearingMultiPass } from '../clearing';
import {
  MutableCursor2D,
  orderClosedLoopsNearestNeighbor,
  partitionPaths64IntoRegions,
  rotateClosedLoop,
} from '../optimize';
import {
  CleanupPassDirection,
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

const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;
const REST_OVERLAP_MM = 0.15;
/** Extra outer trench margin beyond the flat cleanup bit's diameter (mm) for unbroken 360° perimeter clearing. */
const TWO_BIT_PERIMETER_CLEARANCE_MM = 0.5;
/** Small Clipper2 rounding tolerance (mm) added to the flat bit's swept footprint to prevent 0.01 mm ghost slivers. */
const FLAT_CUT_SWEEP_TOLERANCE_MM = 0.02;
/** Proximity halo around `plugBoundary` (mm) distinguishing mating rest pockets from outer scrap-border corners. */
const MATING_PROXIMITY_HALO_MM = REST_OVERLAP_MM + 0.25;
const CIRCLE_BORDER_SEGMENTS = 64;

export interface InlayAllowanceMetrics {
  halfAngleRad: number;
  tanAlpha: number;
  tipRadiusMm: number;
  femaleTargetDepthMm: number;
  /** Target wall-mating depth below `Z = 0.0` (`max(0, inlayDepthMm - glueGapMm)`), capped to `femaleTargetDepthMm`. */
  mateDepthMm: number;
  malePlugDepthMm: number;
  /** Effective vertical top air-gap standoff above `Z = 0.0` (`max(0, malePlugDepthMm - mateDepthMm)`). */
  effectiveTopAirGapMm: number;
  /**
   * Horizontal outward offset (`effectiveTopAirGapMm * tan(alpha)`) applied to the mirrored
   * artwork at the bottom of the male cut (`Z = -malePlugDepthMm`) so the V-bit cone meets
   * the exact artwork outline at `Z = -mateDepthMm` and tapers to `W - mateDepthMm * tan(alpha)`
   * at `Z = 0.0` (the plug nose).
   */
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
  /** Horizontal outward allowance applied to the male plug base boundary (`effectiveTopAirGap * tan(alpha)`) in `mm`. */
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
 * Computes F-Engrave prismatic V-carve inlay geometric allowances for a given job in millimeters (`mm`).
 *
 * Because the male plug perimeter is traced at the bottom of the plug cut (`Z = -malePlugDepthMm`),
 * the V-bit's conical flank tapers inward by `malePlugDepthMm * tan(alpha)` up to `Z = 0.0`.
 * Offsetting the mirrored boundary outward by `effectiveTopAirGapMm * tan(alpha)` (plus tip radius)
 * guarantees the plug's sloped wall matches the female pocket exactly at `Z = -mateDepthMm` (show
 * surface width `W`) and seats all the way down to `mateDepthMm` (nose half-width `W - mateDepthMm * tan(alpha)`),
 * leaving `glueGapMm` underneath and `effectiveTopAirGapMm` above the base board.
 *
 * @param job Active job configuration (`tool.angleDeg`, `tool.tipDiameterMm`, `inlay`, `maxCutDepthMm`).
 * @returns Exact prismatic V-carve inlay geometric metrics in millimeters (`mm`).
 */
export function computeInlayMetrics(job: JobConfig): InlayAllowanceMetrics {
  const inlay = job.inlay ?? DEFAULT_INLAY;
  const angleDeg = job.tool.angleDeg ?? 60;
  const halfAngleRad = ((angleDeg / 2) * Math.PI) / 180;
  const tanAlpha = Math.tan(halfAngleRad);
  const tipRadiusMm = Math.max(0, (job.tool.tipDiameterMm ?? 0) / 2);
  const maxDepth = Math.abs(job.maxCutDepthMm);

  const femaleTargetDepthMm = Math.min(Math.max(0.05, Math.abs(inlay.inlayDepthMm)), maxDepth);
  const rawMateDepthMm = Math.max(0, Math.abs(inlay.inlayDepthMm) - Math.max(0, inlay.glueGapMm));
  const mateDepthMm = Math.min(rawMateDepthMm, femaleTargetDepthMm);
  const rawPlugDepthMm = Math.max(0.05, rawMateDepthMm + Math.max(0, inlay.topAirGapMm));
  const malePlugDepthMm = Math.min(rawPlugDepthMm, maxDepth);
  const effectiveTopAirGapMm = Math.max(0, malePlugDepthMm - mateDepthMm);
  const maleOutwardOffsetMm = effectiveTopAirGapMm * tanAlpha;

  return {
    halfAngleRad,
    tanAlpha,
    tipRadiusMm,
    femaleTargetDepthMm,
    mateDepthMm,
    malePlugDepthMm,
    effectiveTopAirGapMm,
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
    if (contour.closed === false) continue;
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
  const validPaths = paths.filter((p) => p.length >= 3);
  if (validPaths.length === 0) return;

  const cursor: MutableCursor2D =
    out.length > 0
      ? { x: out[out.length - 1].x2, y: out[out.length - 1].y2 }
      : { x: validPaths[0][0].x / CLIPPER_SCALE, y: validPaths[0][0].y / CLIPPER_SCALE };

  const ordered = orderClosedLoopsNearestNeighbor(
    validPaths,
    (path) => path.map((pt) => ({ x: pt.x / CLIPPER_SCALE, y: pt.y / CLIPPER_SCALE })),
    cursor,
    true
  );

  for (const { item: path, entryIndex } of ordered) {
    const rotated = rotateClosedLoop(path, entryIndex);
    for (let i = 0; i < rotated.length; i++) {
      const p1 = rotated[i];
      const p2 = rotated[(i + 1) % rotated.length];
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

/**
 * Builds the solid, hole-free outer relief pocket boundary around `plugBoundary` for `inlay_male_plug`:
 * - `'none'`: contour-hugging rounded relief trench inflated from outer shells only (filling any
 *   interior holes or merged-border enclosed cavities so `difference(trenchOuter, plugBoundary)`
 *   clears 100% of every interior pocket without leaving uncut center pillars)
 * - `'box'`: F-Engrave-style rectangular bounding box frame
 * - `'circle'`: F-Engrave-style circular bounding frame
 *
 * @param plugBoundary Normalized Clipper2 `Paths64` of the expanded proud male plug (`1000` units/mm).
 * @param borderShape Outer relief border style (`'none'`, `'box'`, or `'circle'`).
 * @param marginMm Outer relief trench width beyond `plugBoundary` in millimeters (`mm`).
 * @returns Solid hole-free outer relief boundary (`Paths64`).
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

  // Contour border ('none'): fill interior holes before inflating so positive inflation never
  // shrinks interior pockets into uncut center pillars, and strip any enclosed holes created
  // when adjacent outer contour trenches merge.
  const positiveOuterShells = plugBoundary.filter((path) => area(path) > 0);
  const filledOuterShells =
    positiveOuterShells.length > 0
      ? union(positiveOuterShells, FillRule.NonZero)
      : plugBoundary;

  const inflatedOuter = inflatePaths(
    filledOuterShells,
    marginMm * CLIPPER_SCALE,
    JoinType.Round,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );

  const solidOuterShells = inflatedOuter.filter((path) => area(path) > 0);
  return solidOuterShells.length > 0
    ? union(solidOuterShells, FillRule.NonZero)
    : inflatedOuter;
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
  const cleanupDir: CleanupPassDirection = job.cleanupDirection ?? 'concentric';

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
      emitFlatClearingMultiPass(
        flatCenters,
        metrics.femaleTargetDepthMm,
        flatClearanceBit,
        cleanupDir,
        JoinType.Miter,
        clearanceSegments,
        { skipOuterBoundary: false, scale: CLIPPER_SCALE }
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

    emitFlatClearingAtZ(
      interiorTarget,
      z,
      stepover,
      job.tool.feedRateMmMin,
      cleanupDir,
      JoinType.Miter,
      vbitSegments,
      { skipOuterBoundary: flatClearedArea.length === 0, scale: CLIPPER_SCALE }
    );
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

/**
 * Resolves the male plug outer relief margin in millimeters (`mm`). When a separate flat
 * clearance bit is active, guarantees at least `flatBit.diameterMm + TWO_BIT_PERIMETER_CLEARANCE_MM`
 * so the flat end mill can clear the entire 360° outer perimeter without pinching out at tips.
 */
function resolveMalePlugTrenchMarginMm(
  inlay: InlayParams,
  primaryTool: ToolBit,
  flatClearanceBit?: ToolBit
): number {
  const requestedMarginMm = Math.max(
    1.0,
    inlay.plugBorderMarginMm ?? Math.max(primaryTool.diameterMm, 6.0)
  );
  const hasSeparateFlatBit = Boolean(flatClearanceBit && flatClearanceBit.id !== primaryTool.id);
  if (hasSeparateFlatBit && flatClearanceBit) {
    return Math.max(
      requestedMarginMm,
      flatClearanceBit.diameterMm + TWO_BIT_PERIMETER_CLEARANCE_MM
    );
  }
  return requestedMarginMm;
}

/**
 * Extracts only the unmachined male-plug trench pockets adjacent to `plugBoundary`
 * (such as tight interior hole corners, narrow channels between letters, or small holes
 * the flat end mill could not enter), discarding outer scrap-border remnants that never
 * affect inlay mating, and adds a `REST_OVERLAP_MM` blend clipped inside `trenchRegion`.
 */
function computeMalePlugMatingRestRegions(
  trenchRegion: Paths64,
  plugBoundary: Paths64,
  flatActualCut: Paths64,
  arcTol: number
): Paths64 {
  const unmachinedTrench = difference(trenchRegion, flatActualCut, FillRule.EvenOdd);
  if (unmachinedTrench.length === 0) return [];

  const matingProximityHalo = inflatePaths(
    plugBoundary,
    MATING_PROXIMITY_HALO_MM * CLIPPER_SCALE,
    JoinType.Round,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );

  const matingRestPockets: Paths64 = [];
  for (const subRegion of partitionPaths64IntoRegions(unmachinedTrench, CLIPPER_SCALE)) {
    if (intersect(subRegion, matingProximityHalo, FillRule.EvenOdd).length > 0) {
      matingRestPockets.push(...subRegion);
    }
  }
  if (matingRestPockets.length === 0) return [];

  return intersect(
    inflatePaths(
      matingRestPockets,
      REST_OVERLAP_MM * CLIPPER_SCALE,
      JoinType.Round,
      EndType.Polygon,
      MITER_LIMIT,
      arcTol
    ),
    trenchRegion,
    FillRule.EvenOdd
  );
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
  const cleanupDir: CleanupPassDirection = job.cleanupDirection ?? 'concentric';

  const stepdown = Math.max(0.2, job.tool.stepdownMm);
  const stepover = Math.max(0.25, job.tool.diameterMm * Math.max(0.05, job.tool.stepoverRatio));
  const passes = Math.max(1, Math.ceil(metrics.malePlugDepthMm / stepdown));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  // Outward expansion for the male plug prism base boundary at Z = -malePlugDepthMm:
  // Delta_out = effectiveTopAirGapMm * tan(alpha), plus r_tip for V-bit tip clearance.
  // As the V-bit rises from Z = -malePlugDepthMm to Z = 0, its conical flank tapers inward
  // by (effectiveTopAirGapMm + mateDepthMm) * tan(alpha), yielding exact artwork width W at
  // the show surface (Z = -mateDepthMm) and W - mateDepthMm * tan(alpha) at the plug nose (Z = 0).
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

  const useTwoBit = Boolean(flatClearanceBit && flatClearanceBit.id !== job.tool.id);

  // Surrounding relief pocket/trench (contour-hugging, rectangular box, or circular frame)
  const borderShape: PlugBorderShape = inlay.plugBorderShape ?? 'none';
  const trenchMarginMm = resolveMalePlugTrenchMarginMm(inlay, job.tool, flatClearanceBit);
  const trenchOuter = buildMalePlugOuterBorder(plugBoundary, borderShape, trenchMarginMm);
  const trenchRegion = difference(trenchOuter, plugBoundary, FillRule.EvenOdd);

  // 1. Optional flat end-mill bulk trench clearing around the proud male plug and inside
  //    every interior pocket/cavity/channel where the flat end mill physically fits.
  let flatActualCut: Paths64 = [];

  if (useTwoBit && flatClearanceBit && trenchRegion.length > 0) {
    const flatRadiusMm = flatClearanceBit.diameterMm / 2;
    const flatCenters = inflatePaths(
      trenchRegion,
      -flatRadiusMm * CLIPPER_SCALE,
      JoinType.Round,
      EndType.Polygon,
      MITER_LIMIT,
      arcTol
    );

    if (flatCenters.length > 0) {
      emitFlatClearingMultiPass(
        flatCenters,
        metrics.malePlugDepthMm,
        flatClearanceBit,
        cleanupDir,
        JoinType.Round,
        clearanceSegments,
        { skipOuterBoundary: false, scale: CLIPPER_SCALE }
      );

      flatActualCut = inflatePaths(
        flatCenters,
        (flatRadiusMm + FLAT_CUT_SWEEP_TOLERANCE_MM) * CLIPPER_SCALE,
        JoinType.Round,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );
    }
  }

  // 2. V-bit plug perimeter + remaining unmachined mating-zone clearing
  const vbitRestTarget =
    flatActualCut.length > 0
      ? computeMalePlugMatingRestRegions(trenchRegion, plugBoundary, flatActualCut, arcTol)
      : [];

  for (let pass = 1; pass <= passes; pass++) {
    const cutDepth = Math.min(metrics.malePlugDepthMm, pass * stepdown);
    const z = -cutDepth;

    // Trace the expanded male plug perimeter bevel wall
    emitClosedPathsAtZ(plugBoundary, z, job.tool.feedRateMmMin, vbitSegments);

    // Single-bit mode: clear the full surrounding relief trench at each Z pass
    if (flatActualCut.length === 0 && trenchRegion.length > 0) {
      emitFlatClearingAtZ(
        trenchRegion,
        z,
        stepover,
        job.tool.feedRateMmMin,
        cleanupDir,
        JoinType.Round,
        vbitSegments,
        { skipOuterBoundary: true, scale: CLIPPER_SCALE }
      );
    }
  }

  // Two-bit mode: clear ONLY unmachined mating pockets (depth-first per pocket)
  if (flatActualCut.length > 0 && vbitRestTarget.length > 0) {
    emitFlatClearingMultiPass(
      vbitRestTarget,
      metrics.malePlugDepthMm,
      job.tool,
      cleanupDir,
      JoinType.Round,
      vbitSegments,
      { skipOuterBoundary: false, scale: CLIPPER_SCALE }
    );
  }

  // 3. Concave-corner V-bit ramping + medial-axis tapering in narrow channels:
  //    (a) Ramp upward from the trench floor into sharp concave corners of the male plug
  //        (including interior hole corners) so sharp female ridges seat fully without fillet binding,
  //        strictly clamped against the exact signed-distance surface of `mirrored` so thin strokes
  //        and convex tips are never gouged.
  //    (b) Medial-axis tapering inside tight unmachined channels (restricted to mating rest
  //        pockets in two-bit mode so outer scrap corners & flat-cleared floors are skipped).
  if (inlay.useMedialAxis !== false) {
    emitMalePlugConcaveCornerRamps(
      mirrored,
      metrics,
      stepdown,
      job.tool.feedRateMmMin,
      vbitSegments
    );

    const medialRegion = flatActualCut.length > 0 ? vbitRestTarget : trenchRegion;
    if (medialRegion.length > 0) {
      const maxCornerRadiusMm = metrics.malePlugDepthMm * metrics.tanAlpha + metrics.tipRadiusMm;
      const medialSegs = extractMedialAxisFromPaths(
        medialRegion,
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
  }

  return { clearanceSegments, vbitSegments };
}

function isPointInsidePolygonsEvenOdd(
  px: number,
  py: number,
  polys: Array<Array<{ x: number; y: number }>>
): boolean {
  let inside = false;
  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = poly[i].x;
      const yi = poly[i].y;
      const xj = poly[j].x;
      const yj = poly[j].y;
      const intersects =
        yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi;
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function signedDistanceToPolygonsMm(
  px: number,
  py: number,
  polys: Array<Array<{ x: number; y: number }>>
): number {
  let minDistSq = Infinity;
  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const dSq = pointToSegmentDistSq(px, py, a.x, a.y, b.x, b.y);
      if (dSq < minDistSq) minDistSq = dSq;
    }
  }
  const dist = Math.sqrt(minDistSq);
  return isPointInsidePolygonsEvenOdd(px, py, polys) ? -dist : dist;
}

/**
 * Emits non-gouging 3D V-bit corner-clearing ramps into sharp concave corners of the
 * mirrored male plug (both exterior reflex notches and interior hole corners) so
 * sharp convex ridges on the female board seat completely without corner-fillet binding.
 */
function emitMalePlugConcaveCornerRamps(
  mirrored: Paths64,
  metrics: InlayAllowanceMetrics,
  stepdown: number,
  feedRate: number,
  out: ToolpathSegment[]
): void {
  const tanAlpha = Math.max(1e-4, metrics.tanAlpha);
  const polys = mirrored
    .filter((p) => p.length >= 3)
    .map((p) => p.map((pt) => ({ x: pt.x / CLIPPER_SCALE, y: pt.y / CLIPPER_SCALE })));
  if (polys.length === 0) return;

  const boundaryOffsetMm = metrics.maleOutwardOffsetMm + metrics.tipRadiusMm;
  // Minimum turn sharpness to emit a concave ramp (skip smooth curve facets >= 165 deg)
  const MAX_CONCAVE_ANGLE_RAD = (165 * Math.PI) / 180;
  const SAMPLE_STEP_MM = 0.2;

  const safeDepthAt = (x: number, y: number): number => {
    const sd = signedDistanceToPolygonsMm(x, y, polys);
    const depth = metrics.mateDepthMm + (sd - metrics.tipRadiusMm) / tanAlpha;
    return -Math.min(metrics.malePlugDepthMm, Math.max(0, depth));
  };

  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const prev = poly[(i - 1 + n) % n];
      const cur = poly[i];
      const next = poly[(i + 1) % n];

      const u1x = prev.x - cur.x;
      const u1y = prev.y - cur.y;
      const u2x = next.x - cur.x;
      const u2y = next.y - cur.y;
      const len1 = Math.hypot(u1x, u1y);
      const len2 = Math.hypot(u2x, u2y);
      if (len1 < 0.05 || len2 < 0.05) continue;

      const d1x = u1x / len1;
      const d1y = u1y / len1;
      const d2x = u2x / len2;
      const d2y = u2y / len2;

      const dot = Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y));
      const cornerAngle = Math.acos(dot); // interior angle in [0, pi]
      if (cornerAngle >= MAX_CONCAVE_ANGLE_RAD || cornerAngle < 0.05) continue;

      // Unit bisector pointing into the smaller (< 180 deg) wedge of the corner
      const bxRaw = d1x + d2x;
      const byRaw = d1y + d2y;
      const bLen = Math.hypot(bxRaw, byRaw);
      if (bLen < 1e-6) continue;
      const bx = bxRaw / bLen;
      const by = byRaw / bLen;

      // A corner is a concave male notch iff the < 180 deg wedge is open trench (outside mirrored)
      const probeEps = Math.min(0.05, Math.min(len1, len2) * 0.25);
      if (isPointInsidePolygonsEvenOdd(cur.x + bx * probeEps, cur.y + by * probeEps, polys)) {
        continue;
      }

      const sinHalf = Math.max(0.15, Math.sin(cornerAngle / 2));
      const distBase = Math.min(
        boundaryOffsetMm / sinHalf,
        Math.max(boundaryOffsetMm * 6, 1.0)
      );
      const maxInward =
        (metrics.mateDepthMm * tanAlpha) / sinHalf + Math.max(0.5, metrics.tipRadiusMm * 2);

      // March from P_base (trench floor corner) inward along -b toward the sharp nose corner
      const rampPts: Array<{ x: number; y: number; z: number }> = [];
      const totalSpan = distBase + maxInward;
      const steps = Math.max(2, Math.ceil(totalSpan / SAMPLE_STEP_MM));

      for (let s = 0; s <= steps; s++) {
        const distFromBase = (totalSpan * s) / steps;
        const tFromVertex = distBase - distFromBase; // +distBase -> 0 -> -maxInward
        const px = cur.x + bx * tFromVertex;
        const py = cur.y + by * tFromVertex;
        const pz = safeDepthAt(px, py);

        if (rampPts.length > 0) {
          const prevPt = rampPts[rampPts.length - 1];
          // Stop immediately if depth stops rising (e.g., crossed a thin-stroke spine)
          if (pz < prevPt.z - 1e-4) {
            break;
          }
          if (pz >= -1e-4) {
            // Interpolate exact Z = 0.0 nose endpoint cleanly
            if (prevPt.z < -1e-4) {
              const frac = (0 - prevPt.z) / Math.max(1e-9, pz - prevPt.z);
              rampPts.push({
                x: prevPt.x + (px - prevPt.x) * frac,
                y: prevPt.y + (py - prevPt.y) * frac,
                z: 0,
              });
            }
            break;
          }
        }
        rampPts.push({ x: px, y: py, z: pz });
      }

      if (rampPts.length < 2) continue;
      // Only emit if the ramp meaningfully climbs shallower than the trench floor
      const startPt = rampPts[0];
      const endPt = rampPts[rampPts.length - 1];
      const xyDist = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);
      if (xyDist < 0.05 || endPt.z - startPt.z < 0.05) continue;

      // Simplify collinear interior samples so each straight concave corner emits a single crisp 3D ramp
      const simplified: Array<{ x: number; y: number; z: number }> = [rampPts[0]];
      for (let k = 1; k < rampPts.length - 1; k++) {
        const a = simplified[simplified.length - 1];
        const m = rampPts[k];
        const b = rampPts[k + 1];
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const abz = b.z - a.z;
        const abLen = Math.hypot(abx, aby, abz);
        if (abLen < 1e-9) continue;
        const t = ((m.x - a.x) * abx + (m.y - a.y) * aby + (m.z - a.z) * abz) / (abLen * abLen);
        const err = Math.hypot(
          m.x - (a.x + abx * t),
          m.y - (a.y + aby * t),
          m.z - (a.z + abz * t)
        );
        if (err > 0.005) {
          simplified.push(m);
        }
      }
      simplified.push(rampPts[rampPts.length - 1]);

      // Respect stepdown across multi-pass Z slices, clipping each pass cleanly to
      // its [passFloorZ, prevFloorZ] band so deeper passes never re-cut shallow air
      const minRampZ = Math.min(...simplified.map((p) => p.z));
      const rampPasses = Math.max(1, Math.ceil(Math.abs(minRampZ) / stepdown));
      for (let pass = 1; pass <= rampPasses; pass++) {
        const passFloorZ = -Math.min(metrics.malePlugDepthMm, pass * stepdown);
        const prevFloorZ =
          pass === 1 ? 0 : -Math.min(metrics.malePlugDepthMm, (pass - 1) * stepdown);

        for (let k = 0; k < simplified.length - 1; k++) {
          const a = simplified[k];
          const b = simplified[k + 1];
          // Skip segments entirely above the previous pass's floor
          if (pass > 1 && a.z >= prevFloorZ - 1e-4 && b.z >= prevFloorZ - 1e-4) continue;

          // Clip upper endpoint to prevFloorZ when climbing past already-finished shallow region
          let endX = b.x;
          let endY = b.y;
          let endZ = b.z;
          if (pass > 1 && a.z < prevFloorZ - 1e-4 && b.z > prevFloorZ + 1e-4) {
            const frac = (prevFloorZ - a.z) / (b.z - a.z);
            endX = a.x + (b.x - a.x) * frac;
            endY = a.y + (b.y - a.y) * frac;
            endZ = prevFloorZ;
          }

          // Split at passFloorZ so deep regions cut level at passFloorZ before ramping up
          if (a.z < passFloorZ - 1e-4 && endZ > passFloorZ + 1e-4) {
            const frac = (passFloorZ - a.z) / (endZ - a.z);
            const midX = a.x + (endX - a.x) * frac;
            const midY = a.y + (endY - a.y) * frac;
            if (Math.hypot(midX - a.x, midY - a.y) > 1e-5) {
              out.push({
                type: MOVE_FEED,
                x1: a.x,
                y1: a.y,
                z1: passFloorZ,
                x2: midX,
                y2: midY,
                z2: passFloorZ,
                feedRate,
              });
            }
            if (Math.hypot(endX - midX, endY - midY, endZ - passFloorZ) > 1e-5) {
              out.push({
                type: MOVE_FEED,
                x1: midX,
                y1: midY,
                z1: passFloorZ,
                x2: endX,
                y2: endY,
                z2: endZ,
                feedRate,
              });
            }
          } else {
            const z1 = Math.max(a.z, passFloorZ);
            const z2 = Math.max(endZ, passFloorZ);
            if (Math.hypot(endX - a.x, endY - a.y, z2 - z1) < 1e-5) continue;
            out.push({
              type: MOVE_FEED,
              x1: a.x,
              y1: a.y,
              z1,
              x2: endX,
              y2: endY,
              z2,
              feedRate,
            });
          }
        }
      }
    }
  }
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
