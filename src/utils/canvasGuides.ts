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

const METRIC_BASES: ReadonlyArray<{ mantissa: number; subdiv: number }> = [
  { mantissa: 1, subdiv: 5 },
  { mantissa: 2, subdiv: 4 },
  { mantissa: 5, subdiv: 5 },
];

const IMPERIAL_SUB_UNIT_STEPS: ReadonlyArray<{ step: number; subdiv: number }> = [
  { step: 0.015625, subdiv: 2 }, // 1/64"
  { step: 0.03125, subdiv: 2 },  // 1/32"
  { step: 0.0625, subdiv: 2 },   // 1/16"
  { step: 0.125, subdiv: 2 },    // 1/8"
  { step: 0.25, subdiv: 4 },     // 1/4"
  { step: 0.5, subdiv: 4 },      // 1/2"
];

/**
 * Selects a clean major ruler step and minor subdivision count for any positive zoom level,
 * scaling smoothly across arbitrary orders of magnitude (sub-millimeter zoom-in to 100,000+ mm zoom-out).
 */
function pickRulerStep(
  pxPerUnit: number,
  unit: DisplayUnit,
  minMajorSpacingPx: number
): { step: number; subdiv: number } {
  const minUnits = minMajorSpacingPx / pxPerUnit;

  if (unit === 'in' && minUnits < 1) {
    for (const c of IMPERIAL_SUB_UNIT_STEPS) {
      if (c.step >= minUnits) return c;
    }
    return { step: 1, subdiv: 4 };
  }

  const exp = Math.floor(Math.log10(Math.max(1e-6, minUnits)));
  const scale = Math.pow(10, exp);
  for (const base of METRIC_BASES) {
    const candidate = base.mantissa * scale;
    if (candidate >= minUnits - 1e-12) {
      return { step: candidate, subdiv: base.subdiv };
    }
  }
  return { step: 10 * scale, subdiv: 5 };
}

