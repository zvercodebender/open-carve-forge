/**
 * Pure TypeScript nearest-neighbor rapid-travel optimization primitives for 2D/2.5D CAM toolpaths.
 * All geometric coordinates and distances are IEEE-754 float64 in millimeters (`mm`) with `Z = 0.0`
 * at top-of-stock. Zero DOM, React, or Three.js dependencies.
 */

import { Path64, Paths64 } from 'clipper2-ts';
import { MOVE_RAPID, Point2D, ToolpathSegment } from './types';

export interface OrderedOpenChain<T> {
  item: T;
  reversed: boolean;
}

export interface OrderedClosedLoop<T> {
  item: T;
  /** Index into the loop's point array closest to the prior tool position. */
  entryIndex: number;
}

export interface OrderedNestedLoop<T> extends OrderedClosedLoop<T> {
  /** Containment nesting depth (`0` = outermost contour, `>= 1` = interior cutout/hole). */
  depth: number;
}

export interface MutableCursor2D {
  x: number;
  y: number;
}

/**
 * Computes total horizontal (`XY`) rapid air-travel distance in millimeters (`mm`)
 * across all `MOVE_RAPID` (`G0`) segments in a toolpath.
 * @param segments Toolpath segment array in millimeters (`mm`).
 * @returns Sum of 2D lateral `G0` travel lengths in millimeters (`mm`).
 */
export function computeLateralRapidDistanceMm(segments: ToolpathSegment[]): number {
  let totalMm = 0;
  for (const seg of segments) {
    if (seg.type !== MOVE_RAPID) continue;
    totalMm += Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
  }
  return totalMm;
}

/**
 * Finds the vertex index on a closed loop closest to `target` in 2D Euclidean distance (`mm`).
 * @param pts Closed loop vertices in millimeters (`mm`).
 * @param target Reference point in millimeters (`mm`).
 * @returns Nearest vertex index (`0` if `pts` is empty).
 */
export function findNearestLoopVertexIndex(
  pts: ReadonlyArray<{ x: number; y: number }>,
  target: Point2D
): number {
  if (pts.length === 0) return 0;
  let bestIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - target.x;
    const dy = pts[i].y - target.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Rotates a closed loop array so cutting starts at `entryIndex` while preserving exact winding order.
 * @param pts Closed loop vertices (millimeters or scaled integer coordinates).
 * @param entryIndex Starting vertex index.
 * @returns Rotated copy of `pts` (or shallow copy if `entryIndex === 0`).
 */
export function rotateClosedLoop<P>(pts: ReadonlyArray<P>, entryIndex: number): P[] {
  if (pts.length <= 1) return pts.slice();
  const idx = ((entryIndex % pts.length) + pts.length) % pts.length;
  if (idx === 0) return pts.slice();
  return [...pts.slice(idx), ...pts.slice(0, idx)];
}

/**
 * Orders disconnected open polylines, medial-axis chains, or scanline spans using a greedy
 * nearest-neighbor heuristic to minimize lateral `G0` air-travel distance (`mm`).
 * Optionally updates `cursor` in place to the exit point of the final ordered chain.
 * @param items Disconnected open path items to order.
 * @param getEndpoints Accessor returning `{ start, end }` coordinates in millimeters (`mm`).
 * @param cursor Optional mutable starting `(x, y)` tool position in millimeters (`mm`); updated on exit.
 * @param allowReverse When `true` (default), reverses a chain if its `end` is closer than its `start`.
 * @returns Ordered items with per-item `reversed` direction flag.
 */
export function orderOpenChainsNearestNeighbor<T>(
  items: ReadonlyArray<T>,
  getEndpoints: (item: T) => { start: Point2D; end: Point2D },
  cursor?: MutableCursor2D,
  allowReverse = true
): OrderedOpenChain<T>[] {
  const n = items.length;
  if (n === 0) return [];

  const endpoints = items.map((item) => getEndpoints(item));
  const used = new Uint8Array(n);
  const ordered: OrderedOpenChain<T>[] = [];

  let curX = cursor ? cursor.x : endpoints[0].start.x;
  let curY = cursor ? cursor.y : endpoints[0].start.y;

  for (let step = 0; step < n; step++) {
    let bestIdx = -1;
    let bestRev = false;
    let bestDistSq = Infinity;

    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const { start, end } = endpoints[i];

      const dStartSq = (start.x - curX) ** 2 + (start.y - curY) ** 2;
      if (dStartSq < bestDistSq) {
        bestDistSq = dStartSq;
        bestIdx = i;
        bestRev = false;
      }

      if (allowReverse) {
        const dEndSq = (end.x - curX) ** 2 + (end.y - curY) ** 2;
        if (dEndSq < bestDistSq) {
          bestDistSq = dEndSq;
          bestIdx = i;
          bestRev = true;
        }
      }
    }

    if (bestIdx < 0) break;
    used[bestIdx] = 1;
    ordered.push({ item: items[bestIdx], reversed: bestRev });

    const exitPt = bestRev ? endpoints[bestIdx].start : endpoints[bestIdx].end;
    curX = exitPt.x;
    curY = exitPt.y;
  }

  if (cursor) {
    cursor.x = curX;
    cursor.y = curY;
  }
  return ordered;
}

