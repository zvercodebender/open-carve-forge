/**
 * Pure TypeScript Two-Sided Job Flip (symmetric alignment dowel pins + back-side mirroring)
 * and XY Job Tiling (Liang-Barsky Z-interpolating segment clipping into indexed per-tile
 * toolpaths) for OpenCarveForge.
 *
 * All geometric coordinates and dimensions are IEEE-754 float64 in millimeters (`mm`) with
 * `Z = 0.0` at top-of-stock. Zero DOM, React, or Three.js dependencies.
 */

import { tessellateArcSegment } from './arcs';
import {
  Contour2D,
  HeightmapGrid,
  JobConfig,
  JobTilingParams,
  ManualHoldingTab,
  MOVE_ARC,
  MOVE_FEED,
  MOVE_RAPID,
  Point2D,
  ToolBit,
  ToolpathSegment,
  TwoSidedFlipParams,
} from './types';

export const DEFAULT_TWO_SIDED_FLIP: TwoSidedFlipParams = {
  enabled: false,
  flipAxis: 'x',
  activeSide: 'top',
  includeAlignmentPins: true,
  pinCount: 3,
  pinDiameterMm: 6.35,
  pinDepthMm: 10.0,
  pinInsetMm: 12.0,
};

export const DEFAULT_JOB_TILING: JobTilingParams = {
  enabled: false,
  tileWidthMm: 300.0,
  tileHeightMm: 300.0,
  overlapMm: 5.0,
  originMode: 'per_tile',
};

/**
 * Resolves optional `TwoSidedFlipParams` against safe millimeter defaults and bounds.
 * @param raw Optional user configuration (`mm`).
 * @returns Sanitized `TwoSidedFlipParams` in millimeters (`mm`).
 */
export function resolveTwoSidedFlipParams(
  raw?: Partial<TwoSidedFlipParams>
): TwoSidedFlipParams {
  const pinCount: 2 | 3 | 4 =
    raw?.pinCount === 2 || raw?.pinCount === 3 || raw?.pinCount === 4
      ? raw.pinCount
      : DEFAULT_TWO_SIDED_FLIP.pinCount;
  return {
    enabled: Boolean(raw?.enabled),
    flipAxis: raw?.flipAxis === 'y' ? 'y' : 'x',
    activeSide: raw?.activeSide === 'bottom' ? 'bottom' : 'top',
    includeAlignmentPins: raw?.includeAlignmentPins ?? DEFAULT_TWO_SIDED_FLIP.includeAlignmentPins,
    pinCount,
    pinDiameterMm:
      typeof raw?.pinDiameterMm === 'number' && Number.isFinite(raw.pinDiameterMm)
        ? Math.max(1.0, Math.min(50.0, raw.pinDiameterMm))
        : DEFAULT_TWO_SIDED_FLIP.pinDiameterMm,
    pinDepthMm:
      typeof raw?.pinDepthMm === 'number' && Number.isFinite(raw.pinDepthMm)
        ? Math.max(0.5, Math.min(100.0, raw.pinDepthMm))
        : DEFAULT_TWO_SIDED_FLIP.pinDepthMm,
    pinInsetMm:
      typeof raw?.pinInsetMm === 'number' && Number.isFinite(raw.pinInsetMm)
        ? Math.max(2.0, Math.min(200.0, raw.pinInsetMm))
        : DEFAULT_TWO_SIDED_FLIP.pinInsetMm,
  };
}

/**
 * Resolves optional `JobTilingParams` against safe millimeter defaults and bounds.
 * @param raw Optional user configuration (`mm`).
 * @returns Sanitized `JobTilingParams` in millimeters (`mm`).
 */
export function resolveJobTilingParams(raw?: Partial<JobTilingParams>): JobTilingParams {
  const tileWidthMm =
    typeof raw?.tileWidthMm === 'number' && Number.isFinite(raw.tileWidthMm)
      ? Math.max(10.0, Math.min(5000.0, raw.tileWidthMm))
      : DEFAULT_JOB_TILING.tileWidthMm;
  const tileHeightMm =
    typeof raw?.tileHeightMm === 'number' && Number.isFinite(raw.tileHeightMm)
      ? Math.max(10.0, Math.min(5000.0, raw.tileHeightMm))
      : DEFAULT_JOB_TILING.tileHeightMm;
  const maxOverlap = Math.min(tileWidthMm, tileHeightMm) * 0.4;
  const overlapMm =
    typeof raw?.overlapMm === 'number' && Number.isFinite(raw.overlapMm)
      ? Math.max(0.0, Math.min(maxOverlap, raw.overlapMm))
      : Math.min(DEFAULT_JOB_TILING.overlapMm, maxOverlap);

  return {
    enabled: Boolean(raw?.enabled),
    tileWidthMm,
    tileHeightMm,
    overlapMm,
    originMode: raw?.originMode === 'stock' ? 'stock' : 'per_tile',
  };
}

