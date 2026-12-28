import {
  EndType,
  inflatePaths,
  JoinType,
  Path64,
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
  Point2D,
  ToolBit,
  ToolpathSegment,
} from './types';

const MAX_OFFSET_RINGS = 500;
const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;
const MIN_SPAN_MM = 0.01;
const THIN_RIBBON_INSET_MM = 0.25;
const MAX_STAYDOWN_LINK_CAP_MM = 25.0;

interface EdgeMm {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface IndexedRegionPolygon {
  pts: Point2D[];
  edges: EdgeMm[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface RegionGeometryMm {
  polys: IndexedRegionPolygon[];
  maxLinkDistMm: number;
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

function buildRegionGeometryMm(
  paths: Paths64,
  scale: number,
  maxLinkDistMm: number
): RegionGeometryMm {
  const polys: IndexedRegionPolygon[] = [];
  for (const path of paths) {
    if (path.length < 3) continue;
    const pts: Point2D[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of path) {
      const x = pt.x / scale;
      const y = pt.y / scale;
      pts.push({ x, y });
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const edges: EdgeMm[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) >= 1e-6) {
        edges.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      }
    }
    if (edges.length > 0) {
      polys.push({ pts, edges, minX, maxX, minY, maxY });
    }
  }
  return { polys, maxLinkDistMm: Math.min(maxLinkDistMm, MAX_STAYDOWN_LINK_CAP_MM) };
}

function isPointInsidePolygonsEvenOdd(
  px: number,
  py: number,
  polys: IndexedRegionPolygon[]
): boolean {
  let inside = false;
  for (const { pts, minX, maxX, minY, maxY } of polys) {
    if (px < minX || px > maxX || py < minY || py > maxY) continue;
    const n = pts.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = pts[i].x;
      const yi = pts[i].y;
      const xj = pts[j].x;
      const yj = pts[j].y;
      const intersects =
        yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

function pointToEdgeDistanceSq(px: number, py: number, e: EdgeMm): number {
  const dx = e.x2 - e.x1;
  const dy = e.y2 - e.y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return (px - e.x1) ** 2 + (py - e.y1) ** 2;
  const t = Math.max(0, Math.min(1, ((px - e.x1) * dx + (py - e.y1) * dy) / lenSq));
  const projX = e.x1 + t * dx;
  const projY = e.y1 + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function isPointInOrOnRegion(
  px: number,
  py: number,
  polys: IndexedRegionPolygon[],
  boundaryTolMm = 2e-3
): boolean {
  if (isPointInsidePolygonsEvenOdd(px, py, polys)) return true;
  const tolSq = boundaryTolMm * boundaryTolMm;
  for (const poly of polys) {
    if (
      px < poly.minX - boundaryTolMm ||
      px > poly.maxX + boundaryTolMm ||
      py < poly.minY - boundaryTolMm ||
      py > poly.maxY + boundaryTolMm
    ) {
      continue;
    }
    for (const e of poly.edges) {
      if (pointToEdgeDistanceSq(px, py, e) <= tolSq) return true;
    }
  }
  return false;
}

/**
 * Returns true if the straight horizontal transition `(a -> b)` stays strictly inside (or on
 * the boundary of) the cleared pocket `region` without crossing any island or concave wall,
 * allowing a safe stay-down `MOVE_FEED` link at cutting depth instead of a full `safeZ` retract.
 * Uses per-polygon AABB rejection for fast O(local edges) collision checks on dense artwork.
 */
function canLinkInsideRegion(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  region: RegionGeometryMm
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-4 || dist > region.maxLinkDistMm) return false;

  const minX = Math.min(ax, bx) - 1e-4;
  const maxX = Math.max(ax, bx) + 1e-4;
  const minY = Math.min(ay, by) - 1e-4;
  const maxY = Math.max(ay, by) + 1e-4;

  // Reject if segment AB properly crosses any outer wall or island boundary edge
  for (const poly of region.polys) {
    if (poly.maxX < minX || poly.minX > maxX || poly.maxY < minY || poly.minY > maxY) {
      continue;
    }
    for (const e of poly.edges) {
      if (
        Math.max(e.x1, e.x2) < minX ||
        Math.min(e.x1, e.x2) > maxX ||
        Math.max(e.y1, e.y2) < minY ||
        Math.min(e.y1, e.y2) > maxY
      ) {
        continue;
      }
      const ex = e.x2 - e.x1;
      const ey = e.y2 - e.y1;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-10) continue;

      const qpx = e.x1 - ax;
      const qpy = e.y1 - ay;
      const t = (qpx * ey - qpy * ex) / denom;
      const u = (qpx * dy - qpy * dx) / denom;
      if (t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4) {
        return false;
      }
    }
  }

  // Verify interior samples (adaptive count for longer stepovers) lie inside or along straight wall
  const samples = Math.min(9, Math.max(3, Math.ceil(dist / 4.0) + 1));
  for (let i = 1; i <= samples; i++) {
    const frac = i / (samples + 1);
    const sx = ax + dx * frac;
    const sy = ay + dy * frac;
    if (!isPointInOrOnRegion(sx, sy, region.polys)) {
      return false;
    }
  }

  return true;
}

function maybeEmitStayDownLink(
  nextX: number,
  nextY: number,
  z: number,
  feedRate: number,
  out: ToolpathSegment[],
  linkRegion?: RegionGeometryMm
): void {
  if (!linkRegion || out.length === 0) return;
  const prev = out[out.length - 1];
  // Stay down at same Z, or glide horizontally at the already-cleared `prev.z2` level when
  // stepping deeper into the same pocket (`z < prev.z2`) so `withSafeTransitions` plunges
  // directly in place without retracting to safeZ.
  if (prev.z2 < z - 1e-4) return;
  const linkZ = Math.abs(prev.z2 - z) <= 1e-4 ? z : prev.z2;
  if (canLinkInsideRegion(prev.x2, prev.y2, nextX, nextY, linkRegion)) {
    out.push({
      type: MOVE_FEED,
      x1: prev.x2,
      y1: prev.y2,
      z1: linkZ,
      x2: nextX,
      y2: nextY,
      z2: linkZ,
      feedRate,
    });
  }
}

function emitClosedPaths(
  paths: Paths64,
  z: number,
  feedRate: number,
  scale: number,
  out: ToolpathSegment[],
  cursor?: MutableCursor2D,
  linkRegion?: RegionGeometryMm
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
    const startX = rotated[0].x / scale;
    const startY = rotated[0].y / scale;
    maybeEmitStayDownLink(startX, startY, z, feedRate, out, linkRegion);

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
  cursor: MutableCursor2D,
  linkRegion?: RegionGeometryMm
): void {
  if (spans.length === 0) return;
  const ordered = orderOpenChainsNearestNeighbor(
    spans,
    (s) => ({ start: { x: s.x1, y: s.y1 }, end: { x: s.x2, y: s.y2 } }),
    cursor,
    true
  );

  for (const { item: s, reversed } of ordered) {
    const x1 = reversed ? s.x2 : s.x1;
    const y1 = reversed ? s.y2 : s.y1;
    const x2 = reversed ? s.x1 : s.x2;
    const y2 = reversed ? s.y1 : s.y2;
    maybeEmitStayDownLink(x1, y1, z, feedRateMmMin, out, linkRegion);
    out.push({
      type: MOVE_FEED,
      x1,
      y1,
      z1: z,
      x2,
      y2,
      z2: z,
      feedRate: feedRateMmMin,
    });
  }
}

/**
 * Emits flat-bottom clearing moves at a single Z level (`z <= 0`, `mm`) inside `region`
 * using the chosen `CleanupPassDirection` (`concentric`, `linear_x`, `linear_y`, or `crosshatch`).
 * Inserts collision-checked stay-down `MOVE_FEED` stepover links inside `region` to avoid
 * unnecessary `safeZ` retracts between adjacent rings or serpentine scanlines.
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 * @param region Normalized Clipper2 clearing region (`Paths64`).
 * @param z Cutting Z elevation in millimeters (`mm`, `Z <= 0.0`).
 * @param stepoverMm Lateral pass spacing in millimeters (`mm`).
 * @param feedRateMmMin Horizontal cutting feed rate in `mm/min`.
 * @param direction Clearing pass direction (`'concentric'`, `'linear_x'`, `'linear_y'`, `'crosshatch'`).
 * @param joinType Clipper2 join style for concentric offsets.
 * @param out Destination segment array to append to.
 * @param options Optional `skipOuterBoundary`, `skipThinScanlines` (for narrow rest ribbons), and `scale`.
 */
export function emitFlatClearingAtZ(
  region: Paths64,
  z: number,
  stepoverMm: number,
  feedRateMmMin: number,
  direction: CleanupPassDirection,
  joinType: JoinType,
  out: ToolpathSegment[],
  options?: { skipOuterBoundary?: boolean; skipThinScanlines?: boolean; scale?: number }
): void {
  if (region.length === 0) return;
  const scale = options?.scale ?? 1000;
  const skipOuter = Boolean(options?.skipOuterBoundary);
  const step = Math.max(0.25, stepoverMm);
  const maxLinkDistMm = Math.max(step * 2.5, 4.0);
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
      const subGeom = buildRegionGeometryMm(subRegion, scale, maxLinkDistMm);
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
        emitClosedPaths(ring, z, feedRateMmMin, scale, out, cursor, subGeom);
      }
    }
    return;
  }

