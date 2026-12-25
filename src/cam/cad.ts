import {
  Contour2D,
  InvertFrameShape,
  InvertRaisedParams,
  ManualHoldingTab,
  Point2D,
  VectorLayer,
} from './types';

export const DEFAULT_LAYER_ID = 'layer-default';

export const LAYER_COLOR_PALETTE = [
  '#facc15', // Amber/Yellow
  '#38bdf8', // Sky Blue
  '#34d399', // Emerald
  '#f472b6', // Pink
  '#a78bfa', // Violet
  '#fb923c', // Orange
  '#2dd4bf', // Teal
  '#f87171', // Red
];

export interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export type AlignAction =
  | 'left'
  | 'center_x'
  | 'right'
  | 'top'
  | 'center_y'
  | 'bottom'
  | 'center_stock';

export type AlignReference = 'auto' | 'selection' | 'stock';

export type DistributeAction = 'horizontal' | 'vertical';

export interface ContourProjection {
  point: Point2D;
  distanceMm: number;
  arcLengthMm: number;
  normalizedT: number;
  segmentIndex: number;
  /** Unit tangent direction along the contour at the projected point */
  tangent: Point2D;
}

/**
 * Pure 2D bounding box of a single contour in mm.
 */
export function getContourBounds(contour: Contour2D): Bounds2D | null {
  if (contour.points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of contour.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return null;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

/**
 * Combined 2D bounding box across a list of contours in mm.
 */
export function getContoursBounds(contours: Contour2D[]): Bounds2D | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of contours) {
    for (const p of c.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

/**
 * Ensures every contour's `layerId` has a corresponding `VectorLayer` entry.
 */
export function syncLayersWithContours(
  existingLayers: VectorLayer[] | undefined,
  contours: Contour2D[]
): VectorLayer[] {
  const layers: VectorLayer[] =
    existingLayers && existingLayers.length > 0
      ? existingLayers.map((l) => ({ ...l }))
      : [
          {
            id: DEFAULT_LAYER_ID,
            name: 'Default',
            visible: true,
            locked: false,
            color: LAYER_COLOR_PALETTE[0],
          },
        ];

  const byId = new Set(layers.map((l) => l.id));

  for (const c of contours) {
    const lid = c.layerId?.trim() || DEFAULT_LAYER_ID;
    if (!byId.has(lid)) {
      byId.add(lid);
      const color = LAYER_COLOR_PALETTE[layers.length % LAYER_COLOR_PALETTE.length];
      const friendlyName = lid
        .replace(/^layer[-_]?/i, '')
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
      layers.push({
        id: lid,
        name: friendlyName || lid,
        visible: true,
        locked: false,
        color,
      });
    }
  }

  return layers;
}

/**
 * Filters contours by layer visibility (any layer marked `visible === false` is excluded).
 */
export function getVisibleContours(
  contours: Contour2D[],
  layers?: VectorLayer[]
): Contour2D[] {
  if (!layers || layers.length === 0) return contours;
  const hiddenIds = new Set<string>();
  for (const layer of layers) {
    if (!layer.visible) hiddenIds.add(layer.id);
  }
  if (hiddenIds.size === 0) return contours;
  return contours.filter((c) => !hiddenIds.has(c.layerId ?? DEFAULT_LAYER_ID));
}

/**
 * Resolves the exact subset of contours an operation should machine, applying:
 * 1. Layer visibility (`layers`),
 * 2. Optional per-operation layer filter (`targetLayerIds`),
 * 3. Optional per-operation contour ID filter (`targetContourIds`).
 */
export function resolveOperationContours(
  contours: Contour2D[],
  layers?: VectorLayer[],
  targetContourIds?: string[],
  targetLayerIds?: string[]
): Contour2D[] {
  let active = getVisibleContours(contours, layers);

  if (targetLayerIds !== undefined) {
    const layerSet = new Set(targetLayerIds);
    active = active.filter((c) => layerSet.has(c.layerId ?? DEFAULT_LAYER_ID));
  }

  if (targetContourIds !== undefined) {
    const idSet = new Set(targetContourIds);
    active = active.filter((c) => idSet.has(c.id));
  }

  return active;
}

/**
 * Ray-casting point-in-polygon test for closed contours.
 */
export function pointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersects =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Computes total polyline/perimeter length of a contour in mm.
 */
export function computeContourLength(contour: Contour2D): number {
  const pts = contour.points;
  if (pts.length < 2) return 0;
  const edgeCount = contour.closed ? pts.length : pts.length - 1;
  let total = 0;
  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

/**
 * Projects a 2D point onto the nearest point on a contour's boundary segments.
 */
export function projectPointOntoContour(
  pt: Point2D,
  contour: Contour2D
): ContourProjection | null {
  const pts = contour.points;
  if (pts.length < 2) return null;

  const edgeCount = contour.closed ? pts.length : pts.length - 1;
  let totalLen = 0;
  const edgeLens: number[] = [];
  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    edgeLens.push(len);
    totalLen += len;
  }

  let bestDistSq = Infinity;
  let bestPoint: Point2D = pts[0];
  let bestArcLen = 0;
  let bestSegIdx = 0;
  let bestTangent: Point2D = { x: 1, y: 0 };

  let acc = 0;
  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-12) {
      t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
    }
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const distSq = (pt.x - px) ** 2 + (pt.y - py) ** 2;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestPoint = { x: px, y: py };
      bestArcLen = acc + edgeLens[i] * t;
      bestSegIdx = i;
      const edgeLen = edgeLens[i];
      bestTangent =
        edgeLen > 1e-9 ? { x: dx / edgeLen, y: dy / edgeLen } : { x: 1, y: 0 };
    }
    acc += edgeLens[i];
  }

  return {
    point: bestPoint,
    distanceMm: Math.sqrt(bestDistSq),
    arcLengthMm: bestArcLen,
    normalizedT: totalLen > 1e-9 ? bestArcLen / totalLen : 0,
    segmentIndex: bestSegIdx,
    tangent: bestTangent,
  };
}