/**
 * Computes mirror-symmetric alignment dowel pin center coordinates in stock space (`mm`).
 * The point set is strictly invariant under reflection across the stock flip centerline:
 * - `flipAxis === 'x'`: reflection `(x, y) -> (stockWidthMm - x, y)`
 * - `flipAxis === 'y'`: reflection `(x, y) -> (x, stockHeightMm - y)`
 *
 * The 3-pin layout places 2 symmetric pins on one side and 1 pin on the flip centerline at the
 * opposite end, preventing accidental 180° backwards board flips while remaining mirror-symmetric.
 *
 * @param stockWidthMm Stock width along X in millimeters (`mm`).
 * @param stockHeightMm Stock height along Y in millimeters (`mm`).
 * @param params Two-sided flip parameters (`mm`).
 * @returns Array of `(x, y)` pin center positions in stock coordinates (`mm`).
 */
export function computeAlignmentPinPositions(
  stockWidthMm: number,
  stockHeightMm: number,
  params: TwoSidedFlipParams
): Point2D[] {
  const cfg = resolveTwoSidedFlipParams(params);
  const safeW = Number.isFinite(stockWidthMm) && stockWidthMm > 0 ? stockWidthMm : 0;
  const safeH = Number.isFinite(stockHeightMm) && stockHeightMm > 0 ? stockHeightMm : 0;
  if (safeW === 0 || safeH === 0) return [];
  const halfW = safeW / 2;
  const halfH = safeH / 2;
  const minSafeInset = cfg.pinDiameterMm / 2;
  const insetX = Math.max(0, Math.min(Math.max(cfg.pinInsetMm, minSafeInset), halfW * 0.45));
  const insetY = Math.max(0, Math.min(Math.max(cfg.pinInsetMm, minSafeInset), halfH * 0.45));

  if (cfg.pinCount === 2) {
    return cfg.flipAxis === 'x'
      ? [
          { x: insetX, y: halfH },
          { x: safeW - insetX, y: halfH },
        ]
      : [
          { x: halfW, y: insetY },
          { x: halfW, y: safeH - insetY },
        ];
  }

  if (cfg.pinCount === 3) {
    return cfg.flipAxis === 'x'
      ? [
          { x: insetX, y: insetY },
          { x: safeW - insetX, y: insetY },
          { x: halfW, y: safeH - insetY },
        ]
      : [
          { x: insetX, y: insetY },
          { x: insetX, y: safeH - insetY },
          { x: safeW - insetX, y: halfH },
        ];
  }

  // 4 symmetric corner pins
  return [
    { x: insetX, y: insetY },
    { x: safeW - insetX, y: insetY },
    { x: safeW - insetX, y: safeH - insetY },
    { x: insetX, y: safeH - insetY },
  ];
}

/**
 * Mirrors all 2D contours across the stock centerline for bottom-side machining so features
 * align identically with the top side after flipping the board around `flipAxis`.
 * @param contours Input contours in stock space (`mm`).
 * @param stockWidthMm Stock width in millimeters (`mm`).
 * @param stockHeightMm Stock height in millimeters (`mm`).
 * @param flipAxis Flip axis (`'x'` reflects X across `W/2`; `'y'` reflects Y across `H/2`).
 * @returns Mirrored copy of `contours` (winding reversed for closed contours to preserve cut direction).
 */
export function mirrorContoursForBackSide(
  contours: Contour2D[],
  stockWidthMm: number,
  stockHeightMm: number,
  flipAxis: 'x' | 'y'
): Contour2D[] {
  return contours.map((c) => {
    const mirroredPts = c.points.map((p) =>
      flipAxis === 'x'
        ? { x: stockWidthMm - p.x, y: p.y }
        : { x: p.x, y: stockHeightMm - p.y }
    );
    return {
      ...c,
      points: c.closed !== false ? mirroredPts.reverse() : mirroredPts,
    };
  });
}