/**
 * Orders disconnected closed loops (e.g., pocket rings, letters, flat-clearing loops) using a
 * greedy nearest-neighbor heuristic and selects each loop's nearest entry vertex (`mm`).
 * Preserves polygon winding order (climb vs. conventional milling direction is unchanged).
 * @param items Closed loop items to order.
 * @param getPoints Accessor returning closed loop vertices in millimeters (`mm`).
 * @param cursor Optional mutable starting `(x, y)` tool position in millimeters (`mm`); updated on exit.
 * @param rotateEntryVertex When `true` (default), chooses the loop vertex closest to the current tool position.
 * @returns Ordered closed loops with their selected `entryIndex`.
 */
export function orderClosedLoopsNearestNeighbor<T>(
  items: ReadonlyArray<T>,
  getPoints: (item: T) => ReadonlyArray<Point2D>,
  cursor?: MutableCursor2D,
  rotateEntryVertex = true
): OrderedClosedLoop<T>[] {
  const n = items.length;
  if (n === 0) return [];

  const loopPts = items.map((item) => getPoints(item));
  const used = new Uint8Array(n);
  const ordered: OrderedClosedLoop<T>[] = [];

  // Default starting position if no cursor supplied: first vertex of first non-empty loop
  let curX = cursor ? cursor.x : 0;
  let curY = cursor ? cursor.y : 0;
  if (!cursor) {
    const firstNonEmpty = loopPts.find((pts) => pts.length > 0);
    if (firstNonEmpty) {
      curX = firstNonEmpty[0].x;
      curY = firstNonEmpty[0].y;
    }
  }

  for (let step = 0; step < n; step++) {
    let bestIdx = -1;
    let bestEntry = 0;
    let bestDistSq = Infinity;

    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const pts = loopPts[i];
      if (pts.length === 0) {
        bestIdx = i;
        bestEntry = 0;
        bestDistSq = 0;
        break;
      }

      if (rotateEntryVertex) {
        for (let v = 0; v < pts.length; v++) {
          const dx = pts[v].x - curX;
          const dy = pts[v].y - curY;
          const dSq = dx * dx + dy * dy;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
            bestEntry = v;
          }
        }
      } else {
        const dx = pts[0].x - curX;
        const dy = pts[0].y - curY;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
          bestEntry = 0;
        }
      }
    }

    if (bestIdx < 0) break;
    used[bestIdx] = 1;
    ordered.push({ item: items[bestIdx], entryIndex: bestEntry });

    const pts = loopPts[bestIdx];
    if (pts.length > 0) {
      curX = pts[bestEntry].x;
      curY = pts[bestEntry].y;
    }
  }

  if (cursor) {
    cursor.x = curX;
    cursor.y = curY;
  }
  return ordered;
}

function pointInClosedPolygon(pt: Point2D, poly: ReadonlyArray<Point2D>): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonBounds(poly: ReadonlyArray<Point2D>): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function signedAreaAbs(poly: ReadonlyArray<Point2D>): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  }
  return Math.abs(a) * 0.5;
}

/**
 * Orders profile cutout loops so **interior holes/islands (`depth > 0`) are strictly machined
 * before enclosing outer profiles (`depth === 0`)**, preserving stock hold-down stability,
 * while applying nearest-neighbor ordering within every nesting tier to minimize `G0` rapids (`mm`).
 * @param items Profile loop items.
 * @param getPoints Accessor returning closed loop vertices in millimeters (`mm`).
 * @param cursor Optional mutable starting `(x, y)` tool position in millimeters (`mm`); updated on exit.
 * @param rotateEntryVertex When `true` (default), selects each loop's nearest entry vertex.
 * @returns Loops ordered from deepest nesting tier down to outermost perimeter.
 */