/**
 * Samples a point and unit tangent along a contour at normalized arc-length `t` in [0, 1).
 */
export function sampleContourAtT(
  contour: Contour2D,
  t: number
): { point: Point2D; tangent: Point2D } | null {
  const pts = contour.points;
  if (pts.length < 2) return null;
  const edgeCount = contour.closed ? pts.length : pts.length - 1;
  const totalLen = computeContourLength(contour);
  if (totalLen < 1e-9) {
    return { point: { ...pts[0] }, tangent: { x: 1, y: 0 } };
  }

  const clampedT = contour.closed ? ((t % 1) + 1) % 1 : Math.max(0, Math.min(1, t));
  const targetDist = clampedT * totalLen;
  let acc = 0;

  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (acc + len >= targetDist - 1e-9 || i === edgeCount - 1) {
      const localT = len > 1e-9 ? Math.max(0, Math.min(1, (targetDist - acc) / len)) : 0;
      return {
        point: { x: a.x + dx * localT, y: a.y + dy * localT },
        tangent: len > 1e-9 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 },
      };
    }
    acc += len;
  }

  return { point: { ...pts[0] }, tangent: { x: 1, y: 0 } };
}

/**
 * Generates evenly spaced interactive `ManualHoldingTab` entries along closed contours.
 */
export function generateAutoTabsForContours(
  contours: Contour2D[],
  tabCountPerContour: number,
  tabWidthMm: number,
  tabHeightMm: number
): ManualHoldingTab[] {
  const count = Math.max(0, Math.floor(tabCountPerContour));
  if (count === 0) return [];
  const tabs: ManualHoldingTab[] = [];

  for (const contour of contours) {
    if (!contour.closed || contour.points.length < 3) continue;
    if (computeContourLength(contour) < 1e-3) continue;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const sampled = sampleContourAtT(contour, t);
      if (!sampled) continue;
      tabs.push({
        id: `tab-${contour.id}-${i + 1}`,
        contourId: contour.id,
        x: sampled.point.x,
        y: sampled.point.y,
        widthMm: tabWidthMm,
        heightMm: tabHeightMm,
      });
    }
  }
  return tabs;
}

