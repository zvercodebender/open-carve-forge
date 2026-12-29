/**
 * Pure TypeScript nearest-neighbor rapid-travel optimization primitives for 2D/2.5D CAM toolpaths.
 * All geometric coordinates and distances are IEEE-754 float64 in millimeters (`mm`) with `Z = 0.0`
 * at top-of-stock. Zero DOM, React, or Three.js dependencies.
 */

import { Path64, Paths64 } from 'clipper2-ts';
import { MOVE_RAPID, Point2D, ToolpathSegment } from './types';

/**
 * Result entry returned by {@link orderOpenChainsNearestNeighbor} pairing an open path item
 * with whether traversal should start from its original `end` instead of `start`.
 */
export interface OrderedOpenChain<T> {
  /** Original open polyline, medial-axis chain, or scanline span item. */
  item: T;
  /** When `true`, emit the chain from `end -> start` to shorten the preceding `G0` rapid move. */
  reversed: boolean;
}

/**
 * Result entry returned by {@link orderClosedLoopsNearestNeighbor} pairing a closed loop item
 * with the vertex index closest to the tool's prior `(x, y)` position.
 */
export interface OrderedClosedLoop<T> {
  /** Original closed polygon or toolpath ring item. */
  item: T;
  /** Zero-based index into the loop's vertex array closest to the prior tool position (`mm`). */
  entryIndex: number;
}

/**
 * Result entry returned by {@link orderProfileLoopsInnerBeforeOuter} extending
 * {@link OrderedClosedLoop} with the polygon's topological containment nesting depth.
 */
export interface OrderedNestedLoop<T> extends OrderedClosedLoop<T> {
  /** Containment nesting depth (`0` = outermost contour, `>= 1` = interior cutout/hole). */
  depth: number;
}

/**
 * Mutable 2D XY tool position tracked in **stock-space millimeters (`mm`)** (`Z = 0.0` at
 * top-of-stock) across sequential rapid-travel optimization calls.
 *
 * ### How `MutableCursor2D` Affects Ordering
 * - **Seeding:** Pass a cursor initialized to the work origin `(offsetX, offsetY)` or the exit
 *   point of a prior machining stage so the nearest-neighbor search picks the closest chain,
 *   closed loop, or loop entry vertex to where the spindle *actually sits* — rather than jumping
 *   back to `(0, 0)` or `items[0]`.
 * - **In-Place Mutation:** Every ordering function mutates `cursor.x` and `cursor.y` in place
 *   upon return to the exact `(x, y)` exit coordinate of the final ordered path (no-op when
 *   `items` is empty). Threading the same `MutableCursor2D` instance through multi-stage solvers
 *   (e.g., flat clearing rings -> serpentine scanlines -> perimeter cleanup -> V-carve medial
 *   chains) keeps transitions locally continuous across stage boundaries.
 * - **Omitted or Non-Finite Cursor Fallback:** When `cursor` is omitted — or if `cursor.x` /
 *   `cursor.y` is non-finite (`NaN` / `Infinity`) — each optimizer falls back to a deterministic
 *   geometry-derived seed (first chain's `start`, first non-empty loop's vertex `0`, or deepest
 *   nesting tier's first non-empty loop) so toolpaths are never dropped. If a non-finite `cursor`
 *   object was supplied, it is healed in place to the final valid finite exit coordinate.
 *
 * @example
 * ```ts
 * // Seed at work origin and thread across disconnected pockets then outer profile
 * const cursor: MutableCursor2D = { x: offsetX, y: offsetY };
 * const orderedChains = orderOpenChainsNearestNeighbor(chains, getEnds, cursor);
 * // `cursor` now holds the exit (x, y) of the final open chain in mm:
 * const orderedLoops = orderClosedLoopsNearestNeighbor(loops, getPts, cursor);
 * ```
 */
export interface MutableCursor2D {
  /** Current stock-space X coordinate of the tool in millimeters (`mm`). */
  x: number;
  /** Current stock-space Y coordinate of the tool in millimeters (`mm`). */
  y: number;
}