export function orderProfileLoopsInnerBeforeOuter<T>(
  items: ReadonlyArray<T>,
  getPoints: (item: T) => ReadonlyArray<Point2D>,
  cursor?: MutableCursor2D,
  rotateEntryVertex = true
): OrderedNestedLoop<T>[] {
  const n = items.length;
  if (n === 0) return [];

  const polys = items.map((item) => getPoints(item));
  const bounds = polys.map((p) => polygonBounds(p));
  const areas = polys.map((p) => signedAreaAbs(p));

  // Compute containment depth for each closed loop (strictly inside larger loops)
  const depths = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const pi = polys[i];
    if (pi.length < 3) continue;
    const probe = pi[0];
    let depth = 0;
    for (let j = 0; j < n; j++) {
      if (i === j || polys[j].length < 3) continue;
      if (areas[j] <= areas[i] + 1e-6) continue;
      const bj = bounds[j];
      if (probe.x < bj.minX || probe.x > bj.maxX || probe.y < bj.minY || probe.y > bj.maxY) {
        continue;
      }
      if (pointInClosedPolygon(probe, polys[j])) {
        depth++;
      }
    }
    depths[i] = depth;
  }

  // Group indices by containment depth and iterate deepest -> shallowest (inner holes before outer cuts)
  const tierMap = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const d = depths[i];
    if (!tierMap.has(d)) tierMap.set(d, []);
    tierMap.get(d)!.push(i);
  }
  const sortedTiers = Array.from(tierMap.keys()).sort((a, b) => b - a);

  const activeCursor: MutableCursor2D = cursor ? { x: cursor.x, y: cursor.y } : { x: 0, y: 0 };
  let cursorInitialized = Boolean(cursor);

  const result: OrderedNestedLoop<T>[] = [];
  for (const depth of sortedTiers) {
    const tierIndices = tierMap.get(depth)!;
    const tierItems = tierIndices.map((idx) => ({ idx, item: items[idx], pts: polys[idx] }));
    if (!cursorInitialized) {
      const firstNonEmpty = tierItems.find((t) => t.pts.length > 0);
      if (firstNonEmpty) {
        activeCursor.x = firstNonEmpty.pts[0].x;
        activeCursor.y = firstNonEmpty.pts[0].y;
        cursorInitialized = true;
      }
    }
    const orderedTier = orderClosedLoopsNearestNeighbor(
      tierItems,
      (entry) => entry.pts,
      activeCursor,
      rotateEntryVertex
    );
    for (const entry of orderedTier) {
      result.push({
        item: entry.item.item,
        entryIndex: entry.entryIndex,
        depth,
      });
    }
  }

  if (cursor) {
    cursor.x = activeCursor.x;
    cursor.y = activeCursor.y;
  }
  return result;
}

/**
 * Partitions a normalized Clipper2 `Paths64` collection into pairwise-disjoint connected regions,
 * pairing each even-depth outer boundary (`depth % 2 === 0`) with its immediate odd-depth interior
 * holes/islands. Allows pocket and flat-clearing solvers to finish all concentric rings of one
 * disconnected pocket before rapidly hopping to the next nearest pocket.
 * @param paths Normalized `Paths64` (e.g. from `union` or `inflatePaths`).
 * @param scale Integer coordinate scale (default `1000` units/mm).
 * @returns Array of independent `Paths64` regions.
 */
export function partitionPaths64IntoRegions(paths: Paths64, scale = 1000): Paths64[] {
  const valid = paths.filter((p) => p.length >= 3);
  if (valid.length <= 1) return valid.length === 1 ? [valid] : [];

  const polys = valid.map((path) => path.map((pt) => ({ x: pt.x / scale, y: pt.y / scale })));
  const bounds = polys.map((p) => polygonBounds(p));
  const areas = polys.map((p) => signedAreaAbs(p));

  const n = valid.length;
  const depths = new Array<number>(n).fill(0);
  const parentIdx = new Array<number>(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const probe = polys[i][0];
    let depth = 0;
    let bestParent = -1;
    let bestParentArea = Infinity;

    for (let j = 0; j < n; j++) {
      if (i === j || areas[j] <= areas[i] + 1e-6) continue;
      const bj = bounds[j];
      if (probe.x < bj.minX || probe.x > bj.maxX || probe.y < bj.minY || probe.y > bj.maxY) {
        continue;
      }
      if (pointInClosedPolygon(probe, polys[j])) {
        depth++;
        if (areas[j] < bestParentArea) {
          bestParentArea = areas[j];
          bestParent = j;
        }
      }
    }

    depths[i] = depth;
    parentIdx[i] = bestParent;
  }

  const regionsByOuter = new Map<number, Path64[]>();
  for (let i = 0; i < n; i++) {
    if (depths[i] % 2 === 0) {
      regionsByOuter.set(i, [valid[i]]);
    }
  }

  for (let i = 0; i < n; i++) {
    if (depths[i] % 2 === 1) {
      const p = parentIdx[i];
      if (p >= 0 && regionsByOuter.has(p)) {
        regionsByOuter.get(p)!.push(valid[i]);
      } else {
        // Orphan hole fallback: keep it in its own region so geometry is never dropped
        regionsByOuter.set(i, [valid[i]]);
      }
    }
  }

  return Array.from(regionsByOuter.values());
}
