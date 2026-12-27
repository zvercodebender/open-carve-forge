import {
  EndType,
  inflatePaths,
  JoinType,
  Paths64,
} from 'clipper2-ts';
import {
  MutableCursor2D,
  orderClosedLoopsNearestNeighbor,
  orderOpenChainsNearestNeighbor,
  partitionPaths64IntoRegions,
  rotateClosedLoop,
} from './optimize';
import {
  CleanupPassDirection,
  MOVE_FEED,
  ToolBit,
  ToolpathSegment,
} from './types';

const MAX_OFFSET_RINGS = 500;
const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;
const MIN_SPAN_MM = 0.01;

interface EdgeMm {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface ScanSpan2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function paths64ToEdgesMm(paths: Paths64, scale: number): {
  edges: EdgeMm[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const edges: EdgeMm[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const path of paths) {
    if (path.length < 3) continue;
    for (let i = 0; i < path.length; i++) {
      const a = path[i];
      const b = path[(i + 1) % path.length];
      const x1 = a.x / scale;
      const y1 = a.y / scale;
      const x2 = b.x / scale;
      const y2 = b.y / scale;
      if (x1 < minX) minX = x1;
      if (x1 > maxX) maxX = x1;
      if (y1 < minY) minY = y1;
      if (y1 > maxY) maxY = y1;
      if (Math.hypot(x2 - x1, y2 - y1) >= 1e-6) {
        edges.push({ x1, y1, x2, y2 });
      }
    }
  }

  return { edges, minX, maxX, minY, maxY };
}

/**
 * Generates serpentine horizontal (`X`-axis) EvenOdd scanline spans clipped strictly
 * inside `paths` (automatically skipping holes/islands).
 * @param paths Normalized Clipper2 polygon region (`Paths64`).
 * @param stepoverMm Distance between parallel scanlines in millimeters (`mm`).
 * @param scale Clipper2 integer scaling factor (units per `mm`, default `1000`).
 * @returns Ordered 2D line spans in millimeters (`mm`).
 */
export function generateHorizontalScanlines(
  paths: Paths64,
  stepoverMm: number,
  scale = 1000
): ScanSpan2D[] {
  const { edges, minY, maxY } = paths64ToEdgesMm(paths, scale);
  if (edges.length === 0 || !Number.isFinite(minY)) return [];

  const step = Math.max(0.05, stepoverMm);
  const ys: number[] = [];
  if (maxY - minY <= step) {
    ys.push((minY + maxY) / 2);
  } else {
    for (let y = minY + step * 0.5; y < maxY - 1e-6; y += step) {
      ys.push(y);
    }
  }

  const spans: ScanSpan2D[] = [];
  ys.forEach((y, lineIdx) => {
    const xs: number[] = [];
    for (const e of edges) {
      // Strict half-open interval prevents vertex double-counting under EvenOdd fill rule
      if ((e.y1 <= y && e.y2 > y) || (e.y2 <= y && e.y1 > y)) {
        const t = (y - e.y1) / (e.y2 - e.y1);
        xs.push(e.x1 + t * (e.x2 - e.x1));
      }
    }
    if (xs.length < 2) return;
    xs.sort((a, b) => a - b);

    const lineSpans: ScanSpan2D[] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = xs[i];
      const xb = xs[i + 1];
      if (xb - xa >= MIN_SPAN_MM) {
        lineSpans.push({ x1: xa, y1: y, x2: xb, y2: y });
      }
    }

    // Serpentine reversal on odd rows reduces rapid air-travel
    if (lineIdx % 2 === 1) {
      lineSpans.reverse();
      for (const s of lineSpans) {
        spans.push({ x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1 });
      }
    } else {
      spans.push(...lineSpans);
    }
  });

