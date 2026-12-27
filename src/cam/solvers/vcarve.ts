import {
  difference,
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  Path64,
  Paths64,
  union,
} from 'clipper2-ts';
import { Delaunay } from 'd3-delaunay';
import { emitFlatClearingMultiPass } from '../clearing';
import { MutableCursor2D, orderOpenChainsNearestNeighbor } from '../optimize';
import { getWorkOriginOffsetMm } from '../post/grbl';
import {
  CleanupPassDirection,
  Contour2D,
  JobConfig,
  MOVE_FEED,
  Point2D,
  ToolBit,
  ToolpathSegment,
} from '../types';

const CLIPPER_SCALE = 1000;
const DEFAULT_SAMPLE_STEP_MM = 0.25;
const MAX_SAMPLE_POINTS = 16000;
const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;

interface BoundaryEdge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  contourIdx: number;
  edgeIdx: number;
}

interface SampleSite {
  x: number;
  y: number;
  contourIdx: number;
  /** Original polygon edge indices touched by this sample (1 for interior edge points, 2 for corners). */
  edges: number[];
  /** Sequential index along its parent sampled contour. */
  sampleIdx: number;
  /** Total sample count on its parent sampled contour. */
  contourSampleCount: number;
}

interface MedialVertex {
  x: number;
  y: number;
  radiusMm: number;
  zTarget: number;
}

/**
 * Computes V-bit cutting depth (<= 0) from boundary clearance radius,
 * included bit angle, flat tip diameter, and maximum allowed cut depth.
 *
 * z_raw = -(r - d_tip / 2) / tan(theta / 2)
 * clamped to [-|maxCutDepthMm|, 0].
 */
export function computeVCarveDepthMm(
  radiusMm: number,
  angleDeg: number,
  tipDiameterMm: number,
  maxCutDepthMm: number
): number {
  const halfAngleRad = ((angleDeg / 2) * Math.PI) / 180;
  const tanHalf = Math.tan(halfAngleRad);
  if (tanHalf <= 1e-9) return 0;
  const tipRadius = Math.max(0, tipDiameterMm) / 2;
  const zRaw = -(radiusMm - tipRadius) / tanHalf;
  return Math.max(-Math.abs(maxCutDepthMm), Math.min(0, zRaw));
}

