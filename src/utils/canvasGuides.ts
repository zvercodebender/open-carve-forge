/**
 * Pure-TypeScript 2D CAD ruler tick generation, configurable grid snapping,
 * and smart alignment guide math. All internal coordinates and dimensions are
 * IEEE-754 float64 in millimeters (`mm`); unit conversion to inches (`in`)
 * happens strictly for ruler tick intervals and labels. Zero React/DOM imports.
 */

import { Bounds2D } from '../cam/cad';
import { Point2D } from '../cam/types';
import { DisplayUnit, MM_PER_INCH } from './units';

export interface SnapGridPreset {
  /** Human-readable label shown in the 2D canvas toolbar (e.g. `'1 mm'` or `'1/8"'`). */
  label: string;
  /** Internal grid pitch strictly in millimeters (`mm`). */
  stepMm: number;
}

/** Metric grid-snap pitch presets in millimeters (`mm`). */
export const SNAP_GRID_PRESETS_MM: ReadonlyArray<SnapGridPreset> = [
  { label: '0.5 mm', stepMm: 0.5 },
  { label: '1 mm', stepMm: 1 },
  { label: '5 mm', stepMm: 5 },
  { label: '10 mm', stepMm: 10 },
];

/** Imperial grid-snap pitch presets stored internally in millimeters (`mm`). */
export const SNAP_GRID_PRESETS_IN: ReadonlyArray<SnapGridPreset> = [
  { label: '1/16"', stepMm: MM_PER_INCH / 16 },
  { label: '1/8"', stepMm: MM_PER_INCH / 8 },
  { label: '1/4"', stepMm: MM_PER_INCH / 4 },
  { label: '1/2"', stepMm: MM_PER_INCH / 2 },
];

export interface RulerTick {
  /** Pixel position along the ruler axis (0 = left for X, 0 = top for Y). */
  screenPx: number;
  /** Coordinate relative to active Work Origin in active display unit (`mm` or `in`). */
  valueDisplay: number;
  /** Formatted numeric label for major ticks (empty string for minor ticks). */
  label: string;
  /** Whether this tick is a labeled major graduation. */
  isMajor: boolean;
}

export interface ComputeRulerTicksOptions {
  /** Visible ruler length in CSS pixels (`width` for X, `height` for Y). */
  viewLengthPx: number;
  /** Camera screen offset (`panX` for X, `panY` for Y). */
  panPx: number;
  /** Camera scale in CSS pixels per millimeter (`px/mm`). */
  zoomPxPerMm: number;
  /** Work Origin coordinate along this axis in stock-space millimeters (`mm`). */
  originOffsetMm: number;
  /** Ruler axis (`'x'` increases left->right; `'y'` increases bottom->top in CNC Cartesian). */
  axis: 'x' | 'y';
  /** Display unit for graduations (`'mm'` or `'in'`). */
  unit: DisplayUnit;
  /** Minimum target spacing in pixels between labeled major ticks (default `64`). */
  minMajorSpacingPx?: number;
}

const METRIC_MAJOR_STEPS: ReadonlyArray<{ step: number; subdiv: number }> = [
  { step: 0.5, subdiv: 5 },
  { step: 1, subdiv: 5 },
  { step: 2, subdiv: 4 },
  { step: 5, subdiv: 5 },
  { step: 10, subdiv: 5 },
  { step: 20, subdiv: 4 },
  { step: 25, subdiv: 5 },
  { step: 50, subdiv: 5 },
  { step: 100, subdiv: 5 },
  { step: 200, subdiv: 4 },
  { step: 500, subdiv: 5 },
  { step: 1000, subdiv: 5 },
];

const IMPERIAL_MAJOR_STEPS: ReadonlyArray<{ step: number; subdiv: number }> = [
  { step: 0.0625, subdiv: 2 },
  { step: 0.125, subdiv: 2 },
  { step: 0.25, subdiv: 4 },
  { step: 0.5, subdiv: 4 },
  { step: 1, subdiv: 4 },
  { step: 2, subdiv: 4 },
  { step: 5, subdiv: 5 },
  { step: 10, subdiv: 5 },
  { step: 20, subdiv: 4 },
  { step: 50, subdiv: 5 },
];