  const regionGeom = buildRegionGeometryMm(region, scale, maxLinkDistMm);
  const scanTarget =
    options?.skipThinScanlines && !skipOuter
      ? inflatePaths(
          region,
          -THIN_RIBBON_INSET_MM * scale,
          joinType,
          EndType.Polygon,
          MITER_LIMIT,
          ARC_TOLERANCE_MM * scale
        )
      : region;

  if (scanTarget.length > 0 && (direction === 'linear_x' || direction === 'crosshatch')) {
    const hSpans = generateHorizontalScanlines(scanTarget, step, scale);
    emitOrderedScanSpansAtZ(hSpans, z, feedRateMmMin, out, cursor, regionGeom);
  }
  if (scanTarget.length > 0 && (direction === 'linear_y' || direction === 'crosshatch')) {
    const vSpans = generateVerticalScanlines(scanTarget, step, scale);
    emitOrderedScanSpansAtZ(vSpans, z, feedRateMmMin, out, cursor, regionGeom);
  }

  // Trace region perimeter once to clean scanline edge scallops (unless caller already traced it)
  if (!skipOuter) {
    emitClosedPaths(region, z, feedRateMmMin, scale, out, cursor, regionGeom);
  }
}

/**
 * Emits multi-pass flat-bottom clearing across Z stepdowns down to `-targetDepthMm` (`mm`)
 * using the configured `CleanupPassDirection`. Precomputes 2D rings or scanlines once,
 * links adjacent in-pocket passes without retracting, and alternates concentric ring traversal
 * (`outer->inner` / `inner->outer`) across Z passes to minimize vertical retracts.
 * @param region Normalized Clipper2 clearing region (`Paths64`).
 * @param targetDepthMm Positive target clearing depth in millimeters (`mm`).
 * @param tool Active clearing tool (`diameterMm`, `stepdownMm`, `stepoverRatio`, `feedRateMmMin`).
 * @param direction Clearing pass direction (`'concentric'`, `'linear_x'`, `'linear_y'`, `'crosshatch'`).
 * @param joinType Clipper2 join style for concentric offsets.
 * @param out Destination segment array to append to.
 * @param options Optional `skipOuterBoundary`, `skipThinScanlines`, and `scale`.
 */
export function emitFlatClearingMultiPass(
  region: Paths64,
  targetDepthMm: number,
  tool: ToolBit,
  direction: CleanupPassDirection,
  joinType: JoinType,
  out: ToolpathSegment[],
  options?: {
    skipOuterBoundary?: boolean;
    skipThinScanlines?: boolean;
    scale?: number;
    /** Optional predicate returning `true` for ring-0 perimeter paths to omit (e.g. already-cleared flat-bit holes). */
    skipRing0Path?: (path: Path64) => boolean;
  }
): void {
  if (region.length === 0 || targetDepthMm <= 0) return;
  const scale = options?.scale ?? 1000;
  const skipOuter = Boolean(options?.skipOuterBoundary);
  const skipRing0Path = options?.skipRing0Path;
  const stepdown = Math.max(0.2, tool.stepdownMm);
  const stepover = Math.max(0.25, tool.diameterMm * Math.max(0.05, tool.stepoverRatio));
  const maxLinkDistMm = Math.max(stepover * 2.5, 4.0);
  const passes = Math.max(1, Math.ceil(targetDepthMm / stepdown));
  const cursor: MutableCursor2D =
    out.length > 0
      ? { x: out[out.length - 1].x2, y: out[out.length - 1].y2 }
      : { x: region[0][0].x / scale, y: region[0][0].y / scale };

  const arcTol = ARC_TOLERANCE_MM * scale;
  const subRegions = partitionPaths64IntoRegions(region, scale);
  const orderedSubRegions = orderClosedLoopsNearestNeighbor(
    subRegions,
    (sub) => sub[0].map((pt) => ({ x: pt.x / scale, y: pt.y / scale })),
    cursor,
    true
  );

  if (direction === 'concentric') {
    const startK = skipOuter ? 1 : 0;

    for (const { item: subRegion } of orderedSubRegions) {
      const subGeom = buildRegionGeometryMm(subRegion, scale, maxLinkDistMm);
      const rings: Paths64[] = [];
      for (let k = startK; k < MAX_OFFSET_RINGS; k++) {
        const ring =
          k === 0
            ? skipRing0Path
              ? subRegion.filter((p) => !skipRing0Path(p))
              : subRegion
            : inflatePaths(
                subRegion,
                -k * stepover * scale,
                joinType,
                EndType.Polygon,
                MITER_LIMIT,
                arcTol
              );
        if (k === 0) {
          if (ring.length > 0) rings.push(ring);
          continue;
        }
        if (ring.length === 0) break;
        rings.push(ring);
      }

      if (rings.length === 0) continue;

      for (let pass = 1; pass <= passes; pass++) {
        const z = -Math.min(targetDepthMm, pass * stepdown);
        // Alternate outer->inner and inner->outer across Z passes so pass 2+ plunges directly
        // at the end of the previous pass without retracting across the pocket.
        const passRings = pass % 2 === 1 ? rings : rings.slice().reverse();
        for (const ring of passRings) {
          emitClosedPaths(ring, z, tool.feedRateMmMin, scale, out, cursor, subGeom);
        }
      }
    }
    return;
  }

  // Depth-first per-region clearing for linear_x, linear_y, and crosshatch so each pocket
  // finishes all Z passes in place before retracting to the next region.
  for (const { item: subRegion } of orderedSubRegions) {
    const subGeom = buildRegionGeometryMm(subRegion, scale, maxLinkDistMm);
    const scanTarget =
      options?.skipThinScanlines && !skipOuter
        ? inflatePaths(
            subRegion,
            -THIN_RIBBON_INSET_MM * scale,
            joinType,
            EndType.Polygon,
            MITER_LIMIT,
            arcTol
          )
        : subRegion;

    const hSpans =
      scanTarget.length > 0 && (direction === 'linear_x' || direction === 'crosshatch')
        ? generateHorizontalScanlines(scanTarget, stepover, scale)
        : [];
    const vSpans =
      scanTarget.length > 0 && (direction === 'linear_y' || direction === 'crosshatch')
        ? generateVerticalScanlines(scanTarget, stepover, scale)
        : [];
    const perimeterPaths = skipOuter
      ? []
      : skipRing0Path
        ? subRegion.filter((p) => !skipRing0Path(p))
        : subRegion;

    for (let pass = 1; pass <= passes; pass++) {
      const z = -Math.min(targetDepthMm, pass * stepdown);
      // Alternate scanlines->perimeter (odd passes) and perimeter->scanlines (even passes)
      // so pass 2+ starts right on the perimeter where the prior pass ended with 0 mm travel.
      const perimeterFirst = pass % 2 === 0;
      if (perimeterFirst && perimeterPaths.length > 0) {
        emitClosedPaths(perimeterPaths, z, tool.feedRateMmMin, scale, out, cursor, subGeom);
      }
      if (hSpans.length > 0) {
        emitOrderedScanSpansAtZ(hSpans, z, tool.feedRateMmMin, out, cursor, subGeom);
      }
      if (vSpans.length > 0) {
        emitOrderedScanSpansAtZ(vSpans, z, tool.feedRateMmMin, out, cursor, subGeom);
      }
      if (!perimeterFirst && perimeterPaths.length > 0) {
        emitClosedPaths(perimeterPaths, z, tool.feedRateMmMin, scale, out, cursor, subGeom);
      }
    }
  }
}