function pointToSegmentDistance(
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
  if (lenSq < 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Even-odd ray casting test across all closed polygon rings.
 * Correctly handles outer boundaries and nested holes/islands.
 */
function isPointInsidePolygons(px: number, py: number, polygons: Point2D[][]): boolean {
  let inside = false;
  for (const poly of polygons) {
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = poly[i].x;
      const yi = poly[i].y;
      const xj = poly[j].x;
      const yj = poly[j].y;

      const intersects =
        yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

function normalizeContours(job: JobConfig): {
  paths64: Paths64;
  polygons: Point2D[][];
  openContours: Contour2D[];
} {
  const rawPaths: Paths64 = [];
  const openContours: Contour2D[] = [];
  for (const contour of job.contours) {
    if (contour.closed === false) {
      if (contour.points.length >= 2) {
        openContours.push(contour);
      }
      continue;
    }
    if (contour.points.length < 3) continue;
    const path: Path64 = contour.points.map((pt) => ({
      x: Math.round(pt.x * CLIPPER_SCALE),
      y: Math.round(pt.y * CLIPPER_SCALE),
    }));
    rawPaths.push(path);
  }
  if (rawPaths.length === 0) {
    return { paths64: [], polygons: [], openContours };
  }

  const paths64 = union(rawPaths, FillRule.EvenOdd);
  const polygons: Point2D[][] = paths64
    .filter((p) => p.length >= 3)
    .map((path) =>
      path.map((pt) => ({
        x: pt.x / CLIPPER_SCALE,
        y: pt.y / CLIPPER_SCALE,
      }))
    );

  return { paths64, polygons, openContours };
}

/**
 * Emits direct centerline engraving passes (multi-pass stepped down to `-maxDepthMm`)
 * along open single-line strokes (`closed: false`, such as `.cxf` / Hershey stick fonts)
 * with zero double-wall offsetting.
 */
function emitOpenCenterlineScoring(
  openContours: Contour2D[],
  maxDepthMm: number,
  stepdownMm: number,
  feedRateMmMin: number,
  out: ToolpathSegment[],
  startCursor?: MutableCursor2D
): void {
  const validContours = openContours.filter((c) => c.points.length >= 2);
  if (validContours.length === 0 || maxDepthMm <= 0) return;
  const passes = Math.max(1, Math.ceil(maxDepthMm / Math.max(0.2, stepdownMm)));
  const cursor: MutableCursor2D =
    out.length > 0
      ? { x: out[out.length - 1].x2, y: out[out.length - 1].y2 }
      : startCursor
        ? { x: startCursor.x, y: startCursor.y }
        : { x: validContours[0].points[0].x, y: validContours[0].points[0].y };

  const ordered = orderOpenChainsNearestNeighbor(
    validContours,
    (c) => ({ start: c.points[0], end: c.points[c.points.length - 1] }),
    cursor,
    true
  );

  for (const { item: contour, reversed } of ordered) {
    const basePts = reversed ? contour.points.slice().reverse() : contour.points;
    for (let pass = 1; pass <= passes; pass++) {
      const z = -Math.min(maxDepthMm, pass * stepdownMm);
      const pts = pass % 2 === 1 ? basePts : basePts.slice().reverse();
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
        out.push({
          type: MOVE_FEED,
          x1: a.x,
          y1: a.y,
          z1: z,
          x2: b.x,
          y2: b.y,
          z2: z,
          feedRate: feedRateMmMin,
        });
      }
    }
  }
}

function samplePolygonBoundaries(
  polygons: Point2D[][],
  requestedStepMm: number
): { sites: SampleSite[]; edgesByContour: BoundaryEdge[][] } {
  // Compute total perimeter so huge designs don't blow memory
  let totalPerimeter = 0;
  for (const poly of polygons) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      totalPerimeter += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }

  const stepMm = Math.max(requestedStepMm, totalPerimeter / MAX_SAMPLE_POINTS);
  const sites: SampleSite[] = [];
  const edgesByContour: BoundaryEdge[][] = [];

  for (let cIdx = 0; cIdx < polygons.length; cIdx++) {
    const poly = polygons[cIdx];
    const contourEdges: BoundaryEdge[] = [];
    const contourSites: SampleSite[] = [];

    for (let eIdx = 0; eIdx < poly.length; eIdx++) {
      const a = poly[eIdx];
      const b = poly[(eIdx + 1) % poly.length];
      contourEdges.push({
        ax: a.x,
        ay: a.y,
        bx: b.x,
        by: b.y,
        contourIdx: cIdx,
        edgeIdx: eIdx,
      });

      const prevEdgeIdx = (eIdx - 1 + poly.length) % poly.length;
      const edgeLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (edgeLen < 1e-6) continue;

      const subdivisions = Math.max(1, Math.ceil(edgeLen / stepMm));
      for (let s = 0; s < subdivisions; s++) {
        const t = s / subdivisions;
        contourSites.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          contourIdx: cIdx,
          edges: s === 0 ? [prevEdgeIdx, eIdx] : [eIdx],
          sampleIdx: 0,
          contourSampleCount: 0,
        });
      }
    }

    const count = contourSites.length;
    for (let i = 0; i < count; i++) {
      contourSites[i].sampleIdx = i;
      contourSites[i].contourSampleCount = count;
      sites.push(contourSites[i]);
    }
    edgesByContour.push(contourEdges);
  }

  return { sites, edgesByContour };
}

/**
 * Returns true if two boundary sites share the same original polygon edge
 * (or are immediate neighbors along a smooth edge), meaning their Voronoi
 * bisector is a spurious perpendicular ridge rather than a true medial axis.
 */