/**
 * Finds the closest contour to `pt` among candidates (within `maxDistanceMm`).
 */
export function findNearestContour(
  pt: Point2D,
  contours: Contour2D[],
  maxDistanceMm: number,
  closedOnly = false
): { contour: Contour2D; projection: ContourProjection } | null {
  let best: { contour: Contour2D; projection: ContourProjection } | null = null;
  for (const contour of contours) {
    if (closedOnly && !contour.closed) continue;
    const proj = projectPointOntoContour(pt, contour);
    if (!proj) continue;
    if (proj.distanceMm <= maxDistanceMm && (!best || proj.distanceMm < best.projection.distanceMm)) {
      best = { contour, projection: proj };
    }
  }
  return best;
}

/**
 * Applies a point transform `(p) => p'` to all contours whose IDs are in `targetIds`.
 */
export function mapSelectedContours(
  contours: Contour2D[],
  targetIds: Iterable<string>,
  transformPt: (pt: Point2D, contour: Contour2D) => Point2D
): Contour2D[] {
  const idSet = new Set(targetIds);
  if (idSet.size === 0) return contours;
  return contours.map((c) => {
    if (!idSet.has(c.id)) return c;
    return {
      ...c,
      points: c.points.map((p) => transformPt(p, c)),
    };
  });
}

/**
 * Applies a point transform to manual holding tabs attached to contours in `targetIds`.
 */
export function mapManualTabsForContours(
  tabs: ManualHoldingTab[] | undefined,
  targetIds: Iterable<string>,
  transformPt: (pt: Point2D, contourId: string) => Point2D
): ManualHoldingTab[] | undefined {
  if (!tabs || tabs.length === 0) return tabs;
  const idSet = new Set(targetIds);
  if (idSet.size === 0) return tabs;
  return tabs.map((tab) => {
    if (!tab.contourId || !idSet.has(tab.contourId)) return tab;
    const next = transformPt({ x: tab.x, y: tab.y }, tab.contourId);
    return { ...tab, x: next.x, y: next.y };
  });
}

export function translateContours(
  contours: Contour2D[],
  targetIds: string[],
  dxMm: number,
  dyMm: number
): Contour2D[] {
  if (Math.abs(dxMm) < 1e-12 && Math.abs(dyMm) < 1e-12) return contours;
  return mapSelectedContours(contours, targetIds, (p) => ({
    x: p.x + dxMm,
    y: p.y + dyMm,
  }));
}

export function scaleContours(
  contours: Contour2D[],
  targetIds: string[],
  sx: number,
  sy: number,
  pivot?: Point2D
): Contour2D[] {
  const safeSx = Math.abs(sx) < 1e-6 ? (sx < 0 ? -1e-6 : 1e-6) : sx;
  const safeSy = Math.abs(sy) < 1e-6 ? (sy < 0 ? -1e-6 : 1e-6) : sy;
  const idSet = new Set(targetIds);
  const selected = contours.filter((c) => idSet.has(c.id));
  const bounds = getContoursBounds(selected);
  if (!bounds) return contours;

  const px = pivot?.x ?? bounds.cx;
  const py = pivot?.y ?? bounds.cy;

  return mapSelectedContours(contours, idSet, (p) => ({
    x: px + (p.x - px) * safeSx,
    y: py + (p.y - py) * safeSy,
  }));
}

/**
 * Rotates selected contours counter-clockwise by `angleDeg` around `pivot` (defaults to selection center).
 */