/**
 * Mirrors manual holding tab positions in stock coordinates (`mm`) across the configured flip axis.
 * @param tabs Manual holding tabs in stock space (`mm`).
 * @param stockWidthMm Stock width in millimeters (`mm`).
 * @param stockHeightMm Stock height in millimeters (`mm`).
 * @param flipAxis Flip axis (`'x'` reflects X across `W/2`; `'y'` reflects Y across `H/2`).
 * @returns Mirrored copy of `tabs` in stock coordinates (`mm`).
 */
export function mirrorManualTabsForBackSide(
  tabs: ManualHoldingTab[],
  stockWidthMm: number,
  stockHeightMm: number,
  flipAxis: 'x' | 'y'
): ManualHoldingTab[] {
  return tabs.map((tab) =>
    flipAxis === 'x'
      ? { ...tab, x: stockWidthMm - tab.x }
      : { ...tab, y: stockHeightMm - tab.y }
  );
}

/**
 * Mirrors a 3D relief `HeightmapGrid` across `flipAxis` so bottom-side relief carvings align
 * identically with top-side geometry after flipping the stock (`Z = 0.0` at top-of-stock, `mm`).
 * @param heightmap Source heightmap grid (`mm`).
 * @param flipAxis Flip axis (`'x'` mirrors columns left-to-right; `'y'` mirrors rows bottom-to-top).
 * @returns Mirrored copy of `heightmap` with a newly allocated `Float32Array` buffer.
 */
export function mirrorHeightmapForBackSide(
  heightmap: HeightmapGrid,
  flipAxis: 'x' | 'y'
): HeightmapGrid {
  const { width, height, data } = heightmap;
  const mirrored = new Float32Array(data.length);

  for (let row = 0; row < height; row++) {
    const dstRow = flipAxis === 'y' ? height - 1 - row : row;
    const srcRowOffset = row * width;
    const dstRowOffset = dstRow * width;
    for (let col = 0; col < width; col++) {
      const dstCol = flipAxis === 'x' ? width - 1 - col : col;
      mirrored[dstRowOffset + dstCol] = data[srcRowOffset + col];
    }
  }

  return {
    ...heightmap,
    data: mirrored,
  };
}

/**
 * Returns a mirrored copy of `job` for bottom-side machining, consistently reflecting:
 * - `job.contours` (reversing closed-loop winding while preserving open-stroke direction),
 * - `job.profileTabs.manualTabs` and every `job.operations[*].profileTabs.manualTabs`, and
 * - `job.heightmap` (for two-sided 3D relief jobs).
 * All coordinates remain in millimeters (`mm`) with `Z = 0.0` at top-of-stock.
 *
 * @param job Source job configuration (`mm`).
 * @param flipAxis Flip axis (`'x'` reflects X across `W/2`; `'y'` reflects Y across `H/2`).
 * @returns Mirrored `JobConfig` ready for bottom-side toolpath generation.
 */
export function mirrorJobForBackSide(job: JobConfig, flipAxis: 'x' | 'y'): JobConfig {
  const mirroredContours = mirrorContoursForBackSide(
    job.contours,
    job.stockWidthMm,
    job.stockHeightMm,
    flipAxis
  );

  const mirroredProfileTabs =
    job.profileTabs?.manualTabs && job.profileTabs.manualTabs.length > 0
      ? {
          ...job.profileTabs,
          manualTabs: mirrorManualTabsForBackSide(
            job.profileTabs.manualTabs,
            job.stockWidthMm,
            job.stockHeightMm,
            flipAxis
          ),
        }
      : job.profileTabs;

  const mirroredOperations = job.operations?.map((op) =>
    op.profileTabs?.manualTabs && op.profileTabs.manualTabs.length > 0
      ? {
          ...op,
          profileTabs: {
            ...op.profileTabs,
            manualTabs: mirrorManualTabsForBackSide(
              op.profileTabs.manualTabs,
              job.stockWidthMm,
              job.stockHeightMm,
              flipAxis
            ),
          },
        }
      : op
  );

  const mirroredHeightmap = job.heightmap
    ? mirrorHeightmapForBackSide(job.heightmap, flipAxis)
    : undefined;

  return {
    ...job,
    contours: mirroredContours,
    profileTabs: mirroredProfileTabs,
    operations: mirroredOperations,
    heightmap: mirroredHeightmap,
  };
}