function shareSameBoundaryEdge(a: SampleSite, b: SampleSite): boolean {
  if (a.contourIdx !== b.contourIdx) return false;

  for (const ea of a.edges) {
    for (const eb of b.edges) {
      if (ea === eb) return true;
    }
  }

  // Also filter immediate sequential neighbors on smooth curved contours
  // where consecutive discretized chords form nearly 180-degree angles
  const n = a.contourSampleCount;
  if (n > 2) {
    const diff = Math.abs(a.sampleIdx - b.sampleIdx);
    if (diff === 1 || diff === n - 1) {
      return true;
    }
  }

  return false;
}

function computeExactBoundaryDistance(
  px: number,
  py: number,
  triangleSites: [SampleSite, SampleSite, SampleSite],
  edgesByContour: BoundaryEdge[][]
): number {
  let minDist = Infinity;

  // Check exact distance to all polygon edges incident to the 3 Delaunay triangle sites
  for (const site of triangleSites) {
    const contourEdges = edgesByContour[site.contourIdx];
    const edgeCount = contourEdges.length;
    for (const eIdx of site.edges) {
      const edge = contourEdges[eIdx];
      const d = pointToSegmentDistance(px, py, edge.ax, edge.ay, edge.bx, edge.by);
      if (d < minDist) minDist = d;

      // Also check immediate adjacent edges in case the closest point is across a nearby bend
      const prevEdge = contourEdges[(eIdx - 1 + edgeCount) % edgeCount];
      const nextEdge = contourEdges[(eIdx + 1) % edgeCount];
      const dPrev = pointToSegmentDistance(px, py, prevEdge.ax, prevEdge.ay, prevEdge.bx, prevEdge.by);
      const dNext = pointToSegmentDistance(px, py, nextEdge.ax, nextEdge.ay, nextEdge.bx, nextEdge.by);
      if (dPrev < minDist) minDist = dPrev;
      if (dNext < minDist) minDist = dNext;
    }
  }

  // Guard against circumradius overestimate
  for (const site of triangleSites) {
    const dSite = Math.hypot(px - site.x, py - site.y);
    if (dSite < minDist) minDist = dSite;
  }

  return minDist;
}

/**
 * Chains undirected medial-axis edges into continuous polylines to minimize Z retracts.
 */
function buildMedialChains(
  edges: Array<[number, number]>,
  vertexMap: Map<number, MedialVertex>
): MedialVertex[][] {
  const adjacency = new Map<number, number[]>();
  const edgeKeys = new Set<string>();
  const edgeKey = (u: number, v: number) => (u < v ? `${u}:${v}` : `${v}:${u}`);

  for (const [u, v] of edges) {
    if (u === v) continue;
    const key = edgeKey(u, v);
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);

    if (!adjacency.has(u)) adjacency.set(u, []);
    if (!adjacency.has(v)) adjacency.set(v, []);
    adjacency.get(u)!.push(v);
    adjacency.get(v)!.push(u);
  }

  const visitedEdges = new Set<string>();
  const chains: MedialVertex[][] = [];

  const traceFrom = (start: number, firstNext: number) => {
    const chainIds: number[] = [start, firstNext];
    visitedEdges.add(edgeKey(start, firstNext));

    let cur = firstNext;
    while (true) {
      const nbrs = adjacency.get(cur) ?? [];
      if (nbrs.length !== 2) break;
      const next = nbrs.find((n) => !visitedEdges.has(edgeKey(cur, n)));
      if (next === undefined) break;
      visitedEdges.add(edgeKey(cur, next));
      chainIds.push(next);
      cur = next;
    }

    const verts = chainIds
      .map((id) => vertexMap.get(id))
      .filter((v): v is MedialVertex => v !== undefined);
    if (verts.length >= 2) {
      chains.push(verts);
    }
  };

  // Start from leaves (degree 1) and branch junctions (degree >= 3)
  for (const [node, nbrs] of adjacency.entries()) {
    if (nbrs.length !== 2) {
      for (const next of nbrs) {
        if (!visitedEdges.has(edgeKey(node, next))) {
          traceFrom(node, next);
        }
      }
    }
  }

  // Trace any remaining closed medial loops (e.g., annulus / letter 'O')
  for (const [node, nbrs] of adjacency.entries()) {
    for (const next of nbrs) {
      if (!visitedEdges.has(edgeKey(node, next))) {
        traceFrom(node, next);
      }
    }
  }

  return chains;
}