/** Formats a ruler tick value cleanly without `-0`, trailing noise, or scientific notation clutter. */
export function formatRulerLabel(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const clean = Math.abs(value) < 1e-9 ? 0 : value;
  const rounded = Math.round(clean * 10000) / 10000;
  if (Math.abs(rounded) >= 1_000_000) {
    return `${(rounded / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded);
}

/**
 * Generates graduated major and minor ruler ticks zeroed to the active Work Origin
 * (`0` on the ruler aligns exactly with the Work Origin gizmo on the 2D canvas).
 * Handles arbitrary zoom levels (extreme zoom-in or zoom-out) in bounded O(ticks) time
 * and safely returns `[]` on invalid/non-finite inputs.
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
    !Number.isFinite(panPx) ||
    !Number.isFinite(originOffsetMm) ||
    !Number.isFinite(zoomPxPerMm) ||
    zoomPxPerMm <= 1e-6 ||
    !Number.isFinite(minMajorSpacingPx) ||
    minMajorSpacingPx <= 0
  ) {
    return [];
  }

  const unitToMm = unit === 'in' ? MM_PER_INCH : 1;
  const pxPerUnit = zoomPxPerMm * unitToMm;
  const chosen = pickRulerStep(pxPerUnit, unit, minMajorSpacingPx);

  const minorStepDisplay = chosen.step / chosen.subdiv;
  const minorStepMm = minorStepDisplay * unitToMm;
  if (!Number.isFinite(minorStepMm) || minorStepMm <= 0) return [];

  // Visible world coordinate range along this axis (mm)
  const worldA = axis === 'x' ? (0 - panPx) / zoomPxPerMm : (panPx - viewLengthPx) / zoomPxPerMm;
  const worldB = axis === 'x' ? (viewLengthPx - panPx) / zoomPxPerMm : (panPx - 0) / zoomPxPerMm;
  const relMinMm = Math.min(worldA, worldB) - originOffsetMm;
  const relMaxMm = Math.max(worldA, worldB) - originOffsetMm;

  const minIdx = Math.floor(relMinMm / minorStepMm) - 1;
  const maxIdx = Math.ceil(relMaxMm / minorStepMm) + 1;
  if (!Number.isFinite(minIdx) || !Number.isFinite(maxIdx) || maxIdx < minIdx) {
    return [];
  }

  // Hard upper bound for safety even on extreme synthetic viewports (keeping major alignment exact)
  const rawSpan = maxIdx - minIdx;
  const stepIdx = rawSpan > 600 ? chosen.subdiv * Math.ceil(rawSpan / (600 * chosen.subdiv)) : 1;
  const firstIdx =
    stepIdx > 1 ? Math.ceil(minIdx / chosen.subdiv) * chosen.subdiv : minIdx;

  const ticks: RulerTick[] = [];
  for (let idx = firstIdx; idx <= maxIdx; idx += stepIdx) {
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

function isFiniteBounds(b: Bounds2D | null | undefined): b is Bounds2D {
  return Boolean(
    b &&
      Number.isFinite(b.minX) &&
      Number.isFinite(b.maxX) &&
      Number.isFinite(b.minY) &&
      Number.isFinite(b.maxY) &&
      Number.isFinite(b.cx) &&
      Number.isFinite(b.cy)
  );
}

/**
 * Computes smart alignment guide snapping (stock edges/center, Work Origin, and sibling contour
 * edges/centers) with Work-Origin-aligned grid-pitch fallback while dragging contours.
 * Guards against non-finite inputs, prefers center-to-center / nearest-neighbor alignment on
 * distance ties, and deduplicates guides cleanly on complex multi-contour designs.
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

  const safeRawDx = Number.isFinite(rawDx) ? rawDx : 0;
  const safeRawDy = Number.isFinite(rawDy) ? rawDy : 0;

  if (!snapEnabled || !isFiniteBounds(origBounds)) {
    return { dx: safeRawDx, dy: safeRawDy, guides: [] };
  }

  const tol = Number.isFinite(snapToleranceMm) ? Math.max(0, snapToleranceMm) : 0;
  const safeGridStep = Number.isFinite(gridStepMm) && gridStepMm > 0 ? gridStepMm : 0;
  const safeOriginX = Number.isFinite(originOffset.x) ? originOffset.x : 0;
  const safeOriginY = Number.isFinite(originOffset.y) ? originOffset.y : 0;
  const safeStockW = Number.isFinite(stockWidthMm) && stockWidthMm > 0 ? stockWidthMm : 0;
  const safeStockH = Number.isFinite(stockHeightMm) && stockHeightMm > 0 ? stockHeightMm : 0;

  const xTargets: AxisTarget[] = [];
  const yTargets: AxisTarget[] = [];

  if (safeStockW > 0 && safeStockH > 0) {
    xTargets.push(
      { coord: 0, spanMin: 0, spanMax: safeStockH, source: 'stock' },
      { coord: safeStockW / 2, spanMin: 0, spanMax: safeStockH, source: 'stock' },
      { coord: safeStockW, spanMin: 0, spanMax: safeStockH, source: 'stock' }
    );
    yTargets.push(
      { coord: 0, spanMin: 0, spanMax: safeStockW, source: 'stock' },
      { coord: safeStockH / 2, spanMin: 0, spanMax: safeStockW, source: 'stock' },
      { coord: safeStockH, spanMin: 0, spanMax: safeStockW, source: 'stock' }
    );
  }
  xTargets.push({ coord: safeOriginX, spanMin: 0, spanMax: safeStockH, source: 'origin' });
  yTargets.push({ coord: safeOriginY, spanMin: 0, spanMax: safeStockW, source: 'origin' });

  for (const sb of siblingBounds) {
    if (!isFiniteBounds(sb)) continue;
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

  // Anchor priority: center (idx 1) breaks ties over outer edges when equidistant
  const xAnchors: Array<{ val: number; isCenter: boolean }> = [
    { val: origBounds.cx, isCenter: true },
    { val: origBounds.minX, isCenter: false },
    { val: origBounds.maxX, isCenter: false },
  ];
  const yAnchors: Array<{ val: number; isCenter: boolean }> = [
    { val: origBounds.cy, isCenter: true },
    { val: origBounds.minY, isCenter: false },
    { val: origBounds.maxY, isCenter: false },
  ];

  // Find closest X smart guide (on distance ties within 1e-4 mm, prefer center anchor & closer perpendicular span)
  let bestXDist = tol + 1e-9;
  let bestXPerp = Infinity;
  let bestDx: number | null = null;
  const rawCy = origBounds.cy + safeRawDy;
  for (const anchor of xAnchors) {
    const pos = anchor.val + safeRawDx;
    for (const target of xTargets) {
      // Avoid noisy snapping of non-center edges to an isolated Work Origin that isn't a stock edge/center
      if (
        target.source === 'origin' &&
        !anchor.isCenter &&
        Math.abs(target.coord) > 1e-4 &&
        Math.abs(target.coord - safeStockW / 2) > 1e-4 &&
        Math.abs(target.coord - safeStockW) > 1e-4
      ) {
        continue;
      }
      const dist = Math.abs(pos - target.coord);
      const perp =
        rawCy < target.spanMin
          ? target.spanMin - rawCy
          : rawCy > target.spanMax
            ? rawCy - target.spanMax
            : 0;
      if (
        dist < bestXDist - 1e-4 ||
        (Math.abs(dist - bestXDist) <= 1e-4 && perp < bestXPerp)
      ) {
        bestXDist = dist;
        bestXPerp = perp;
        bestDx = target.coord - anchor.val;
      }
    }
  }

  // Find closest Y smart guide
  let bestYDist = tol + 1e-9;
  let bestYPerp = Infinity;
  let bestDy: number | null = null;
  const rawCx = origBounds.cx + safeRawDx;
  for (const anchor of yAnchors) {
    const pos = anchor.val + safeRawDy;
    for (const target of yTargets) {
      if (
        target.source === 'origin' &&
        !anchor.isCenter &&
        Math.abs(target.coord) > 1e-4 &&
        Math.abs(target.coord - safeStockH / 2) > 1e-4 &&
        Math.abs(target.coord - safeStockH) > 1e-4
      ) {
        continue;
      }
      const dist = Math.abs(pos - target.coord);
      const perp =
        rawCx < target.spanMin
          ? target.spanMin - rawCx
          : rawCx > target.spanMax
            ? rawCx - target.spanMax
            : 0;
      if (
        dist < bestYDist - 1e-4 ||
        (Math.abs(dist - bestYDist) <= 1e-4 && perp < bestYPerp)
      ) {
        bestYDist = dist;
        bestYPerp = perp;
        bestDy = target.coord - anchor.val;
      }
    }
  }

  // Fallback to Work-Origin-aligned grid snap along any axis that didn't hit a smart guide
  let finalDx: number;
  if (bestDx !== null) {
    finalDx = bestDx;
  } else if (safeGridStep > 0) {
    const relCx = origBounds.cx + safeRawDx - safeOriginX;
    const snappedRelCx = Math.round(relCx / safeGridStep) * safeGridStep;
    finalDx = safeOriginX + snappedRelCx - origBounds.cx;
  } else {
    finalDx = safeRawDx;
  }

  let finalDy: number;
  if (bestDy !== null) {
    finalDy = bestDy;
  } else if (safeGridStep > 0) {
    const relCy = origBounds.cy + safeRawDy - safeOriginY;
    const snappedRelCy = Math.round(relCy / safeGridStep) * safeGridStep;
    finalDy = safeOriginY + snappedRelCy - origBounds.cy;
  } else {
    finalDy = safeRawDy;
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