  return spans;
}

/**
 * Generates serpentine vertical (`Y`-axis) EvenOdd scanline spans clipped strictly
 * inside `paths` (automatically skipping holes/islands).
 * @param paths Normalized Clipper2 polygon region (`Paths64`).
 * @param stepoverMm Distance between parallel scanlines in millimeters (`mm`).
 * @param scale Clipper2 integer scaling factor (units per `mm`, default `1000`).
 * @returns Ordered 2D line spans in millimeters (`mm`).
 */
export function generateVerticalScanlines(
  paths: Paths64,
  stepoverMm: number,
  scale = 1000
): ScanSpan2D[] {
  const { edges, minX, maxX } = paths64ToEdgesMm(paths, scale);
  if (edges.length === 0 || !Number.isFinite(minX)) return [];

  const step = Math.max(0.05, stepoverMm);
  const xs: number[] = [];
  if (maxX - minX <= step) {
    xs.push((minX + maxX) / 2);
  } else {
    for (let x = minX + step * 0.5; x < maxX - 1e-6; x += step) {
      xs.push(x);
    }
  }

  const spans: ScanSpan2D[] = [];
  xs.forEach((x, lineIdx) => {
    const ys: number[] = [];
    for (const e of edges) {
      if ((e.x1 <= x && e.x2 > x) || (e.x2 <= x && e.x1 > x)) {
        const t = (x - e.x1) / (e.x2 - e.x1);
        ys.push(e.y1 + t * (e.y2 - e.y1));
      }
    }
    if (ys.length < 2) return;
    ys.sort((a, b) => a - b);

    const lineSpans: ScanSpan2D[] = [];
    for (let i = 0; i + 1 < ys.length; i += 2) {
      const ya = ys[i];
      const yb = ys[i + 1];
      if (yb - ya >= MIN_SPAN_MM) {
        lineSpans.push({ x1: x, y1: ya, x2: x, y2: yb });
      }
    }

    if (lineIdx % 2 === 1) {
      lineSpans.reverse();
      for (const s of lineSpans) {
        spans.push({ x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1 });
      }
    } else {
      spans.push(...lineSpans);
    }
  });

  return spans;
}

function emitClosedPaths(
  paths: Paths64,
  z: number,
  feedRate: number,
  scale: number,
  out: ToolpathSegment[],
  cursor?: MutableCursor2D
): void {
  const validPaths = paths.filter((p) => p.length >= 3);
  if (validPaths.length === 0) return;

  const activeCursor: MutableCursor2D =
    cursor ??
    (out.length > 0
      ? { x: out[out.length - 1].x2, y: out[out.length - 1].y2 }
      : { x: validPaths[0][0].x / scale, y: validPaths[0][0].y / scale });

  const ordered = orderClosedLoopsNearestNeighbor(
    validPaths,
    (path) => path.map((pt) => ({ x: pt.x / scale, y: pt.y / scale })),
    activeCursor,
    true
  );

  for (const { item: path, entryIndex } of ordered) {
    const rotated = rotateClosedLoop(path, entryIndex);
    for (let i = 0; i < rotated.length; i++) {
      const p1 = rotated[i];
      const p2 = rotated[(i + 1) % rotated.length];
      const x1 = p1.x / scale;
      const y1 = p1.y / scale;
      const x2 = p2.x / scale;
      const y2 = p2.y / scale;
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

function emitOrderedScanSpansAtZ(
  spans: ReadonlyArray<ScanSpan2D>,
  z: number,
  feedRateMmMin: number,
  out: ToolpathSegment[],
  cursor: MutableCursor2D
): void {
  if (spans.length === 0) return;
  const ordered = orderOpenChainsNearestNeighbor(
    spans,
    (s) => ({ start: { x: s.x1, y: s.y1 }, end: { x: s.x2, y: s.y2 } }),
    cursor,
    true
  );

  for (const { item: s, reversed } of ordered) {
    out.push({
      type: MOVE_FEED,
      x1: reversed ? s.x2 : s.x1,
      y1: reversed ? s.y2 : s.y1,
      z1: z,
      x2: reversed ? s.x1 : s.x2,
      y2: reversed ? s.y1 : s.y2,
      z2: z,
      feedRate: feedRateMmMin,
    });
  }
}

/**
 * Emits flat-bottom clearing moves at a single Z level (`z <= 0`, `mm`) inside `region`
 * using the chosen `CleanupPassDirection` (`concentric`, `linear_x`, `linear_y`, or `crosshatch`).
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 * @param region Normalized Clipper2 clearing region (`Paths64`).
 * @param z Cutting Z elevation in millimeters (`mm`, `Z <= 0.0`).
 * @param stepoverMm Lateral pass spacing in millimeters (`mm`).
 * @param feedRateMmMin Horizontal cutting feed rate in `mm/min`.
 * @param direction Clearing pass direction (`'concentric'`, `'linear_x'`, `'linear_y'`, `'crosshatch'`).
 * @param joinType Clipper2 join style for concentric offsets.
 * @param out Destination segment array to append to.
 * @param options Optional `skipOuterBoundary` (when caller already traced `region` perimeter) and `scale`.
 */
export function emitFlatClearingAtZ(
  region: Paths64,
  z: number,
  stepoverMm: number,
  feedRateMmMin: number,
  direction: CleanupPassDirection,
  joinType: JoinType,
  out: ToolpathSegment[],
  options?: { skipOuterBoundary?: boolean; scale?: number }
): void {
  if (region.length === 0) return;
  const scale = options?.scale ?? 1000;
  const skipOuter = Boolean(options?.skipOuterBoundary);
  const step = Math.max(0.25, stepoverMm);
  const cursor: MutableCursor2D =
    out.length > 0
      ? { x: out[out.length - 1].x2, y: out[out.length - 1].y2 }
      : { x: region[0][0].x / scale, y: region[0][0].y / scale };

  if (direction === 'concentric') {
    const arcTol = ARC_TOLERANCE_MM * scale;
    const startK = skipOuter ? 1 : 0;
    const subRegions = partitionPaths64IntoRegions(region, scale);
    const orderedSubRegions = orderClosedLoopsNearestNeighbor(
      subRegions,
      (sub) => sub[0].map((pt) => ({ x: pt.x / scale, y: pt.y / scale })),
      cursor,
      true
    );
    for (const { item: subRegion } of orderedSubRegions) {
      for (let k = startK; k < MAX_OFFSET_RINGS; k++) {
        const ring =
          k === 0
            ? subRegion
            : inflatePaths(
                subRegion,
                -k * step * scale,
                joinType,
                EndType.Polygon,
                MITER_LIMIT,
                arcTol
              );
        if (ring.length === 0) break;
        emitClosedPaths(ring, z, feedRateMmMin, scale, out, cursor);
      }
    }
    return;
  }

  if (direction === 'linear_x' || direction === 'crosshatch') {
    const hSpans = generateHorizontalScanlines(region, step, scale);
    emitOrderedScanSpansAtZ(hSpans, z, feedRateMmMin, out, cursor);
  }
  if (direction === 'linear_y' || direction === 'crosshatch') {
    const vSpans = generateVerticalScanlines(region, step, scale);
    emitOrderedScanSpansAtZ(vSpans, z, feedRateMmMin, out, cursor);
  }

  // Trace region perimeter once to clean scanline edge scallops (unless caller already traced it)
  if (!skipOuter) {
    emitClosedPaths(region, z, feedRateMmMin, scale, out, cursor);
  }
}

/**
 * Emits multi-pass flat-bottom clearing across Z stepdowns down to `-targetDepthMm` (`mm`)
 * using the configured `CleanupPassDirection`. Precomputes 2D rings or scanlines once and
 * replays them across every Z pass for fast, deterministic output.
 * @param region Normalized Clipper2 clearing region (`Paths64`).
 * @param targetDepthMm Positive target clearing depth in millimeters (`mm`).
 * @param tool Active clearing tool (`diameterMm`, `stepdownMm`, `stepoverRatio`, `feedRateMmMin`).
 * @param direction Clearing pass direction (`'concentric'`, `'linear_x'`, `'linear_y'`, `'crosshatch'`).
 * @param joinType Clipper2 join style for concentric offsets.
 * @param out Destination segment array to append to.
 * @param options Optional `skipOuterBoundary` and `scale`.
 */
export function emitFlatClearingMultiPass(
  region: Paths64,
  targetDepthMm: number,
  tool: ToolBit,
  direction: CleanupPassDirection,
  joinType: JoinType,
  out: ToolpathSegment[],
  options?: { skipOuterBoundary?: boolean; scale?: number }
): void {
  if (region.length === 0 || targetDepthMm <= 0) return;
  const scale = options?.scale ?? 1000;
  const skipOuter = Boolean(options?.skipOuterBoundary);
  const stepdown = Math.max(0.2, tool.stepdownMm);
  const stepover = Math.max(0.25, tool.diameterMm * Math.max(0.05, tool.stepoverRatio));
  const passes = Math.max(1, Math.ceil(targetDepthMm / stepdown));
  const cursor: MutableCursor2D =
    out.length > 0
      ? { x: out[out.length - 1].x2, y: out[out.length - 1].y2 }
      : { x: region[0][0].x / scale, y: region[0][0].y / scale };

  if (direction === 'concentric') {
    const arcTol = ARC_TOLERANCE_MM * scale;
    const startK = skipOuter ? 1 : 0;
    const subRegions = partitionPaths64IntoRegions(region, scale);
    const orderedSubRegions = orderClosedLoopsNearestNeighbor(
      subRegions,
      (sub) => sub[0].map((pt) => ({ x: pt.x / scale, y: pt.y / scale })),
      cursor,
      true
    );

    for (const { item: subRegion } of orderedSubRegions) {
      const rings: Paths64[] = [];
      for (let k = startK; k < MAX_OFFSET_RINGS; k++) {
        const ring =
          k === 0
            ? subRegion
            : inflatePaths(
                subRegion,
                -k * stepover * scale,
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
          emitClosedPaths(ring, z, tool.feedRateMmMin, scale, out, cursor);
        }
      }
    }
    return;
  }

  const hSpans =
    direction === 'linear_x' || direction === 'crosshatch'
      ? generateHorizontalScanlines(region, stepover, scale)
      : [];
  const vSpans =
    direction === 'linear_y' || direction === 'crosshatch'
      ? generateVerticalScanlines(region, stepover, scale)
      : [];

  for (let pass = 1; pass <= passes; pass++) {
    const z = -Math.min(targetDepthMm, pass * stepdown);
    if (hSpans.length > 0) {
      emitOrderedScanSpansAtZ(hSpans, z, tool.feedRateMmMin, out, cursor);
    }
    if (vSpans.length > 0) {
      emitOrderedScanSpansAtZ(vSpans, z, tool.feedRateMmMin, out, cursor);
    }
    if (!skipOuter) {
      emitClosedPaths(region, z, tool.feedRateMmMin, scale, out, cursor);
    }
  }
}