/**
 * Extracts pruned interior medial-axis V-carve segments (multi-pass stepped down)
 * for normalized Clipper2 `paths64` polygons.
 *
 * When `maxRadiusFilterMm` is provided, only medial-axis edges touching regions
 * narrower than `maxRadiusFilterMm` (sharp corners and thin strokes) are emitted,
 * with every ramp segment oriented shallow-to-deep (`z1 >= z2`).
 */
export function extractMedialAxisFromPaths(
  paths64: Paths64,
  angleDeg: number,
  tipDiameterMm: number,
  maxDepthMm: number,
  stepdownMm: number,
  feedRateMmMin: number,
  sampleStepMm = DEFAULT_SAMPLE_STEP_MM,
  maxRadiusFilterMm?: number
): ToolpathSegment[] {
  const polygons: Point2D[][] = paths64
    .filter((p) => p.length >= 3)
    .map((path) =>
      path.map((pt) => ({
        x: pt.x / CLIPPER_SCALE,
        y: pt.y / CLIPPER_SCALE,
      }))
    );

  if (polygons.length === 0) return [];

  const { sites, edgesByContour } = samplePolygonBoundaries(polygons, sampleStepMm);
  if (sites.length < 3) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of sites) {
    if (s.x < minX) minX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.x > maxX) maxX = s.x;
    if (s.y > maxY) maxY = s.y;
  }

  const delaunay = Delaunay.from(
    sites,
    (s) => s.x,
    (s) => s.y
  );
  const voronoi = delaunay.voronoi([minX - 10, minY - 10, maxX + 10, maxY + 10]);

  const { triangles, halfedges } = delaunay;
  const { circumcenters } = voronoi;
  const numTriangles = triangles.length / 3;

  const validVertices = new Map<number, MedialVertex>();
  for (let t = 0; t < numTriangles; t++) {
    const cx = circumcenters[2 * t];
    const cy = circumcenters[2 * t + 1];
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    if (!isPointInsidePolygons(cx, cy, polygons)) continue;

    const s0 = sites[triangles[3 * t]];
    const s1 = sites[triangles[3 * t + 1]];
    const s2 = sites[triangles[3 * t + 2]];

    const radiusMm = computeExactBoundaryDistance(cx, cy, [s0, s1, s2], edgesByContour);
    const zTarget = computeVCarveDepthMm(radiusMm, angleDeg, tipDiameterMm, maxDepthMm);

    validVertices.set(t, { x: cx, y: cy, radiusMm, zTarget });
  }

  const medialEdges: Array<[number, number]> = [];
  for (let e = 0; e < halfedges.length; e++) {
    const opp = halfedges[e];
    if (opp === -1 || e > opp) continue;

    const t1 = Math.floor(e / 3);
    const t2 = Math.floor(opp / 3);
    const v1 = validVertices.get(t1);
    const v2 = validVertices.get(t2);
    if (!v1 || !v2) continue;

    if (
      maxRadiusFilterMm !== undefined &&
      v1.radiusMm > maxRadiusFilterMm &&
      v2.radiusMm > maxRadiusFilterMm
    ) {
      continue;
    }

    const siteA = sites[triangles[e]];
    const siteB = sites[triangles[opp]];
    if (shareSameBoundaryEdge(siteA, siteB)) continue;

    const midX = 0.5 * (v1.x + v2.x);
    const midY = 0.5 * (v1.y + v2.y);
    if (!isPointInsidePolygons(midX, midY, polygons)) continue;

    if (Math.hypot(v2.x - v1.x, v2.y - v1.y) < 1e-5) continue;

    medialEdges.push([t1, t2]);
  }

  const chains = buildMedialChains(medialEdges, validVertices);
  const segments: ToolpathSegment[] = [];

  let deepestZ = 0;
  for (const chain of chains) {
    for (const v of chain) {
      if (v.zTarget < deepestZ) deepestZ = v.zTarget;
    }
  }

  if (chains.length === 0 || deepestZ >= -1e-4) {
    return segments;
  }

  const stepdown = Math.max(0.2, stepdownMm);
  const passes = Math.max(1, Math.ceil(Math.abs(deepestZ) / stepdown));
  const cursor: MutableCursor2D = { x: chains[0][0].x, y: chains[0][0].y };
  const allowChainReverse = maxRadiusFilterMm === undefined;

  for (let pass = 1; pass <= passes; pass++) {
    const prevFloorZ = pass === 1 ? 0 : Math.max(-maxDepthMm, -(pass - 1) * stepdown);
    const passFloorZ = Math.max(-maxDepthMm, -pass * stepdown);

    const activeChains = chains.filter((chain) => {
      for (let i = 0; i < chain.length - 1; i++) {
        const a = chain[i];
        const b = chain[i + 1];
        if (pass > 1 && Math.min(a.zTarget, b.zTarget) >= prevFloorZ - 1e-4) {
          continue;
        }
        const z1 = Math.max(passFloorZ, a.zTarget);
        const z2 = Math.max(passFloorZ, b.zTarget);
        if (z1 < -1e-5 || z2 < -1e-5) return true;
      }
      return false;
    });

    const orderedChains = orderOpenChainsNearestNeighbor(
      activeChains,
      (chain) => ({
        start: { x: chain[0].x, y: chain[0].y },
        end: { x: chain[chain.length - 1].x, y: chain[chain.length - 1].y },
      }),
      cursor,
      allowChainReverse
    );

    for (const { item: rawChain, reversed } of orderedChains) {
      const chain = reversed ? rawChain.slice().reverse() : rawChain;
      for (let i = 0; i < chain.length - 1; i++) {
        let a = chain[i];
        let b = chain[i + 1];

        if (pass > 1 && Math.min(a.zTarget, b.zTarget) >= prevFloorZ - 1e-4) {
          continue;
        }

        let z1 = Math.max(passFloorZ, a.zTarget);
        let z2 = Math.max(passFloorZ, b.zTarget);
        if (z1 >= -1e-5 && z2 >= -1e-5) continue;

        // When filtering corner/thin-stroke ramps, orient shallow -> deep (z1 >= z2)
        if (maxRadiusFilterMm !== undefined && z1 < z2) {
          const tmpV = a;
          a = b;
          b = tmpV;
          const tmpZ = z1;
          z1 = z2;
          z2 = tmpZ;
        }

        segments.push({
          type: MOVE_FEED,
          x1: a.x,
          y1: a.y,
          z1,
          x2: b.x,
          y2: b.y,
          z2,
          feedRate: feedRateMmMin,
        });
      }
    }
  }

  return segments;
}