/**
 * Resolves the active machining side for `job.twoSidedFlip` and returns either the original
 * `job` (when two-sided flip is disabled or `activeSide === 'top'`) or a mirrored copy via
 * `mirrorJobForBackSide` (when `enabled === true` and `activeSide === 'bottom'`).
 *
 * @param job Input job configuration (`mm`).
 * @returns Oriented `JobConfig` ready for solver dispatch.
 */
export function orientJobForTwoSidedFlip(job: JobConfig): JobConfig {
  if (!job.twoSidedFlip?.enabled) return job;
  if (
    !Number.isFinite(job.stockWidthMm) ||
    job.stockWidthMm <= 0 ||
    !Number.isFinite(job.stockHeightMm) ||
    job.stockHeightMm <= 0
  ) {
    return job;
  }
  const flipCfg = resolveTwoSidedFlipParams(job.twoSidedFlip);
  if (flipCfg.activeSide !== 'bottom') return job;
  return mirrorJobForBackSide(job, flipCfg.flipAxis);
}

/**
 * Translates 3D relief toolpath segments by the residual margin between a heightmap's
 * physical footprint (`(width - 1) * pixelSizeMm × (height - 1) * pixelSizeMm`) and the
 * full stock dimensions when machining the bottom side of a two-sided flip job.
 *
 * Because `solveRelief()` always anchors heightmap cell `(0, 0)` at stock `(0, 0)`,
 * mirroring the heightmap grid alone reflects pixels within `[0, maxX] × [0, maxY]`.
 * Shifting by `(stockWidthMm - maxX, 0)` for `flipAxis === 'x'` (or `(0, stockHeightMm - maxY)`
 * for `flipAxis === 'y'`) maps every relief point `x` to exact stock reflection `stockWidthMm - x`
 * (or `stockHeightMm - y`) even when the relief is smaller than or asymmetric on the stock (`mm`).
 *
 * @param segments Relief toolpath segments in stock coordinates (`mm`).
 * @param job Oriented job configuration containing `heightmap`, `stockWidthMm`, `stockHeightMm`, and `twoSidedFlip` (`mm`).
 * @returns Aligned relief segments in stock coordinates (`mm`).
 */
export function alignMirroredReliefSegments(
  segments: ToolpathSegment[],
  job: JobConfig
): ToolpathSegment[] {
  if (
    segments.length === 0 ||
    !job.heightmap ||
    !job.twoSidedFlip?.enabled ||
    !Number.isFinite(job.stockWidthMm) ||
    !Number.isFinite(job.stockHeightMm)
  ) {
    return segments;
  }
  const flipCfg = resolveTwoSidedFlipParams(job.twoSidedFlip);
  if (flipCfg.activeSide !== 'bottom') return segments;

  const hmMaxX = Math.max(0, (job.heightmap.width - 1) * job.heightmap.pixelSizeMm);
  const hmMaxY = Math.max(0, (job.heightmap.height - 1) * job.heightmap.pixelSizeMm);
  const shiftX = flipCfg.flipAxis === 'x' ? job.stockWidthMm - hmMaxX : 0;
  const shiftY = flipCfg.flipAxis === 'y' ? job.stockHeightMm - hmMaxY : 0;
  if (Math.abs(shiftX) < 1e-9 && Math.abs(shiftY) < 1e-9) return segments;

  return segments.map((seg) => ({
    ...seg,
    x1: seg.x1 + shiftX,
    y1: seg.y1 + shiftY,
    x2: seg.x2 + shiftX,
    y2: seg.y2 + shiftY,
    cx: seg.cx !== undefined ? seg.cx + shiftX : undefined,
    cy: seg.cy !== undefined ? seg.cy + shiftY : undefined,
  }));
}

