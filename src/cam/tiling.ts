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
  JobConfig,
  JobTilingParams,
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
  const halfW = stockWidthMm / 2;
  const halfH = stockHeightMm / 2;
  const insetX = Math.min(cfg.pinInsetMm, Math.max(1.0, halfW * 0.45));
  const insetY = Math.min(cfg.pinInsetMm, Math.max(1.0, halfH * 0.45));

  if (cfg.pinCount === 2) {
    return cfg.flipAxis === 'x'
      ? [
          { x: insetX, y: halfH },
          { x: stockWidthMm - insetX, y: halfH },
        ]
      : [
          { x: halfW, y: insetY },
          { x: halfW, y: stockHeightMm - insetY },
        ];
  }

  if (cfg.pinCount === 3) {
    return cfg.flipAxis === 'x'
      ? [
          { x: insetX, y: insetY },
          { x: stockWidthMm - insetX, y: insetY },
          { x: halfW, y: stockHeightMm - insetY },
        ]
      : [
          { x: insetX, y: insetY },
          { x: insetX, y: stockHeightMm - insetY },
          { x: stockWidthMm - insetX, y: halfH },
        ];
  }

  // 4 symmetric corner pins
  return [
    { x: insetX, y: insetY },
    { x: stockWidthMm - insetX, y: insetY },
    { x: stockWidthMm - insetX, y: stockHeightMm - insetY },
    { x: insetX, y: stockHeightMm - insetY },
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
  const cols = Math.max(1, Math.ceil((stockWidthMm - 1e-6) / cfg.tileWidthMm));
  const rows = Math.max(1, Math.ceil((stockHeightMm - 1e-6) / cfg.tileHeightMm));
  const halfOverlap = cfg.overlapMm / 2;
  const tiles: TileBox[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const originXMm = col * cfg.tileWidthMm;
      const originYMm = row * cfg.tileHeightMm;
      const minX = col === 0 ? -Infinity : Math.max(0, originXMm - halfOverlap);
      const maxX =
        col === cols - 1 ? Infinity : Math.min(stockWidthMm, originXMm + cfg.tileWidthMm + halfOverlap);
      const minY = row === 0 ? -Infinity : Math.max(0, originYMm - halfOverlap);
      const maxY =
        row === rows - 1 ? Infinity : Math.min(stockHeightMm, originYMm + cfg.tileHeightMm + halfOverlap);

      tiles.push({
        col,
        row,
        cols,
        rows,
        label: `R${row + 1}C${col + 1}`,
        originXMm,
        originYMm,
        minX,
        maxX,
        minY,
        maxY,
      });
    }
  }

  return tiles;
}

/**
 * Clips a single 3D linear segment `(x1, y1, z1) -> (x2, y2, z2)` against an axis-aligned
 * 2D tile box `[minX, maxX] × [minY, maxY]` using exact Liang-Barsky clipping with linear Z
 * interpolation (`mm`). Returns `null` when completely outside the tile box.
 */
function clipLinearSegmentToBox(
  seg: ToolpathSegment,
  box: TileBox
): ToolpathSegment | null {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;

  const clipAxis = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) {
      return q >= -1e-6;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1 + 1e-9) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0 - 1e-9) return false;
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

  const nx1 = seg.x1 + dx * clampedT0;
  const ny1 = seg.y1 + dy * clampedT0;
  const nz1 = seg.z1 + (seg.z2 - seg.z1) * clampedT0;
  const nx2 = seg.x1 + dx * clampedT1;
  const ny2 = seg.y1 + dy * clampedT1;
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
  if (seg.cx === undefined || seg.cy === undefined) return false;
  const r = Math.hypot(seg.x1 - seg.cx, seg.y1 - seg.cy);
  const aMinX = seg.cx - r;
  const aMaxX = seg.cx + r;
  const aMinY = seg.cy - r;
  const aMaxY = seg.cy + r;
  return (
    (!Number.isFinite(box.minX) || aMinX >= box.minX - 1e-4) &&
    (!Number.isFinite(box.maxX) || aMaxX <= box.maxX + 1e-4) &&
    (!Number.isFinite(box.minY) || aMinY >= box.minY - 1e-4) &&
    (!Number.isFinite(box.maxY) || aMaxY <= box.maxY + 1e-4)
  );
}

/**
 * Clips cutting segments (`MOVE_FEED` and `MOVE_ARC`) strictly to `box`, discarding rapid
 * transitions (re-injected safely per tile by `withSafeTransitions`). Arcs lying completely
 * inside the tile remain `MOVE_ARC`; arcs straddling a tile boundary are tessellated and
 * clipped cleanly with exact Z interpolation (`mm`).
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

  for (const seg of segments) {
    if (seg.type === MOVE_RAPID) continue;

    // Skip pure vertical plunge segments from prior transitions (withSafeTransitions re-emits them per tile)
    if (
      seg.type === MOVE_FEED &&
      Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) < 1e-5 &&
      seg.z1 >= -1e-4 &&
      seg.z2 < seg.z1
    ) {
      continue;
    }

    if (seg.type === MOVE_ARC && seg.cx !== undefined && seg.cy !== undefined) {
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