export function rotateContours(
  contours: Contour2D[],
  targetIds: string[],
  angleDeg: number,
  pivot?: Point2D
): Contour2D[] {
  if (Math.abs(angleDeg) < 1e-9) return contours;
  const idSet = new Set(targetIds);
  const selected = contours.filter((c) => idSet.has(c.id));
  const bounds = getContoursBounds(selected);
  if (!bounds) return contours;

  const px = pivot?.x ?? bounds.cx;
  const py = pivot?.y ?? bounds.cy;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  return mapSelectedContours(contours, idSet, (p) => {
    const dx = p.x - px;
    const dy = p.y - py;
    return {
      x: px + dx * cos - dy * sin,
      y: py + dx * sin + dy * cos,
    };
  });
}

/**
 * Mirrors selected contours across a vertical line (`axis: 'x'`, horizontal flip left<->right)
 * or horizontal line (`axis: 'y'`, vertical flip top<->bottom) passing through `pivot`.
 */
export function mirrorContours(
  contours: Contour2D[],
  targetIds: string[],
  axis: 'x' | 'y',
  pivot?: Point2D
): Contour2D[] {
  const idSet = new Set(targetIds);
  const selected = contours.filter((c) => idSet.has(c.id));
  const bounds = getContoursBounds(selected);
  if (!bounds) return contours;

  const px = pivot?.x ?? bounds.cx;
  const py = pivot?.y ?? bounds.cy;

  return mapSelectedContours(contours, idSet, (p) =>
    axis === 'x'
      ? { x: 2 * px - p.x, y: p.y }
      : { x: p.x, y: 2 * py - p.y }
  );
}

/**
 * Computes per-contour `(dx, dy)` translations to align selected contours relative to
 * either the selection bounding box or the stock boundaries.
 */
export function computeAlignDeltas(
  contours: Contour2D[],
  targetIds: string[],
  action: AlignAction,
  stockWidthMm: number,
  stockHeightMm: number,
  reference: AlignReference = 'auto'
): Map<string, Point2D> {
  const deltas = new Map<string, Point2D>();
  const idSet = new Set(targetIds);
  const selected = contours.filter((c) => idSet.has(c.id));
  if (selected.length === 0) return deltas;

  const groupBounds = getContoursBounds(selected);
  if (!groupBounds) return deltas;

  if (action === 'center_stock') {
    const dx = stockWidthMm / 2 - groupBounds.cx;
    const dy = stockHeightMm / 2 - groupBounds.cy;
    for (const c of selected) {
      deltas.set(c.id, { x: dx, y: dy });
    }
    return deltas;
  }

  const useStockRef =
    reference === 'stock' || (reference === 'auto' && selected.length === 1);

  const refBounds: Bounds2D = useStockRef
    ? {
        minX: 0,
        minY: 0,
        maxX: stockWidthMm,
        maxY: stockHeightMm,
        width: stockWidthMm,
        height: stockHeightMm,
        cx: stockWidthMm / 2,
        cy: stockHeightMm / 2,
      }
    : groupBounds;

  for (const c of selected) {
    const cb = getContourBounds(c);
    if (!cb) continue;
    let dx = 0;
    let dy = 0;
    switch (action) {
      case 'left':
        dx = refBounds.minX - cb.minX;
        break;
      case 'center_x':
        dx = refBounds.cx - cb.cx;
        break;
      case 'right':
        dx = refBounds.maxX - cb.maxX;
        break;
      case 'bottom':
        dy = refBounds.minY - cb.minY;
        break;
      case 'center_y':
        dy = refBounds.cy - cb.cy;
        break;
      case 'top':
        dy = refBounds.maxY - cb.maxY;
        break;
    }
    deltas.set(c.id, { x: dx, y: dy });
  }

  return deltas;
}

export function alignContours(
  contours: Contour2D[],
  targetIds: string[],
  action: AlignAction,
  stockWidthMm: number,
  stockHeightMm: number,
  reference: AlignReference = 'auto'
): { contours: Contour2D[]; deltas: Map<string, Point2D> } {
  const deltas = computeAlignDeltas(
    contours,
    targetIds,
    action,
    stockWidthMm,
    stockHeightMm,
    reference
  );
  if (deltas.size === 0) return { contours, deltas };

  const next = contours.map((c) => {
    const d = deltas.get(c.id);
    if (!d || (Math.abs(d.x) < 1e-12 && Math.abs(d.y) < 1e-12)) return c;
    return {
      ...c,
      points: c.points.map((p) => ({ x: p.x + d.x, y: p.y + d.y })),
    };
  });
  return { contours: next, deltas };
}