/**
 * Generates pure-TypeScript GRBL-ready cutting segments (`MOVE_FEED` / `MOVE_ARC`) for drilling
 * or helically boring symmetric alignment dowel pin holes down to `-params.pinDepthMm` (`mm`).
 *
 * - When `pinDiameterMm <= tool.diameterMm + 0.05`: peck-drills straight down in `stepdownMm`
 *   increments with chip-clearing retracts to `Z = +1.0 mm` (clamped by `safeZMm`).
 * - When `pinDiameterMm > tool.diameterMm + 0.05`: bores each hole via smooth 3D helical `G2`
 *   circular arcs at bore radius `(pinDiameterMm - tool.diameterMm) / 2`, finishing with a full
 *   flat-bottom cleanup circle at `-pinDepthMm`.
 *
 * @param job Base job config (`stockWidthMm`, `stockHeightMm`, `safeZMm` in `mm`).
 * @param params Two-sided flip settings (`mm`).
 * @param drillTool Active end mill / drill bit used for dowel holes (`mm`, `mm/min`).
 * @returns Raw toolpath segments in stock coordinates (`mm`, `Z <= 0.0` for cuts).
 */
export function generateAlignmentPinSegments(
  job: Pick<JobConfig, 'stockWidthMm' | 'stockHeightMm' | 'safeZMm'>,
  params: TwoSidedFlipParams,
  drillTool: ToolBit
): ToolpathSegment[] {
  const cfg = resolveTwoSidedFlipParams(params);
  const pins = computeAlignmentPinPositions(job.stockWidthMm, job.stockHeightMm, cfg);
  if (pins.length === 0) return [];

  const targetDepth = cfg.pinDepthMm;
  const stepdown = Math.max(0.25, drillTool.stepdownMm);
  const boreRadius = (cfg.pinDiameterMm - drillTool.diameterMm) / 2;
  const retractPeckZ = Math.min(job.safeZMm, 1.0);
  const out: ToolpathSegment[] = [];

  for (const pin of pins) {
    if (boreRadius <= 0.025) {
      // Peck-drill exact bit-diameter dowel hole
      const passes = Math.max(1, Math.ceil(targetDepth / stepdown));
      let curZ = 0;
      for (let p = 1; p <= passes; p++) {
        const nextZ = -Math.min(targetDepth, p * stepdown);
        out.push({
          type: MOVE_FEED,
          x1: pin.x,
          y1: pin.y,
          z1: curZ,
          x2: pin.x,
          y2: pin.y,
          z2: nextZ,
          feedRate: drillTool.plungeRateMmMin,
        });
        if (p < passes) {
          // Chip-clearing vertical retract above stock before next peck
          out.push({
            type: MOVE_RAPID,
            x1: pin.x,
            y1: pin.y,
            z1: nextZ,
            x2: pin.x,
            y2: pin.y,
            z2: retractPeckZ,
            feedRate: 1000,
          });
          curZ = retractPeckZ;
        }
      }
    } else {
      // Helical G2 circular bore down to -targetDepth, split into 180° half-arcs for GRBL accuracy
      const revolutions = Math.max(1, Math.ceil(targetDepth / stepdown));
      const zStepHalf = targetDepth / (revolutions * 2);
      const startX = pin.x + boreRadius;
      const oppX = pin.x - boreRadius;
      const boreFeed = Math.min(drillTool.feedRateMmMin, drillTool.plungeRateMmMin * 1.5);
      let zCur = 0;

      for (let rev = 0; rev < revolutions; rev++) {
        const zMid = Math.max(-targetDepth, zCur - zStepHalf);
        const zEnd = Math.max(-targetDepth, zCur - 2 * zStepHalf);
        out.push({
          type: MOVE_ARC,
          x1: startX,
          y1: pin.y,
          z1: zCur,
          x2: oppX,
          y2: pin.y,
          z2: zMid,
          cx: pin.x,
          cy: pin.y,
          clockwise: true,
          feedRate: boreFeed,
        });
        out.push({
          type: MOVE_ARC,
          x1: oppX,
          y1: pin.y,
          z1: zMid,
          x2: startX,
          y2: pin.y,
          z2: zEnd,
          cx: pin.x,
          cy: pin.y,
          clockwise: true,
          feedRate: boreFeed,
        });
        zCur = zEnd;
      }

      // Flat bottom cleanup circle at -targetDepth
      out.push({
        type: MOVE_ARC,
        x1: startX,
        y1: pin.y,
        z1: -targetDepth,
        x2: oppX,
        y2: pin.y,
        z2: -targetDepth,
        cx: pin.x,
        cy: pin.y,
        clockwise: true,
        feedRate: drillTool.feedRateMmMin,
      });
      out.push({
        type: MOVE_ARC,
        x1: oppX,
        y1: pin.y,
        z1: -targetDepth,
        x2: startX,
        y2: pin.y,
        z2: -targetDepth,
        cx: pin.x,
        cy: pin.y,
        clockwise: true,
        feedRate: drillTool.feedRateMmMin,
      });
    }
  }

  return out;
}