function isFinitePoint2D(pt: { x: number; y: number } | null | undefined): pt is Point2D {
  return Boolean(pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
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
 * Returns `0` when `pts` is empty or `target` contains non-finite coordinates.
 * @param pts Closed loop vertices in millimeters (`mm`).
 * @param target Reference point in millimeters (`mm`).
 * @returns Nearest zero-based vertex index (`0` if `pts` is empty or `target` is non-finite).
 */
export function findNearestLoopVertexIndex(
  pts: ReadonlyArray<{ x: number; y: number }>,
  target: Point2D
): number {
  if (pts.length === 0 || !isFinitePoint2D(target)) return 0;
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
 * Rotates a closed loop array so cutting starts at `entryIndex` while preserving exact winding
 * order (climb vs. conventional milling direction is unchanged). Negative or out-of-range
 * indices wrap cleanly modulo `pts.length`.
 * @param pts Closed loop vertices (millimeters or scaled integer coordinates).
 * @param entryIndex Starting vertex index (wrapped modulo `pts.length`).
 * @returns Rotated copy of `pts` (or shallow copy if `pts.length <= 1` or wrapped index is `0`).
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
 *
 * ### Cursor Semantics
 * - When a finite `cursor` (`MutableCursor2D`) is supplied, the search begins from
 *   `(cursor.x, cursor.y)` and updates `cursor` in place to the exit point (`start` if reversed,
 *   else `end`) of the final ordered chain.
 * - When `cursor` is omitted or contains non-finite coordinates (`NaN` / `Infinity`), the search
 *   seeds from `endpoints[0].start` (falling back to `(0, 0)` if non-finite) so paths are never
 *   dropped, and updates any supplied `cursor` object to the final finite exit point.
 * - Zero-length chains (`start === end`) are preserved with `reversed: false`.
 *
 * @param items Disconnected open path items to order.
 * @param getEndpoints Accessor returning `{ start, end }` coordinates in millimeters (`mm`).
 * @param cursor Optional mutable starting `(x, y)` tool position in millimeters (`mm`); updated in place on exit.
 * @param allowReverse When `true` (default), reverses a chain if its `end` is closer than its `start`; set `false` for strictly directional cuts.
 * @returns Ordered items with per-item `reversed` direction flag.
 *
 * @example
 * ```ts
 * const cursor: MutableCursor2D = { x: 0, y: 0 };
 * const ordered = orderOpenChainsNearestNeighbor(
 *   strokes,
 *   (s) => ({ start: s.points[0], end: s.points[s.points.length - 1] }),
 *   cursor
 * );
 * // `cursor` now points to the end of the last stroke in mm
 * ```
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

  const hasValidCursor = isFinitePoint2D(cursor);
  let curX = hasValidCursor ? cursor!.x : endpoints[0].start.x;
  let curY = hasValidCursor ? cursor!.y : endpoints[0].start.y;
  if (!Number.isFinite(curX) || !Number.isFinite(curY)) {
    curX = 0;
    curY = 0;
  }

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
    if (isFinitePoint2D(exitPt)) {
      curX = exitPt.x;
      curY = exitPt.y;
    }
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
 *
 * ### Cursor Semantics
 * - When a finite `cursor` (`MutableCursor2D`) is supplied, both the next loop selection and its
 *   `entryIndex` are chosen relative to `(cursor.x, cursor.y)`. Since a closed loop starts and
 *   ends at its entry vertex, `cursor` advances to `pts[entryIndex]` after each loop and holds
 *   the final loop's entry/exit vertex on return.
 * - When `cursor` is omitted or non-finite (`NaN` / `Infinity`), seeds from vertex `0` of the
 *   first non-empty loop (or `(0, 0)` if all loops are empty).
 * - Empty loops (`pts.length === 0`) are emitted with `entryIndex: 0` without corrupting `cursor`.
 *
 * @param items Closed loop items to order.
 * @param getPoints Accessor returning closed loop vertices in millimeters (`mm`).
 * @param cursor Optional mutable starting `(x, y)` tool position in millimeters (`mm`); updated in place on exit.
 * @param rotateEntryVertex When `true` (default), chooses the loop vertex closest to the current tool position; set `false` to preserve vertex `0` as the entry seam.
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

  // Default starting position if no valid cursor supplied: first vertex of first non-empty loop
  const hasValidCursor = isFinitePoint2D(cursor);
  let curX = hasValidCursor ? cursor!.x : 0;
  let curY = hasValidCursor ? cursor!.y : 0;
  if (!hasValidCursor) {
    const firstNonEmpty = loopPts.find((pts) => pts.length > 0 && isFinitePoint2D(pts[0]));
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
 *
 * ### Cursor Semantics
 * - A shared internal `MutableCursor2D` (seeded from `cursor` when finite, or from the first
 *   non-empty loop in the **deepest** nesting tier when omitted/non-finite) is threaded from the
 *   deepest tier outward to `depth === 0`, so the first outer perimeter cut enters at the vertex
 *   closest to the final interior hole cut.
 * - Mutates `cursor` in place to the exit coordinate of the final outermost loop.
 * - Degenerate loops with fewer than 3 vertices are assigned `depth = 0` and preserved safely.
 *
 * @param items Profile loop items.
 * @param getPoints Accessor returning closed loop vertices in millimeters (`mm`).
 * @param cursor Optional mutable starting `(x, y)` tool position in millimeters (`mm`); updated in place on exit.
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

  const hasValidCursor = isFinitePoint2D(cursor);
  const activeCursor: MutableCursor2D = hasValidCursor
    ? { x: cursor!.x, y: cursor!.y }
    : { x: 0, y: 0 };
  let cursorInitialized = hasValidCursor;

  const result: OrderedNestedLoop<T>[] = [];
  for (const depth of sortedTiers) {
    const tierIndices = tierMap.get(depth)!;
    const tierItems = tierIndices.map((idx) => ({ idx, item: items[idx], pts: polys[idx] }));
    if (!cursorInitialized) {
      const firstNonEmpty = tierItems.find((t) => t.pts.length > 0 && isFinitePoint2D(t.pts[0]));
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