/**
 * Computes per-contour `(dx, dy)` translations to evenly distribute 3+ selected contours
 * horizontally or vertically with uniform spacing between their bounding boxes.
 */
export function computeDistributeDeltas(
  contours: Contour2D[],
  targetIds: string[],
  axis: DistributeAction
): Map<string, Point2D> {
  const deltas = new Map<string, Point2D>();
  const idSet = new Set(targetIds);
  const items: Array<{ contour: Contour2D; bounds: Bounds2D }> = [];

  for (const c of contours) {
    if (!idSet.has(c.id)) continue;
    const b = getContourBounds(c);
    if (b) items.push({ contour: c, bounds: b });
  }
  if (items.length < 3) return deltas;

  if (axis === 'horizontal') {
    items.sort((a, b) => a.bounds.minX - b.bounds.minX);
    const first = items[0].bounds;
    const last = items[items.length - 1].bounds;
    const totalSpan = last.maxX - first.minX;
    const sumWidths = items.reduce((acc, it) => acc + it.bounds.width, 0);
    const gap = (totalSpan - sumWidths) / (items.length - 1);

    let cursorX = first.minX + first.width + gap;
    for (let i = 1; i < items.length - 1; i++) {
      const it = items[i];
      deltas.set(it.contour.id, { x: cursorX - it.bounds.minX, y: 0 });
      cursorX += it.bounds.width + gap;
    }
  } else {
    items.sort((a, b) => a.bounds.minY - b.bounds.minY);
    const first = items[0].bounds;
    const last = items[items.length - 1].bounds;
    const totalSpan = last.maxY - first.minY;
    const sumHeights = items.reduce((acc, it) => acc + it.bounds.height, 0);
    const gap = (totalSpan - sumHeights) / (items.length - 1);

    let cursorY = first.minY + first.height + gap;
    for (let i = 1; i < items.length - 1; i++) {
      const it = items[i];
      deltas.set(it.contour.id, { x: 0, y: cursorY - it.bounds.minY });
      cursorY += it.bounds.height + gap;
    }
  }

  return deltas;
}

export function distributeContours(
  contours: Contour2D[],
  targetIds: string[],
  axis: DistributeAction
): { contours: Contour2D[]; deltas: Map<string, Point2D> } {
  const deltas = computeDistributeDeltas(contours, targetIds, axis);
  if (deltas.size === 0) return { contours, deltas };

  const next = contours.map((c) => {
    const d = deltas.get(c.id);
    if (!d || (Math.abs(d.x) < 1e-12 && Math.abs(d.y) < 1e-12)) return c;
    return {
      ...c,
      points: c.points.map((p) => ({ x: p.x + d.x, y: p.y + d.y })),
    };
  });
  return { contours: next, deltas };
}

/** Reserved contour ID emitted for the automatically generated Invert / Raised outer frame. */
export const INVERT_FRAME_CONTOUR_ID = '__invert-raised-frame__';

/** Default parameters for One-Click Invert / Raised Text mode (millimeters). */
export const DEFAULT_INVERT_RAISED: Required<InvertRaisedParams> = {
  enabled: false,
  frameShape: 'rounded_box',
  marginMm: 8.0,
  cornerRadiusMm: 4.0,
};

/**
 * Generates an outer frame contour (`box`, `rounded_box`, or `circle`) surrounding all closed
 * contours in `contours` with `marginMm` clearance (millimeters).
 * @param contours Active contours in stock coordinates (`mm`).
 * @param params Invert / Raised frame parameters (`mm`).
 * @returns Closed outer frame `Contour2D`, or `null` if no closed contours exist.
 */