export interface TileBox {
  /** Zero-based column index along X. */
  col: number;
  /** Zero-based row index along Y. */
  row: number;
  /** Total columns in tile grid. */
  cols: number;
  /** Total rows in tile grid. */
  rows: number;
  /** Human-readable tile label (e.g. `R1C1`, `R1C2`). */
  label: string;
  /** Nominal board-index origin X in stock coordinates (`col * tileWidthMm`, in `mm`). */
  originXMm: number;
  /** Nominal board-index origin Y in stock coordinates (`row * tileHeightMm`, in `mm`). */
  originYMm: number;
  /** Actual stock span covered by this tile along X in millimeters (`mm`; shorter on non-divisible final columns). */
  tileSpanXMm: number;
  /** Actual stock span covered by this tile along Y in millimeters (`mm`; shorter on non-divisible final rows). */
  tileSpanYMm: number;
  /** Inclusive clipping bounds (including half-overlap margins) in stock space (`mm`). */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Computes the indexed XY tile grid covering `[0, stockWidthMm] × [0, stockHeightMm]` (`mm`).
 * Adjacent tiles share `overlapMm` along shared internal seams so cuts join cleanly.
 * @param stockWidthMm Stock width in millimeters (`mm`).
 * @param stockHeightMm Stock height in millimeters (`mm`).
 * @param params XY tiling configuration (`mm`).
 * @returns Ordered row-major array of `TileBox` descriptors.
 */
export function computeTileGrid(
  stockWidthMm: number,
  stockHeightMm: number,
  params: JobTilingParams
): TileBox[] {
  const cfg = resolveJobTilingParams(params);
  const safeW =
    Number.isFinite(stockWidthMm) && stockWidthMm > 0 ? stockWidthMm : cfg.tileWidthMm;
  const safeH =
    Number.isFinite(stockHeightMm) && stockHeightMm > 0 ? stockHeightMm : cfg.tileHeightMm;
  const cols = Math.max(1, Math.ceil((safeW - 1e-6) / cfg.tileWidthMm));
  const rows = Math.max(1, Math.ceil((safeH - 1e-6) / cfg.tileHeightMm));
  const halfOverlap = cfg.overlapMm / 2;
  const tiles: TileBox[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const originXMm = col * cfg.tileWidthMm;
      const originYMm = row * cfg.tileHeightMm;
      const tileSpanXMm = Math.min(cfg.tileWidthMm, Math.max(0, safeW - originXMm));
      const tileSpanYMm = Math.min(cfg.tileHeightMm, Math.max(0, safeH - originYMm));
      const minX = col === 0 ? -Infinity : Math.max(0, originXMm - halfOverlap);
      const maxX = col === cols - 1 ? Infinity : originXMm + cfg.tileWidthMm + halfOverlap;
      const minY = row === 0 ? -Infinity : Math.max(0, originYMm - halfOverlap);
      const maxY = row === rows - 1 ? Infinity : originYMm + cfg.tileHeightMm + halfOverlap;

      tiles.push({
        col,
        row,
        cols,
        rows,
        label: `R${row + 1}C${col + 1}`,
        originXMm,
        originYMm,
        tileSpanXMm,
        tileSpanYMm,
        minX,
        maxX,
        minY,
        maxY,
      });
    }
  }

  return tiles;
}

function clampToTileBound(value: number, min: number, max: number): number {
  let clamped = value;
  if (Number.isFinite(min) && clamped < min) clamped = min;
  if (Number.isFinite(max) && clamped > max) clamped = max;
  return clamped;
}