export interface TwoBitVCarveResult {
  /** Flat end-mill roughing/floor clearing segments (empty if no clearanceTool or no wide flat region) */
  clearanceSegments: ToolpathSegment[];
  /** V-bit medial-axis + remaining corner cleanup segments */
  vbitSegments: ToolpathSegment[];
}

/**
 * Solves two-bit V-carving: bulk flat-bottom clearing with `clearanceTool` (if provided)
 * plus V-bit medial-axis strokes and rest-corner floor cleanup.
 */
export function solveVCarveTwoBit(
  job: JobConfig,
  sampleStepMm = DEFAULT_SAMPLE_STEP_MM,
  clearanceTool?: ToolBit
): TwoBitVCarveResult {
  const { paths64, polygons, openContours } = normalizeContours(job);
  if (polygons.length === 0 && openContours.length === 0) {
    return { clearanceSegments: [], vbitSegments: [] };
  }

  const angleDeg = job.tool.angleDeg ?? 60;
  const tipDiameterMm = job.tool.tipDiameterMm ?? 0;
  const maxDepthMm = Math.abs(job.maxCutDepthMm);
  const stepdownMm = Math.max(0.2, job.tool.stepdownMm);
  const halfAngleRad = ((angleDeg / 2) * Math.PI) / 180;
  const tanHalf = Math.tan(halfAngleRad);
  const rMaxMm = maxDepthMm * tanHalf + tipDiameterMm / 2;

  const vbitSegments: ToolpathSegment[] =
    paths64.length > 0
      ? extractMedialAxisFromPaths(
          paths64,
          angleDeg,
          tipDiameterMm,
          maxDepthMm,
          stepdownMm,
          job.tool.feedRateMmMin,
          sampleStepMm
        )
      : [];

  // Direct centerline scoring for open single-stroke contours (e.g. .cxf / Hershey stick fonts)
  if (openContours.length > 0) {
    const { offsetX, offsetY } = getWorkOriginOffsetMm(
      job.stockWidthMm,
      job.stockHeightMm,
      job.origin ?? 'bottom_left'
    );
    emitOpenCenterlineScoring(
      openContours,
      maxDepthMm,
      stepdownMm,
      job.tool.feedRateMmMin,
      vbitSegments,
      { x: offsetX, y: offsetY }
    );
  }

  const clearanceSegments: ToolpathSegment[] = [];
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;
  const flatRegion =
    paths64.length > 0
      ? inflatePaths(
          paths64,
          -rMaxMm * CLIPPER_SCALE,
          JoinType.Miter,
          EndType.Polygon,
          MITER_LIMIT,
          arcTol
        )
      : [];

  if (flatRegion.length > 0) {
    const cleanupDir: CleanupPassDirection = job.cleanupDirection ?? 'concentric';
    const clearBit = clearanceTool ?? job.clearanceTool;
    const useSeparateFlatBit = Boolean(clearBit && clearBit.id !== job.tool.id);

    if (useSeparateFlatBit && clearBit) {
      const flatR = clearBit.diameterMm / 2;
      const flatCenters = inflatePaths(
        flatRegion,
        -flatR * CLIPPER_SCALE,
        JoinType.Miter,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );

      if (flatCenters.length > 0) {
        emitFlatClearingMultiPass(
          flatCenters,
          maxDepthMm,
          clearBit,
          cleanupDir,
          JoinType.Miter,
          clearanceSegments,
          { scale: CLIPPER_SCALE }
        );

        // V-bit rest cleanup for any flat-floor corners unreachable by the larger flat end mill
        const flatCleared = inflatePaths(
          flatCenters,
          Math.max(0, flatR - 0.15) * CLIPPER_SCALE,
          JoinType.Round,
          EndType.Polygon,
          MITER_LIMIT,
          arcTol
        );
        const vbitRestFloor = difference(flatRegion, flatCleared, FillRule.EvenOdd);
        if (vbitRestFloor.length > 0) {
          emitFlatClearingMultiPass(
            vbitRestFloor,
            maxDepthMm,
            job.tool,
            cleanupDir,
            JoinType.Miter,
            vbitSegments,
            { scale: CLIPPER_SCALE }
          );
        }
      }
    } else {
      emitFlatClearingMultiPass(
        flatRegion,
        maxDepthMm,
        job.tool,
        cleanupDir,
        JoinType.Miter,
        vbitSegments,
        { scale: CLIPPER_SCALE }
      );
    }
  }

  return { clearanceSegments, vbitSegments };
}

/**
 * Solves medial-axis V-carving using `d3-delaunay` Voronoi extraction,
 * variable V-bit depth math, multi-pass hardwood stepdowns, and `clipper2-ts`
 * flat-bottom clearing where stroke width exceeds `maxCutDepthMm`.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function solveMedialAxisVCarve(
  job: JobConfig,
  sampleStepMm = DEFAULT_SAMPLE_STEP_MM,
  clearanceTool?: ToolBit
): ToolpathSegment[] {
  const { clearanceSegments, vbitSegments } = solveVCarveTwoBit(
    job,
    sampleStepMm,
    clearanceTool
  );
  return [...clearanceSegments, ...vbitSegments];
}