/** Formats a ruler tick value cleanly without `-0` or floating-point noise. */
export function formatRulerLabel(value: number): string {
  const clean = Math.abs(value) < 1e-9 ? 0 : value;
  const rounded = Math.round(clean * 10000) / 10000;
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded);
}

/**
 * Generates graduated major and minor ruler ticks zeroed to the active Work Origin
 * (`0` on the ruler aligns exactly with the Work Origin gizmo on the 2D canvas).
 */
export function computeRulerTicks(opts: ComputeRulerTicksOptions): RulerTick[] {
  const {
    viewLengthPx,
    panPx,
    zoomPxPerMm,
    originOffsetMm,
    axis,
    unit,
    minMajorSpacingPx = 64,
  } = opts;

  if (
    !Number.isFinite(viewLengthPx) ||
    viewLengthPx <= 0 ||
    !Number.isFinite(zoomPxPerMm) ||
    zoomPxPerMm <= 1e-6
  ) {
    return [];
  }

  const unitToMm = unit === 'in' ? MM_PER_INCH : 1;
  const pxPerUnit = zoomPxPerMm * unitToMm;
  const candidates = unit === 'in' ? IMPERIAL_MAJOR_STEPS : METRIC_MAJOR_STEPS;

  let chosen = candidates[candidates.length - 1];
  for (const c of candidates) {
    if (c.step * pxPerUnit >= minMajorSpacingPx) {
      chosen = c;
      break;
    }
  }

  const minorStepDisplay = chosen.step / chosen.subdiv;
  const minorStepMm = minorStepDisplay * unitToMm;

  // Visible world coordinate range along this axis (mm)
  const worldA = axis === 'x' ? (0 - panPx) / zoomPxPerMm : (panPx - viewLengthPx) / zoomPxPerMm;
  const worldB = axis === 'x' ? (viewLengthPx - panPx) / zoomPxPerMm : (panPx - 0) / zoomPxPerMm;
  const relMinMm = Math.min(worldA, worldB) - originOffsetMm;
  const relMaxMm = Math.max(worldA, worldB) - originOffsetMm;

  const minIdx = Math.floor(relMinMm / minorStepMm) - 1;
  const maxIdx = Math.ceil(relMaxMm / minorStepMm) + 1;
  const totalCount = maxIdx - minIdx;
  // Cap pathological zoom-out tick counts
  const stride = totalCount > 800 ? Math.ceil(totalCount / 400) : 1;

  const ticks: RulerTick[] = [];
  for (let idx = minIdx; idx <= maxIdx; idx += stride) {
    const isMajor = idx % chosen.subdiv === 0;
    const relMm = idx * minorStepMm;
    const worldMm = originOffsetMm + relMm;
    const screenPx =
      axis === 'x'
        ? panPx + worldMm * zoomPxPerMm
        : panPx - worldMm * zoomPxPerMm;

    if (screenPx < -2 || screenPx > viewLengthPx + 2) continue;

    const valueDisplay = idx * minorStepDisplay;
    ticks.push({
      screenPx,
      valueDisplay: Math.abs(valueDisplay) < 1e-9 ? 0 : valueDisplay,
      label: isMajor ? formatRulerLabel(valueDisplay) : '',
      isMajor,
    });
  }

  return ticks;
}

export type SmartGuideSource = 'stock' | 'origin' | 'contour';

export interface SmartGuideLine {
  /** Guide orientation: `'x'` is a vertical line at `coordMm`; `'y'` is a horizontal line at `coordMm`. */
  axis: 'x' | 'y';
  /** World-space stock coordinate of the alignment line in millimeters (`mm`). */
  coordMm: number;
  /** Perpendicular start coordinate in stock-space millimeters (`mm`). */
  spanStartMm: number;
  /** Perpendicular end coordinate in stock-space millimeters (`mm`). */
  spanEndMm: number;
  /** What geometry triggered this alignment guide. */
  source: SmartGuideSource;
}