/**
 * Clips a single 3D linear segment `(x1, y1, z1) -> (x2, y2, z2)` against an axis-aligned
 * 2D tile box `[minX, maxX] × [minY, maxY]` using exact Liang-Barsky clipping with linear Z
 * interpolation (`mm`, `Z = 0.0` at top-of-stock).
 *
 * Safeguards:
 * - Rejects segments containing any non-finite (`NaN`/`Infinity`) coordinates.
 * - Uses strict parameter bounds (`0 <= t0 <= t1 <= 1`) without corner-graze overshoot.
 * - Clamps surviving finite endpoints onto `[minX, maxX] × [minY, maxY]` to prevent IEEE-754
 *   rounding drift across tile seams.
 * - Preserves vertical-only cutting moves (such as peck-drilled alignment pins) whose `(x, y)`
 *   lies inside the tile box.
 *
 * @param seg Source linear segment in stock coordinates (`mm`).
 * @param box Target tile clipping bounds (`mm`).
 * @returns Clipped `MOVE_FEED` segment in stock coordinates (`mm`), or `null` if outside/degenerate.
 */
export function clipLinearSegmentToBox(
  seg: ToolpathSegment,
  box: TileBox
): ToolpathSegment | null {
  if (
    !Number.isFinite(seg.x1) ||
    !Number.isFinite(seg.y1) ||
    !Number.isFinite(seg.z1) ||
    !Number.isFinite(seg.x2) ||
    !Number.isFinite(seg.y2) ||
    !Number.isFinite(seg.z2)
  ) {
    return null;
  }

  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;

  const clipAxis = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) {
      return q >= -1e-9;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (Number.isFinite(box.minX) && !clipAxis(-dx, seg.x1 - box.minX)) return null;
  if (Number.isFinite(box.maxX) && !clipAxis(dx, box.maxX - seg.x1)) return null;
  if (Number.isFinite(box.minY) && !clipAxis(-dy, seg.y1 - box.minY)) return null;
  if (Number.isFinite(box.maxY) && !clipAxis(dy, box.maxY - seg.y1)) return null;

  const clampedT0 = Math.max(0, Math.min(1, t0));
  const clampedT1 = Math.max(0, Math.min(1, t1));
  if (clampedT1 < clampedT0) return null;

  const nx1 = clampToTileBound(seg.x1 + dx * clampedT0, box.minX, box.maxX);
  const ny1 = clampToTileBound(seg.y1 + dy * clampedT0, box.minY, box.maxY);
  const nz1 = seg.z1 + (seg.z2 - seg.z1) * clampedT0;
  const nx2 = clampToTileBound(seg.x1 + dx * clampedT1, box.minX, box.maxX);
  const ny2 = clampToTileBound(seg.y1 + dy * clampedT1, box.minY, box.maxY);
  const nz2 = seg.z1 + (seg.z2 - seg.z1) * clampedT1;

  if (Math.hypot(nx2 - nx1, ny2 - ny1, nz2 - nz1) < 1e-6) return null;

  return {
    type: MOVE_FEED,
    x1: nx1,
    y1: ny1,
    z1: nz1,
    x2: nx2,
    y2: ny2,
    z2: nz2,
    feedRate: seg.feedRate,
  };
}

function isArcCompletelyInsideBox(seg: ToolpathSegment, box: TileBox): boolean {
  if (
    seg.cx === undefined ||
    seg.cy === undefined ||
    !Number.isFinite(seg.x1) ||
    !Number.isFinite(seg.y1) ||
    !Number.isFinite(seg.x2) ||
    !Number.isFinite(seg.y2) ||
    !Number.isFinite(seg.cx) ||
    !Number.isFinite(seg.cy)
  ) {
    return false;
  }
  const r = Math.hypot(seg.x1 - seg.cx, seg.y1 - seg.cy);
  if (!Number.isFinite(r) || r <= 1e-6) return false;
  const aMinX = seg.cx - r;
  const aMaxX = seg.cx + r;
  const aMinY = seg.cy - r;
  const aMaxY = seg.cy + r;
  return (
    (!Number.isFinite(box.minX) || aMinX >= box.minX - 1e-6) &&
    (!Number.isFinite(box.maxX) || aMaxX <= box.maxX + 1e-6) &&
    (!Number.isFinite(box.minY) || aMinY >= box.minY - 1e-6) &&
    (!Number.isFinite(box.maxY) || aMaxY <= box.maxY + 1e-6)
  );
}