export function buildInvertFrameContour(
  contours: Contour2D[],
  params?: InvertRaisedParams
): Contour2D | null {
  const closed = contours.filter((c) => c.closed !== false && c.points.length >= 3);
  if (closed.length === 0) return null;

  const bounds = getContoursBounds(closed);
  if (!bounds) return null;

  const shape: InvertFrameShape = params?.frameShape ?? DEFAULT_INVERT_RAISED.frameShape;
  const margin = Math.max(0.5, params?.marginMm ?? DEFAULT_INVERT_RAISED.marginMm);

  if (shape === 'circle') {
    let maxDist = 0;
    for (const c of closed) {
      for (const p of c.points) {
        const d = Math.hypot(p.x - bounds.cx, p.y - bounds.cy);
        if (d > maxDist) maxDist = d;
      }
    }
    const radius = maxDist + margin;
    const segments = 72;
    const pts: Point2D[] = [];
    for (let i = 0; i < segments; i++) {
      const a = (2 * Math.PI * i) / segments;
      pts.push({
        x: bounds.cx + Math.cos(a) * radius,
        y: bounds.cy + Math.sin(a) * radius,
      });
    }
    return {
      id: INVERT_FRAME_CONTOUR_ID,
      name: 'Raised Artwork Frame (Circle)',
      closed: true,
      points: pts,
    };
  }

  const x0 = bounds.minX - margin;
  const y0 = bounds.minY - margin;
  const x1 = bounds.maxX + margin;
  const y1 = bounds.maxY + margin;

  if (shape === 'rounded_box') {
    const rawR = Math.max(0, params?.cornerRadiusMm ?? DEFAULT_INVERT_RAISED.cornerRadiusMm);
    const r = Math.min(rawR, (x1 - x0) / 2 - 0.01, (y1 - y0) / 2 - 0.01);
    if (r > 0.05) {
      const cornerSegs = 10;
      const pts: Point2D[] = [];
      const corners: Array<{ cx: number; cy: number; start: number; end: number }> = [
        { cx: x1 - r, cy: y0 + r, start: -Math.PI / 2, end: 0 },
        { cx: x1 - r, cy: y1 - r, start: 0, end: Math.PI / 2 },
        { cx: x0 + r, cy: y1 - r, start: Math.PI / 2, end: Math.PI },
        { cx: x0 + r, cy: y0 + r, start: Math.PI, end: (3 * Math.PI) / 2 },
      ];
      for (const corner of corners) {
        for (let i = 0; i <= cornerSegs; i++) {
          const a = corner.start + ((corner.end - corner.start) * i) / cornerSegs;
          pts.push({
            x: corner.cx + Math.cos(a) * r,
            y: corner.cy + Math.sin(a) * r,
          });
        }
      }
      return {
        id: INVERT_FRAME_CONTOUR_ID,
        name: 'Raised Artwork Frame (Rounded Box)',
        closed: true,
        points: pts,
      };
    }
  }

  return {
    id: INVERT_FRAME_CONTOUR_ID,
    name: 'Raised Artwork Frame (Box)',
    closed: true,
    points: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
  };
}

/**
 * Wraps active closed contours inside an automatically generated outer pocket frame when
 * `invertRaised.enabled` is true. Under EvenOdd fill rules (`pocket` and `vcarve` solvers),
 * the background between the frame and artwork (plus nested letter holes like `O`/`A`/`R`)
 * is carved away while the letters/artwork themselves stand proud at `Z = 0.0`.
 * @param contours Active contours in stock coordinates (`mm`).
 * @param params Optional Invert / Raised configuration.
 * @returns Frame-wrapped contours when enabled, or the original `contours` array unchanged.
 */
export function applyInvertRaisedContours(
  contours: Contour2D[],
  params?: InvertRaisedParams
): Contour2D[] {
  if (!params?.enabled) return contours;
  const closed = contours.filter((c) => c.closed !== false && c.points.length >= 3);
  if (closed.length === 0) return contours;
  const frame = buildInvertFrameContour(closed, params);
  if (!frame) return contours;
  return [frame, ...closed];
}