export interface ComputeSmartSnapInput {
  /** Original bounding box of the selected contour(s) before dragging (`mm`). */
  origBounds: Bounds2D;
  /** Unsnapped pointer drag delta in millimeters (`mm`). */
  rawDx: number;
  rawDy: number;
  /** Stock footprint dimensions in millimeters (`mm`). */
  stockWidthMm: number;
  stockHeightMm: number;
  /** Active Work Origin in stock-space millimeters (`mm`). */
  originOffset: Point2D;
  /** Bounding boxes of unselected visible sibling contours (`mm`). */
  siblingBounds: ReadonlyArray<Bounds2D>;
  /** Maximum magnetic capture distance in millimeters (`mm`, e.g., `6 / zoom`). */
  snapToleranceMm: number;
  /** Fallback grid-snap pitch in millimeters (`mm`, e.g. `1` or `3.175`). `<= 0` disables grid snap. */
  gridStepMm: number;
  /** Master snap toggle (`false` when Snap is off or user holds `Alt`). */
  snapEnabled: boolean;
}

export interface SmartSnapResult {
  /** Final snapped X translation delta in millimeters (`mm`). */
  dx: number;
  /** Final snapped Y translation delta in millimeters (`mm`). */
  dy: number;
  /** Active visual smart alignment guide lines to render during drag (`mm`). */
  guides: SmartGuideLine[];
}

interface AxisTarget {
  coord: number;
  spanMin: number;
  spanMax: number;
  source: SmartGuideSource;
}

/**
 * Computes smart alignment guide snapping (stock edges/center, Work Origin, and sibling contour
 * edges/centers) with Work-Origin-aligned grid-pitch fallback while dragging contours.
 * All inputs and outputs are strictly in stock-space millimeters (`mm`).
 */