/**
 * Identifies synthetic vertical plunges and inter-pass Z-stepdowns inserted by
 * `withSafeTransitions` (so they are cleanly re-emitted per tile only when the following
 * cutting move survives clipping), while preserving genuine vertical peck-drilling cuts
 * (such as alignment dowel holes, which are followed by rapid retracts rather than lateral cuts).
 */
function isTransitionApproachPlunge(segments: ToolpathSegment[], index: number): boolean {
  const seg = segments[index];
  if (seg.type !== MOVE_FEED) return false;
  if (Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) >= 1e-5) return false;
  if (seg.z2 >= seg.z1) return false;
  const next = segments[index + 1];
  if (!next || next.type === MOVE_RAPID) return false;
  const connectsToNext =
    Math.hypot(next.x1 - seg.x2, next.y1 - seg.y2) < 1e-4 &&
    Math.abs(next.z1 - seg.z2) < 1e-4;
  if (!connectsToNext) return false;

  // 1. Any vertical plunge/step-down immediately preceding a lateral XY cut (or arc)
  const nextHasLateralMove =
    next.type === MOVE_ARC || Math.hypot(next.x2 - next.x1, next.y2 - next.y1) > 1e-4;
  if (nextHasLateralMove) return true;

  // 2. Air-only approach plunge above/to Z=0 immediately preceding a vertical peck drill
  return seg.z1 > 1e-4 && seg.z2 >= -1e-4;
}

/**
 * Clips cutting segments (`MOVE_FEED` and `MOVE_ARC`) strictly to `box`, discarding rapid
 * transitions and synthetic approach/step-down plunges (re-injected safely per tile by
 * `withSafeTransitions`), while preserving genuine vertical peck-drilling moves.
 * Arcs lying completely inside the tile remain `MOVE_ARC`; arcs straddling a tile boundary
 * are tessellated and clipped cleanly with exact Z interpolation (`mm`).
 *
 * When `shiftOrigin` is `true`, translates all surviving coordinates by `(-box.originXMm, -box.originYMm)`.
 *
 * @param segments Source toolpath segments in stock coordinates (`mm`).
 * @param box Target tile bounding box (`mm`).
 * @param shiftOrigin Shift coordinates to tile-local `(0, 0)` origin when `true`.
 * @returns Clipped cutting segments ready for `withSafeTransitions` + GRBL emission.
 */
export function clipSegmentsToTileBox(
  segments: ToolpathSegment[],
  box: TileBox,
  shiftOrigin: boolean
): ToolpathSegment[] {
  const shiftX = shiftOrigin ? box.originXMm : 0;
  const shiftY = shiftOrigin ? box.originYMm : 0;
  const out: ToolpathSegment[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.type === MOVE_RAPID) continue;
    if (isTransitionApproachPlunge(segments, i)) continue;

    if (seg.type === MOVE_ARC && seg.cx !== undefined && seg.cy !== undefined) {
      if (
        !Number.isFinite(seg.x1) ||
        !Number.isFinite(seg.y1) ||
        !Number.isFinite(seg.z1) ||
        !Number.isFinite(seg.x2) ||
        !Number.isFinite(seg.y2) ||
        !Number.isFinite(seg.z2) ||
        !Number.isFinite(seg.cx) ||
        !Number.isFinite(seg.cy)
      ) {
        continue;
      }
      if (isArcCompletelyInsideBox(seg, box)) {
        out.push({
          ...seg,
          x1: seg.x1 - shiftX,
          y1: seg.y1 - shiftY,
          x2: seg.x2 - shiftX,
          y2: seg.y2 - shiftY,
          cx: seg.cx - shiftX,
          cy: seg.cy - shiftY,
        });
      } else {
        const chords = tessellateArcSegment(seg, 0.1);
        for (const ch of chords) {
          const clipped = clipLinearSegmentToBox(ch, box);
          if (clipped) {
            out.push({
              ...clipped,
              x1: clipped.x1 - shiftX,
              y1: clipped.y1 - shiftY,
              x2: clipped.x2 - shiftX,
              y2: clipped.y2 - shiftY,
            });
          }
        }
      }
      continue;
    }

    const clipped = clipLinearSegmentToBox(seg, box);
    if (clipped) {
      out.push({
        ...clipped,
        x1: clipped.x1 - shiftX,
        y1: clipped.y1 - shiftY,
        x2: clipped.x2 - shiftX,
        y2: clipped.y2 - shiftY,
      });
    }
  }

  return out;
}