export function computeSmartSnap(input: ComputeSmartSnapInput): SmartSnapResult {
  const {
    origBounds,
    rawDx,
    rawDy,
    stockWidthMm,
    stockHeightMm,
    originOffset,
    siblingBounds,
    snapToleranceMm,
    gridStepMm,
    snapEnabled,
  } = input;

  if (!snapEnabled) {
    return { dx: rawDx, dy: rawDy, guides: [] };
  }

  const tol = Math.max(0, snapToleranceMm);

  const xTargets: AxisTarget[] = [
    { coord: 0, spanMin: 0, spanMax: stockHeightMm, source: 'stock' },
    { coord: stockWidthMm / 2, spanMin: 0, spanMax: stockHeightMm, source: 'stock' },
    { coord: stockWidthMm, spanMin: 0, spanMax: stockHeightMm, source: 'stock' },
    { coord: originOffset.x, spanMin: 0, spanMax: stockHeightMm, source: 'origin' },
  ];
  const yTargets: AxisTarget[] = [
    { coord: 0, spanMin: 0, spanMax: stockWidthMm, source: 'stock' },
    { coord: stockHeightMm / 2, spanMin: 0, spanMax: stockWidthMm, source: 'stock' },
    { coord: stockHeightMm, spanMin: 0, spanMax: stockWidthMm, source: 'stock' },
    { coord: originOffset.y, spanMin: 0, spanMax: stockWidthMm, source: 'origin' },
  ];

  for (const sb of siblingBounds) {
    xTargets.push(
      { coord: sb.minX, spanMin: sb.minY, spanMax: sb.maxY, source: 'contour' },
      { coord: sb.cx, spanMin: sb.minY, spanMax: sb.maxY, source: 'contour' },
      { coord: sb.maxX, spanMin: sb.minY, spanMax: sb.maxY, source: 'contour' }
    );
    yTargets.push(
      { coord: sb.minY, spanMin: sb.minX, spanMax: sb.maxX, source: 'contour' },
      { coord: sb.cy, spanMin: sb.minX, spanMax: sb.maxX, source: 'contour' },
      { coord: sb.maxY, spanMin: sb.minX, spanMax: sb.maxX, source: 'contour' }
    );
  }

  const xAnchors = [origBounds.minX, origBounds.cx, origBounds.maxX];
  const yAnchors = [origBounds.minY, origBounds.cy, origBounds.maxY];

  // Find closest X smart guide
  let bestXDist = tol + 1e-9;
  let bestDx: number | null = null;
  for (const anchor of xAnchors) {
    const pos = anchor + rawDx;
    for (const target of xTargets) {
      const dist = Math.abs(pos - target.coord);
      if (dist < bestXDist) {
        bestXDist = dist;
        bestDx = target.coord - anchor;
      }
    }
  }

  // Find closest Y smart guide
  let bestYDist = tol + 1e-9;
  let bestDy: number | null = null;
  for (const anchor of yAnchors) {
    const pos = anchor + rawDy;
    for (const target of yTargets) {
      const dist = Math.abs(pos - target.coord);
      if (dist < bestYDist) {
        bestYDist = dist;
        bestDy = target.coord - anchor;
      }
    }
  }

  // Fallback to Work-Origin-aligned grid snap along any axis that didn't hit a smart guide
  let finalDx: number;
  if (bestDx !== null) {
    finalDx = bestDx;
  } else if (gridStepMm > 0) {
    const relCx = origBounds.cx + rawDx - originOffset.x;
    const snappedRelCx = Math.round(relCx / gridStepMm) * gridStepMm;
    finalDx = originOffset.x + snappedRelCx - origBounds.cx;
  } else {
    finalDx = rawDx;
  }

  let finalDy: number;
  if (bestDy !== null) {
    finalDy = bestDy;
  } else if (gridStepMm > 0) {
    const relCy = origBounds.cy + rawDy - originOffset.y;
    const snappedRelCy = Math.round(relCy / gridStepMm) * gridStepMm;
    finalDy = originOffset.y + snappedRelCy - origBounds.cy;
  } else {
    finalDy = rawDy;
  }

  // Collect deduplicated active guide lines matching the final snapped selection bounds
  const guides: SmartGuideLine[] = [];
  const nextMinX = origBounds.minX + finalDx;
  const nextCx = origBounds.cx + finalDx;
  const nextMaxX = origBounds.maxX + finalDx;
  const nextMinY = origBounds.minY + finalDy;
  const nextCy = origBounds.cy + finalDy;
  const nextMaxY = origBounds.maxY + finalDy;

  const eps = 1e-3;
  if (bestDx !== null) {
    const seenX = new Map<string, SmartGuideLine>();
    for (const anchorVal of [nextMinX, nextCx, nextMaxX]) {
      for (const t of xTargets) {
        if (Math.abs(anchorVal - t.coord) <= eps) {
          const key = t.coord.toFixed(3);
          const spanStart = Math.min(nextMinY, t.spanMin);
          const spanEnd = Math.max(nextMaxY, t.spanMax);
          const existing = seenX.get(key);
          if (existing) {
            existing.spanStartMm = Math.min(existing.spanStartMm, spanStart);
            existing.spanEndMm = Math.max(existing.spanEndMm, spanEnd);
            if (t.source === 'origin' || (t.source === 'contour' && existing.source === 'stock')) {
              existing.source = t.source;
            }
          } else {
            seenX.set(key, {
              axis: 'x',
              coordMm: t.coord,
              spanStartMm: spanStart,
              spanEndMm: spanEnd,
              source: t.source,
            });
          }
        }
      }
    }
    guides.push(...seenX.values());
  }

  if (bestDy !== null) {
    const seenY = new Map<string, SmartGuideLine>();
    for (const anchorVal of [nextMinY, nextCy, nextMaxY]) {
      for (const t of yTargets) {
        if (Math.abs(anchorVal - t.coord) <= eps) {
          const key = t.coord.toFixed(3);
          const spanStart = Math.min(nextMinX, t.spanMin);
          const spanEnd = Math.max(nextMaxX, t.spanMax);
          const existing = seenY.get(key);
          if (existing) {
            existing.spanStartMm = Math.min(existing.spanStartMm, spanStart);
            existing.spanEndMm = Math.max(existing.spanEndMm, spanEnd);
            if (t.source === 'origin' || (t.source === 'contour' && existing.source === 'stock')) {
              existing.source = t.source;
            }
          } else {
            seenY.set(key, {
              axis: 'y',
              coordMm: t.coord,
              spanStartMm: spanStart,
              spanEndMm: spanEnd,
              source: t.source,
            });
          }
        }
      }
    }
    guides.push(...seenY.values());
  }

  return { dx: finalDx, dy: finalDy, guides };
}
