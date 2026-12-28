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
/**
 * Minimum Voronoi object angle (angle subtended by the two generating boundary sites from
 * the medial circumcenter, in degrees) required for same-contour medial edges.
 * Smooth discretized curves (circles, Beziers, SVG/DXF arcs, traced bitmaps) subtend tiny
 * object angles (< 28°), whereas true corners sharper than ~152° (90° squares, 60° stars,
 * 120°/135° polygons, and opposite-wall strokes at ~180°) stay well above this threshold.
 */
const MIN_MEDIAL_OBJECT_ANGLE_DEG = 28;
const MAX_SPUR_COS_THRESHOLD = Math.cos((MIN_MEDIAL_OBJECT_ANGLE_DEG * Math.PI) / 180);
/**
 * Maximum length (in mm) of a dead-end medial-axis subtree (e.g., corner ramps or multi-level
 * forks) that can be walked out-and-back continuously along the already-cut V-groove at feed
 * rate rather than lifting to safeZ and slow-plunging back at the junction.
 */
const MAX_STAYDOWN_SPUR_BACKTRACK_MM = 12.0;
/**
 * Thresholds for pruning isolated single-component Voronoi quantization dust stubs that
 * add a full retract/plunge cycle for an imperceptible microscopic scratch.
 */
const MIN_ISOLATED_MEDIAL_STUB_LEN_MM = 0.25;
const MIN_ISOLATED_MEDIAL_STUB_DEPTH_MM = 0.20;
/**
 * Minimum area (`mm²`) and linear span (`mm`) required for `vbitRestFloor` boolean-difference
 * islands; degenerate slivers below these thresholds are smaller than the V-bit kerf.
 */
const MIN_REST_SLIVER_AREA_MM2 = 0.03;
const MIN_REST_SLIVER_SPAN_MM = 0.15;
/**
 * Minimum distance (`mm`) from `flatRegion` walls used to classify a hole in `vbitRestFloor`
 * as a pure-air `flatCleared` boundary (already cleared to full depth by the flat end mill)
 * rather than a real artwork island (e.g., center of `O`/`A`/`R`).
 */
const FLAT_CLEARED_HOLE_WALL_CLEARANCE_MM = 0.06;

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

interface IndexedPolygon {
  pts: Point2D[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function indexPolygons(polygons: Point2D[][]): IndexedPolygon[] {
  const indexed: IndexedPolygon[] = [];
  for (const pts of polygons) {
    if (pts.length < 3) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    indexed.push({ pts, minX, maxX, minY, maxY });
  }
  return indexed;
}

/**
 * Even-odd ray casting test across pre-indexed closed polygon rings with AABB pre-filtering.
 * Correctly handles outer boundaries and nested holes/islands while skipping distant rings in O(1).
 */
function isPointInsideIndexedPolygons(
  px: number,
  py: number,
  polygons: IndexedPolygon[]
): boolean {
  let inside = false;
  for (const { pts, minX, maxX, minY, maxY } of polygons) {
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
 * Returns true when an interior Voronoi edge between two sites on the same contour has a
 * shallow object angle (`angle(siteA, v, siteB) < MIN_MEDIAL_OBJECT_ANGLE_DEG` at either
 * endpoint), indicating a spurious smooth-curve chord-discretization spur rather than a
 * true medial spine or sharp-corner bisector. Using OR prevents detached 1-segment tip
 * orphans when the inner root edge of a smooth-curve spur is pruned.
 */
function isSpuriousSmoothCurveBisector(
  v1: MedialVertex,
  v2: MedialVertex,
  siteA: SampleSite,
  siteB: SampleSite
): boolean {
  if (siteA.contourIdx !== siteB.contourIdx) return false;

  const cosAt = (v: MedialVertex): number => {
    const ax = siteA.x - v.x;
    const ay = siteA.y - v.y;
    const bx = siteB.x - v.x;
    const by = siteB.y - v.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-9 || lb < 1e-9) return 1;
    return (ax * bx + ay * by) / (la * lb);
  };

  return cosAt(v1) > MAX_SPUR_COS_THRESHOLD || cosAt(v2) > MAX_SPUR_COS_THRESHOLD;
}

interface MedialChainEdge {
  id: number;
  u: number;
  v: number;
  verts: MedialVertex[];
  lengthMm: number;
  isClosedLoop: boolean;
}

function polylineLength2D(verts: ReadonlyArray<MedialVertex>): number {
  let len = 0;
  for (let i = 0; i < verts.length - 1; i++) {
    len += Math.hypot(verts[i + 1].x - verts[i].x, verts[i + 1].y - verts[i].y);
  }
  return len;
}

/**
 * Compresses an undirected medial-axis graph into maximal degree-2 chains connecting
 * junctions (degree != 2) plus any standalone closed medial loops.
 */
function buildCompressedMedialChains(
  edges: Array<[number, number]>,
  vertexMap: Map<number, MedialVertex>
): { chains: MedialChainEdge[]; degree: Map<number, number> } {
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

  const degree = new Map<number, number>();
  for (const [node, nbrs] of adjacency.entries()) {
    degree.set(node, nbrs.length);
  }

  const visitedEdges = new Set<string>();
  const chains: MedialChainEdge[] = [];
  let nextChainId = 0;

  const traceFrom = (start: number, firstNext: number, isLoop: boolean) => {
    const chainIds: number[] = [start, firstNext];
    visitedEdges.add(edgeKey(start, firstNext));

    let cur = firstNext;
    while (true) {
      if (isLoop && cur === start) break;
      const nbrs = adjacency.get(cur) ?? [];
      if (!isLoop && nbrs.length !== 2) break;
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
      chains.push({
        id: nextChainId++,
        u: chainIds[0],
        v: chainIds[chainIds.length - 1],
        verts,
        lengthMm: polylineLength2D(verts),
        isClosedLoop: isLoop || chainIds[0] === chainIds[chainIds.length - 1],
      });
    }
  };

  // Start from leaves (degree 1) and branch junctions (degree >= 3)
  for (const [node, nbrs] of adjacency.entries()) {
    if (nbrs.length !== 2) {
      for (const next of nbrs) {
        if (!visitedEdges.has(edgeKey(node, next))) {
          traceFrom(node, next, false);
        }
      }
    }
  }

  // Trace any remaining closed medial loops (e.g., annulus / letter 'O')
  for (const [node, nbrs] of adjacency.entries()) {
    for (const next of nbrs) {
      if (!visitedEdges.has(edgeKey(node, next))) {
        traceFrom(node, next, true);
      }
    }
  }

  return { chains, degree };
}

interface FoldedSubtree {
  /** Vertices starting immediately after the parent junction and returning back to it. */
  returnWalk: MedialVertex[];
  /** Total one-way backtrack length (`mm`) added by walking this subtree out-and-back. */
  backtrackMm: number;
}

/**
 * Builds continuous stay-down medial-axis trails for a medial-axis graph.
 * Short dead-end subtrees (including multi-level forks such as serif clusters, antlers, or
 * scrollwork with total backtrack `<= MAX_STAYDOWN_SPUR_BACKTRACK_MM`) are iteratively folded
 * inline as out-and-back sub-trails (`junction -> subtree -> junction`) along the already-carved
 * V-groove, and remaining edges are chained continuously through shared junctions via
 * Eulerian-style greedy trail extension to minimize vertical retracts.
 */
function buildStayDownMedialTrails(
  edges: Array<[number, number]>,
  vertexMap: Map<number, MedialVertex>
): MedialVertex[][] {
  const { chains, degree } = buildCompressedMedialChains(edges, vertexMap);
  if (chains.length === 0) return [];

  // Iteratively fold short dead-end subtrees (shortest backtrack first) onto parent junctions
  const foldedSubtreesByNode = new Map<number, FoldedSubtree[]>();
  const foldedChainIds = new Set<number>();
  const activeDegree = new Map<number, number>(degree);

  const subtreeBacktrackAt = (node: number): number => {
    const subs = foldedSubtreesByNode.get(node);
    if (!subs) return 0;
    let sum = 0;
    for (const s of subs) sum += s.backtrackMm;
    return sum;
  };

  let progress = true;
  while (progress) {
    progress = false;
    let bestCandidate: {
      ch: MedialChainEdge;
      leaf: number;
      parent: number;
      totalBacktrack: number;
    } | null = null;

    for (const ch of chains) {
      if (ch.isClosedLoop || foldedChainIds.has(ch.id)) continue;
      const degU = activeDegree.get(ch.u) ?? 0;
      const degV = activeDegree.get(ch.v) ?? 0;

      let leaf: number | null = null;
      let parent: number | null = null;
      if (degU === 1 && degV >= 2) {
        leaf = ch.u;
        parent = ch.v;
      } else if (degV === 1 && degU >= 2) {
        leaf = ch.v;
        parent = ch.u;
      }
      if (leaf === null || parent === null) continue;

      const totalBacktrack = ch.lengthMm + subtreeBacktrackAt(leaf);
      if (totalBacktrack > MAX_STAYDOWN_SPUR_BACKTRACK_MM) continue;

      if (!bestCandidate || totalBacktrack < bestCandidate.totalBacktrack) {
        bestCandidate = { ch, leaf, parent, totalBacktrack };
      }
    }

    if (bestCandidate) {
      const { ch, leaf, parent, totalBacktrack } = bestCandidate;
      const outVerts = ch.u === parent ? ch.verts : ch.verts.slice().reverse();
      const childSubtrees = foldedSubtreesByNode.get(leaf);
      const returnWalk: MedialVertex[] = [];

      // Walk parent -> leaf
      for (let i = 1; i < outVerts.length; i++) {
        returnWalk.push(outVerts[i]);
      }
      // Embed any nested subtrees previously folded onto `leaf`
      if (childSubtrees) {
        for (const sub of childSubtrees) {
          for (const v of sub.returnWalk) {
            returnWalk.push(v);
          }
        }
        foldedSubtreesByNode.delete(leaf);
      }
      // Walk leaf -> parent back along the freshly carved V-groove
      for (let i = outVerts.length - 2; i >= 0; i--) {
        returnWalk.push(outVerts[i]);
      }

      if (!foldedSubtreesByNode.has(parent)) foldedSubtreesByNode.set(parent, []);
      foldedSubtreesByNode.get(parent)!.push({
        returnWalk,
        backtrackMm: totalBacktrack,
      });

      foldedChainIds.add(ch.id);
      activeDegree.set(leaf, 0);
      activeDegree.set(parent, (activeDegree.get(parent) ?? 1) - 1);
      progress = true;
    }
  }

  // Build adjacency over remaining (non-folded) chains
  const remaining = chains.filter((ch) => !foldedChainIds.has(ch.id));
  const incident = new Map<number, MedialChainEdge[]>();
  const addIncident = (node: number, ch: MedialChainEdge) => {
    if (!incident.has(node)) incident.set(node, []);
    incident.get(node)!.push(ch);
  };
  for (const ch of remaining) {
    addIncident(ch.u, ch);
    if (ch.v !== ch.u) addIncident(ch.v, ch);
  }

  const usedChain = new Set<number>();
  const visitedSpurJunction = new Set<number>();
  const trails: MedialVertex[][] = [];

  const appendJunctionSpurs = (node: number, trail: MedialVertex[]) => {
    if (visitedSpurJunction.has(node)) return;
    visitedSpurJunction.add(node);
    const subtrees = foldedSubtreesByNode.get(node);
    if (!subtrees) return;
    for (const sub of subtrees) {
      for (const v of sub.returnWalk) {
        trail.push(v);
      }
    }
  };

  const traceTrail = (startNode: number) => {
    const startChoices = (incident.get(startNode) ?? []).filter((c) => !usedChain.has(c.id));
    if (startChoices.length === 0) return;

    const first = startChoices[0];
    usedChain.add(first.id);
    const forward = first.u === startNode;
    const firstVerts = forward ? first.verts : first.verts.slice().reverse();
    const trail: MedialVertex[] = [firstVerts[0]];
    appendJunctionSpurs(startNode, trail);
    for (let i = 1; i < firstVerts.length; i++) {
      trail.push(firstVerts[i]);
    }
    let curNode = forward ? first.v : first.u;
    appendJunctionSpurs(curNode, trail);

    while (true) {
      const nextChoices = (incident.get(curNode) ?? []).filter((c) => !usedChain.has(c.id));
      if (nextChoices.length === 0) break;

      // Prefer continuing along the smoothest direction (smallest turning angle)
      const prevPt = trail.length >= 2 ? trail[trail.length - 2] : null;
      const curPt = trail[trail.length - 1];
      let chosen = nextChoices[0];
      if (prevPt && nextChoices.length > 1) {
        const dx0 = curPt.x - prevPt.x;
        const dy0 = curPt.y - prevPt.y;
        const l0 = Math.hypot(dx0, dy0);
        if (l0 > 1e-9) {
          let bestDot = -Infinity;
          for (const cand of nextChoices) {
            const candVerts = cand.u === curNode ? cand.verts : cand.verts.slice().reverse();
            const nextPt = candVerts[1];
            const dx1 = nextPt.x - curPt.x;
            const dy1 = nextPt.y - curPt.y;
            const l1 = Math.hypot(dx1, dy1);
            const dot = l1 > 1e-9 ? (dx0 * dx1 + dy0 * dy1) / (l0 * l1) : -1;
            if (dot > bestDot) {
              bestDot = dot;
              chosen = cand;
            }
          }
        }
      }

      usedChain.add(chosen.id);
      const isFwd = chosen.u === curNode;
      const verts = isFwd ? chosen.verts : chosen.verts.slice().reverse();
      for (let i = 1; i < verts.length; i++) {
        trail.push(verts[i]);
      }
      curNode = isFwd ? chosen.v : chosen.u;
      appendJunctionSpurs(curNode, trail);
    }

    if (trail.length >= 2) {
      trails.push(trail);
    }
  };

  // Start from odd-degree vertices in the remaining graph (optimal Eulerian trail count)
  const remainingDegree = (node: number): number => {
    let count = 0;
    for (const ch of incident.get(node) ?? []) {
      if (!usedChain.has(ch.id)) count += ch.u === ch.v ? 2 : 1;
    }
    return count;
  };

  for (const node of incident.keys()) {
    while (remainingDegree(node) % 2 === 1) {
      traceTrail(node);
    }
  }

  // Trace remaining even-degree components and closed loops
  for (const node of incident.keys()) {
    while (remainingDegree(node) > 0) {
      traceTrail(node);
    }
  }

  // Fallback: emit any folded subtrees whose root junction has no remaining incident chains
  for (const [jNode, subtrees] of foldedSubtreesByNode.entries()) {
    if (visitedSpurJunction.has(jNode) || subtrees.length === 0) continue;
    const rootVert = vertexMap.get(jNode);
    if (!rootVert) continue;
    visitedSpurJunction.add(jNode);
    const trail: MedialVertex[] = [rootVert];
    for (const sub of subtrees) {
      for (const v of sub.returnWalk) trail.push(v);
    }
    if (trail.length >= 2) trails.push(trail);
  }

  return trails;
}

/**
 * Splits a medial chain into monotonic shallow-to-deep sub-chains so corner ramps
 * (`maxRadiusFilterMm` mode) enter shallow and ramp continuously deeper without breaking
 * continuity on every individual Voronoi segment.
 */
function orientMonotonicShallowToDeep(
  chain: MedialVertex[],
  passFloorZ: number
): MedialVertex[][] {
  if (chain.length < 2) return [];
  const zOf = (v: MedialVertex) => Math.max(passFloorZ, v.zTarget);

  // Find global deepest vertex index to split V-shaped (shallow -> deep -> shallow) ramps
  let deepestIdx = 0;
  let deepestZ = zOf(chain[0]);
  for (let i = 1; i < chain.length; i++) {
    const z = zOf(chain[i]);
    if (z < deepestZ) {
      deepestZ = z;
      deepestIdx = i;
    }
  }

  const parts: MedialVertex[][] = [];
  if (deepestIdx > 0 && deepestIdx < chain.length - 1) {
    const left = chain.slice(0, deepestIdx + 1);
    const right = chain.slice(deepestIdx).reverse();
    if (left.length >= 2) parts.push(left);
    if (right.length >= 2) parts.push(right);
  } else if (zOf(chain[0]) < zOf(chain[chain.length - 1])) {
    parts.push(chain.slice().reverse());
  } else {
    parts.push(chain);
  }
  return parts;
}

/**
 * Extracts pruned interior medial-axis V-carve segments (multi-pass stepped down)
 * for normalized Clipper2 `paths64` polygons.
 *
 * Uses object-angle Voronoi pruning (`>= 28°`) to suppress smooth-curve discretization
 * spurs while preserving true sharp corners, and stay-down trail chaining (with inline
 * out-and-back corner spur traversal) to minimize vertical Z retracts and plunges.
 *
 * When `maxRadiusFilterMm` is provided, only medial-axis edges touching regions
 * narrower than `maxRadiusFilterMm` (sharp corners and thin strokes) are emitted,
 * with monotonic ramp chains oriented shallow-to-deep (`z1 >= z2`).
 *
 * When `excludeInsidePolygons` is provided, medial-axis edges lying strictly inside those
 * already-cleared flat regions are omitted so the V-bit never air-cuts cleared pockets.
 *
 * @param paths64 Normalized Clipper2 contours (scaled by `1000` units/mm).
 * @param angleDeg Included V-bit angle in degrees (`deg`).
 * @param tipDiameterMm Flat V-bit tip diameter in millimeters (`mm`).
 * @param maxDepthMm Maximum cutting depth magnitude in millimeters (`mm`, positive).
 * @param stepdownMm Maximum Z stepdown per pass in millimeters (`mm`).
 * @param feedRateMmMin Horizontal/3D cutting feed rate in `mm/min`.
 * @param sampleStepMm Boundary discretization step in millimeters (`mm`, default `0.25`).
 * @param maxRadiusFilterMm Optional maximum clearance radius (`mm`) for corner/thin-stroke filtering.
 * @param excludeInsidePolygons Optional already-cleared polygons (`mm`) to exclude interior medial edges.
 * @param startCursor Optional initial `(x, y)` tool position in millimeters (`mm`) for path ordering.
 * @returns Ordered 3D `MOVE_FEED` toolpath segments in millimeters (`mm`, `Z <= 0.0`).
 */
export function extractMedialAxisFromPaths(
  paths64: Paths64,
  angleDeg: number,
  tipDiameterMm: number,
  maxDepthMm: number,
  stepdownMm: number,
  feedRateMmMin: number,
  sampleStepMm = DEFAULT_SAMPLE_STEP_MM,
  maxRadiusFilterMm?: number,
  excludeInsidePolygons?: Point2D[][],
  startCursor?: MutableCursor2D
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

  const indexedPolygons = indexPolygons(polygons);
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

  // Merge coincident circumcenters (co-circular Delaunay triangles at square ends/junctions)
  // into canonical vertex IDs (0.1 µm grid) so dropping zero-length Voronoi edges never splits junctions.
  const canonicalIdByKey = new Map<string, number>();
  const triangleToCanonical = new Map<number, number>();
  const validVertices = new Map<number, MedialVertex>();
  let nextCanonicalId = 0;

  for (let t = 0; t < numTriangles; t++) {
    const cx = circumcenters[2 * t];
    const cy = circumcenters[2 * t + 1];
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    if (!isPointInsideIndexedPolygons(cx, cy, indexedPolygons)) continue;

    const s0 = sites[triangles[3 * t]];
    const s1 = sites[triangles[3 * t + 1]];
    const s2 = sites[triangles[3 * t + 2]];

    const radiusMm = computeExactBoundaryDistance(cx, cy, [s0, s1, s2], edgesByContour);
    const zTarget = computeVCarveDepthMm(radiusMm, angleDeg, tipDiameterMm, maxDepthMm);

    const key = `${Math.round(cx * 1e4)}:${Math.round(cy * 1e4)}`;
    let cid = canonicalIdByKey.get(key);
    if (cid === undefined) {
      cid = nextCanonicalId++;
      canonicalIdByKey.set(key, cid);
      validVertices.set(cid, { x: cx, y: cy, radiusMm, zTarget });
    } else {
      // Keep the most conservative (shallowest / smallest radius) boundary clearance at coincident vertices
      const existing = validVertices.get(cid)!;
      if (radiusMm < existing.radiusMm) {
        validVertices.set(cid, { x: cx, y: cy, radiusMm, zTarget });
      }
    }
    triangleToCanonical.set(t, cid);
  }

  const indexedExcludePolys =
    excludeInsidePolygons && excludeInsidePolygons.length > 0
      ? indexPolygons(excludeInsidePolygons)
      : [];
  const hasExcludePolys = indexedExcludePolys.length > 0;
  const excludedVertexCache = new Map<number, boolean>();
  const isVertexExcluded = (id: number, v: MedialVertex): boolean => {
    if (!hasExcludePolys) return false;
    const cached = excludedVertexCache.get(id);
    if (cached !== undefined) return cached;
    const inside = isPointInsideIndexedPolygons(v.x, v.y, indexedExcludePolys);
    excludedVertexCache.set(id, inside);
    return inside;
  };

  const medialEdges: Array<[number, number]> = [];
  for (let e = 0; e < halfedges.length; e++) {
    const opp = halfedges[e];
    if (opp === -1 || e > opp) continue;

    const c1 = triangleToCanonical.get(Math.floor(e / 3));
    const c2 = triangleToCanonical.get(Math.floor(opp / 3));
    if (c1 === undefined || c2 === undefined || c1 === c2) continue;
    const v1 = validVertices.get(c1);
    const v2 = validVertices.get(c2);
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
    if (isSpuriousSmoothCurveBisector(v1, v2, siteA, siteB)) continue;

    const midX = 0.5 * (v1.x + v2.x);
    const midY = 0.5 * (v1.y + v2.y);
    if (!isPointInsideIndexedPolygons(midX, midY, indexedPolygons)) continue;

    if (
      hasExcludePolys &&
      isVertexExcluded(c1, v1) &&
      isVertexExcluded(c2, v2) &&
      isPointInsideIndexedPolygons(midX, midY, indexedExcludePolys)
    ) {
      continue;
    }

    if (Math.hypot(v2.x - v1.x, v2.y - v1.y) < 1e-5) continue;

    medialEdges.push([c1, c2]);
  }

  if (medialEdges.length === 0) return [];

  let deepestZ = 0;
  for (const [t1, t2] of medialEdges) {
    const v1 = validVertices.get(t1);
    const v2 = validVertices.get(t2);
    if (v1 && v1.zTarget < deepestZ) deepestZ = v1.zTarget;
    if (v2 && v2.zTarget < deepestZ) deepestZ = v2.zTarget;
  }

  if (deepestZ >= -1e-4) {
    return [];
  }

  const segments: ToolpathSegment[] = [];
  const stepdown = Math.max(0.2, stepdownMm);
  const firstVert = validVertices.get(medialEdges[0][0])!;
  const cursor: MutableCursor2D = startCursor
    ? { x: startCursor.x, y: startCursor.y }
    : { x: firstVert.x, y: firstVert.y };
  const allowChainReverse = maxRadiusFilterMm === undefined;

  if (allowChainReverse) {
    // Build full stay-down medial trails once and cut each trail depth-first (ping-pong
    // across Z passes) so multi-pass V-carving never retracts to safeZ between depth passes
    // on the same feature.
    const rawTrails = buildStayDownMedialTrails(medialEdges, validVertices);
    const filteredTrails: MedialVertex[][] = [];
    for (const trail of rawTrails) {
      let trailMinZ = 0;
      for (const v of trail) {
        if (v.zTarget < trailMinZ) trailMinZ = v.zTarget;
      }
      if (trailMinZ >= -1e-5) continue;
      const lenMm = polylineLength2D(trail);
      if (
        lenMm < MIN_ISOLATED_MEDIAL_STUB_LEN_MM &&
        trailMinZ > -MIN_ISOLATED_MEDIAL_STUB_DEPTH_MM
      ) {
        continue;
      }
      filteredTrails.push(trail);
    }

    const emitPolyAtFloor = (verts: MedialVertex[], passFloorZ: number) => {
      for (let i = 0; i < verts.length - 1; i++) {
        const a = verts[i];
        const b = verts[i + 1];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
        const z1 = Math.max(passFloorZ, a.zTarget);
        const z2 = Math.max(passFloorZ, b.zTarget);
        if (z1 >= -1e-5 && z2 >= -1e-5) continue;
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
    };

    const emitWalkRange = (
      trail: MedialVertex[],
      fromIdx: number,
      toIdx: number,
      passFloorZ: number
    ) => {
      if (fromIdx === toIdx) return;
      const stepDir = toIdx > fromIdx ? 1 : -1;
      for (let i = fromIdx; i !== toIdx; i += stepDir) {
        const a = trail[i];
        const b = trail[i + stepDir];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
        const z1 = Math.max(passFloorZ, a.zTarget);
        const z2 = Math.max(passFloorZ, b.zTarget);
        if (z1 >= -1e-5 && z2 >= -1e-5) continue;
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
    };

    // Dynamic greedy nearest-neighbor trail selection using live cursor after each trail's final pass
    const usedTrail = new Uint8Array(filteredTrails.length);
    for (let count = 0; count < filteredTrails.length; count++) {
      let bestIdx = -1;
      let bestRev = false;
      let bestDistSq = Infinity;
      for (let i = 0; i < filteredTrails.length; i++) {
        if (usedTrail[i]) continue;
        const t = filteredTrails[i];
        const s = t[0];
        const e = t[t.length - 1];
        const ds = (s.x - cursor.x) ** 2 + (s.y - cursor.y) ** 2;
        if (ds < bestDistSq) {
          bestDistSq = ds;
          bestIdx = i;
          bestRev = false;
        }
        const de = (e.x - cursor.x) ** 2 + (e.y - cursor.y) ** 2;
        if (de < bestDistSq) {
          bestDistSq = de;
          bestIdx = i;
          bestRev = true;
        }
      }
      if (bestIdx === -1) break;
      usedTrail[bestIdx] = 1;

      const trail = bestRev
        ? filteredTrails[bestIdx].slice().reverse()
        : filteredTrails[bestIdx];
      const n = trail.length;
      if (n < 2) continue;

      const cumDist = new Float64Array(n);
      let trailDeepestZ = 0;
      for (let i = 0; i < n; i++) {
        if (trail[i].zTarget < trailDeepestZ) trailDeepestZ = trail[i].zTarget;
        if (i > 0) {
          cumDist[i] =
            cumDist[i - 1] + Math.hypot(trail[i].x - trail[i - 1].x, trail[i].y - trail[i - 1].y);
        }
      }
      if (trailDeepestZ >= -1e-5) continue;

      const trailPasses = Math.max(1, Math.ceil(Math.abs(trailDeepestZ) / stepdown));
      let curIdx = 0;

      for (let pass = 1; pass <= trailPasses; pass++) {
        const prevFloorZ = pass === 1 ? 0 : Math.max(-maxDepthMm, -(pass - 1) * stepdown);
        const passFloorZ = Math.max(-maxDepthMm, -pass * stepdown);

        // Collect contiguous runs of active edges for this Z pass
        const rawRuns: Array<{ start: number; end: number }> = [];
        let runStart = -1;
        for (let e = 0; e < n - 1; e++) {
          const a = trail[e];
          const b = trail[e + 1];
          const needsDeeper = pass === 1 || Math.min(a.zTarget, b.zTarget) < prevFloorZ - 1e-4;
          const z1 = Math.max(passFloorZ, a.zTarget);
          const z2 = Math.max(passFloorZ, b.zTarget);
          const active = needsDeeper && (z1 < -1e-5 || z2 < -1e-5);
          if (active) {
            if (runStart === -1) runStart = e;
          } else if (runStart !== -1) {
            rawRuns.push({ start: runStart, end: e });
            runStart = -1;
          }
        }
        if (runStart !== -1) {
          rawRuns.push({ start: runStart, end: n - 1 });
        }
        if (rawRuns.length === 0) break;

        // Stitch adjacent active runs:
        // - If `rawRuns[r - 1].end` and `rawRuns[r].start` share the same junction `(x, y)`
        //   (an already-finished shallow folded spur detour), skip the detour in 0 mm!
        // - Otherwise bridge short already-cut shallow gaps (<= MAX_STAYDOWN_SPUR_BACKTRACK_MM).
        const groups: Array<{
          startIdx: number;
          endIdx: number;
          verts: MedialVertex[];
        }> = [
          {
            startIdx: rawRuns[0].start,
            endIdx: rawRuns[0].end,
            verts: trail.slice(rawRuns[0].start, rawRuns[0].end + 1),
          },
        ];

        for (let r = 1; r < rawRuns.length; r++) {
          const prev = groups[groups.length - 1];
          const cur = rawRuns[r];
          const prevEndVert = trail[prev.endIdx];
          const curStartVert = trail[cur.start];
          if (Math.hypot(curStartVert.x - prevEndVert.x, curStartVert.y - prevEndVert.y) < 1e-4) {
            // Finished folded subtree detour starting and ending at the exact same junction: skip it!
            for (let k = cur.start + 1; k <= cur.end; k++) {
              prev.verts.push(trail[k]);
            }
            prev.endIdx = cur.end;
          } else if (cumDist[cur.start] - cumDist[prev.endIdx] <= MAX_STAYDOWN_SPUR_BACKTRACK_MM) {
            for (let k = prev.endIdx + 1; k <= cur.end; k++) {
              prev.verts.push(trail[k]);
            }
            prev.endIdx = cur.end;
          } else {
            groups.push({
              startIdx: cur.start,
              endIdx: cur.end,
              verts: trail.slice(cur.start, cur.end + 1),
            });
          }
        }

        // Order groups & ping-pong direction from the endpoint closest to `curIdx`
        const firstGrp = groups[0];
        const lastGrp = groups[groups.length - 1];
        const curVert = trail[curIdx];
        const dToFirstStart = Math.hypot(
          curVert.x - trail[firstGrp.startIdx].x,
          curVert.y - trail[firstGrp.startIdx].y
        );
        const dToLastEnd = Math.hypot(
          curVert.x - trail[lastGrp.endIdx].x,
          curVert.y - trail[lastGrp.endIdx].y
        );
        const reverseOrder = pass > 1 && dToLastEnd < dToFirstStart;

        if (!reverseOrder) {
          for (let g = 0; g < groups.length; g++) {
            const grp = groups[g];
            if (pass > 1 && g === 0 && curIdx !== grp.startIdx) {
              const directDist = Math.hypot(
                trail[curIdx].x - trail[grp.startIdx].x,
                trail[curIdx].y - trail[grp.startIdx].y
              );
              if (
                directDist >= 1e-4 &&
                Math.abs(cumDist[curIdx] - cumDist[grp.startIdx]) <= MAX_STAYDOWN_SPUR_BACKTRACK_MM
              ) {
                emitWalkRange(trail, curIdx, grp.startIdx, passFloorZ);
              }
            }
            emitPolyAtFloor(grp.verts, passFloorZ);
            curIdx = grp.endIdx;
          }
        } else {
          for (let g = groups.length - 1; g >= 0; g--) {
            const grp = groups[g];
            if (pass > 1 && g === groups.length - 1 && curIdx !== grp.endIdx) {
              const directDist = Math.hypot(
                trail[curIdx].x - trail[grp.endIdx].x,
                trail[curIdx].y - trail[grp.endIdx].y
              );
              if (
                directDist >= 1e-4 &&
                Math.abs(cumDist[curIdx] - cumDist[grp.endIdx]) <= MAX_STAYDOWN_SPUR_BACKTRACK_MM
              ) {
                emitWalkRange(trail, curIdx, grp.endIdx, passFloorZ);
              }
            }
            emitPolyAtFloor(grp.verts.slice().reverse(), passFloorZ);
            curIdx = grp.startIdx;
          }
        }
      }

      if (segments.length > 0) {
        const lastSeg = segments[segments.length - 1];
        cursor.x = lastSeg.x2;
        cursor.y = lastSeg.y2;
      }
    }

    return segments;
  }

  // Monotonic shallow-to-deep corner ramp mode (`maxRadiusFilterMm !== undefined`, e.g. inlays)
  const passes = Math.max(1, Math.ceil(Math.abs(deepestZ) / stepdown));
  for (let pass = 1; pass <= passes; pass++) {
    const prevFloorZ = pass === 1 ? 0 : Math.max(-maxDepthMm, -(pass - 1) * stepdown);
    const passFloorZ = Math.max(-maxDepthMm, -pass * stepdown);

    const passEdges: Array<[number, number]> = [];
    for (const [t1, t2] of medialEdges) {
      const a = validVertices.get(t1);
      const b = validVertices.get(t2);
      if (!a || !b) continue;
      if (pass > 1 && Math.min(a.zTarget, b.zTarget) >= prevFloorZ - 1e-4) {
        continue;
      }
      const z1 = Math.max(passFloorZ, a.zTarget);
      const z2 = Math.max(passFloorZ, b.zTarget);
      if (z1 >= -1e-5 && z2 >= -1e-5) continue;
      passEdges.push([t1, t2]);
    }

    if (passEdges.length === 0) continue;

    const { chains } = buildCompressedMedialChains(passEdges, validVertices);
    const passTrails: MedialVertex[][] = [];
    for (const ch of chains) {
      passTrails.push(...orientMonotonicShallowToDeep(ch.verts, passFloorZ));
    }

    const orderedTrails = orderOpenChainsNearestNeighbor(
      passTrails,
      (trail) => ({
        start: { x: trail[0].x, y: trail[0].y },
        end: { x: trail[trail.length - 1].x, y: trail[trail.length - 1].y },
      }),
      cursor,
      false
    );

    for (const { item: trail } of orderedTrails) {
      for (let i = 0; i < trail.length - 1; i++) {
        const a = trail[i];
        const b = trail[i + 1];
        const z1 = Math.max(passFloorZ, a.zTarget);
        const z2 = Math.max(passFloorZ, b.zTarget);
        if (z1 >= -1e-5 && z2 >= -1e-5) continue;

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

function signedPathAreaMm2(path: Path64): number {
  if (path.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    const b = path[(i + 1) % path.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / (2 * CLIPPER_SCALE * CLIPPER_SCALE);
}

/**
 * Filters microscopic degenerate sliver polygons from `vbitRestFloor` boolean differences
 * while preserving all real corner pockets and their interior holes.
 */
function pruneDegenerateRestSlivers(paths: Paths64, tipDiameterMm: number): Paths64 {
  const minSpan = Math.max(MIN_REST_SLIVER_SPAN_MM, tipDiameterMm * 1.5);
  return paths.filter((p) => {
    if (p.length < 3) return false;
    const area = signedPathAreaMm2(p);
    // Keep holes untouched here; they are paired with surviving outer shells during partitioning
    if (area < 0) return true;
    if (area < MIN_REST_SLIVER_AREA_MM2) return false;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of p) {
      const x = pt.x / CLIPPER_SCALE;
      const y = pt.y / CLIPPER_SCALE;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return Math.max(maxX - minX, maxY - minY) >= minSpan;
  });
}

/**
 * Builds a predicate identifying pure-air hole boundaries inside `vbitRestFloor` that
 * come strictly from `flatCleared` (already cleared to full `-maxDepthMm` by the flat end mill)
 * while preserving real artwork island holes (e.g., center of `O`/`A`/`R`) whose vertices lie
 * directly on `flatRegion`'s boundary.
 */
function createFlatClearedHoleFilter(flatRegion: Paths64): (path: Path64) => boolean {
  const flatIndexed = indexPolygons(
    flatRegion
      .filter((p) => p.length >= 3)
      .map((p) => p.map((pt) => ({ x: pt.x / CLIPPER_SCALE, y: pt.y / CLIPPER_SCALE })))
  );
  const clearance = FLAT_CLEARED_HOLE_WALL_CLEARANCE_MM;

  const isNearFlatRegionWall = (px: number, py: number): boolean => {
    for (const poly of flatIndexed) {
      if (
        px < poly.minX - clearance ||
        px > poly.maxX + clearance ||
        py < poly.minY - clearance ||
        py > poly.maxY + clearance
      ) {
        continue;
      }
      const pts = poly.pts;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (pointToSegmentDistance(px, py, a.x, a.y, b.x, b.y) <= clearance) {
          return true;
        }
      }
    }
    return false;
  };

  return (path: Path64): boolean => {
    // Only consider hole boundaries (`signedArea < 0`); outer walls always remain active
    if (signedPathAreaMm2(path) >= 0) return false;
    for (const pt of path) {
      if (isNearFlatRegionWall(pt.x / CLIPPER_SCALE, pt.y / CLIPPER_SCALE)) {
        return false;
      }
    }
    return true;
  };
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

  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    job.origin ?? 'bottom_left'
  );
  const originCursor: MutableCursor2D = { x: offsetX, y: offsetY };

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

  const cleanupDir: CleanupPassDirection = job.cleanupDirection ?? 'concentric';
  const clearBit = clearanceTool ?? job.clearanceTool;
  const useSeparateFlatBit = Boolean(clearBit && clearBit.id !== job.tool.id);

  let flatCleared: Paths64 = [];
  let vbitRestFloor: Paths64 = [];
  let flatClearedFallbackSingleBit = false;

  if (flatRegion.length > 0) {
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
        flatCleared = inflatePaths(
          flatCenters,
          Math.max(0, flatR - 0.15) * CLIPPER_SCALE,
          JoinType.Round,
          EndType.Polygon,
          MITER_LIMIT,
          arcTol
        );
        vbitRestFloor = pruneDegenerateRestSlivers(
          difference(flatRegion, flatCleared, FillRule.EvenOdd),
          tipDiameterMm
        );
      } else {
        flatClearedFallbackSingleBit = true;
      }
    } else {
      flatClearedFallbackSingleBit = true;
    }
  }

  // Exclude medial-axis air-cutting strictly inside regions already cleared to -maxDepthMm:
  // - In two-bit mode: inside `flatCleared` (cleared by the flat end mill; V-bit rest floor traces flatRegion walls)
  // - In single-bit mode: inside slightly inset `flatRegion` (cleared completely by V-bit flat clearing below)
  let medialExcludePolys: Point2D[][] | undefined;
  const excludePaths =
    flatCleared.length > 0
      ? flatCleared
      : flatClearedFallbackSingleBit && flatRegion.length > 0
        ? inflatePaths(
            flatRegion,
            -0.25 * CLIPPER_SCALE,
            JoinType.Miter,
            EndType.Polygon,
            MITER_LIMIT,
            arcTol
          )
        : [];
  if (excludePaths.length > 0) {
    medialExcludePolys = excludePaths
      .filter((p) => p.length >= 3)
      .map((path) => path.map((pt) => ({ x: pt.x / CLIPPER_SCALE, y: pt.y / CLIPPER_SCALE })));
  }

  const vbitSegments: ToolpathSegment[] =
    paths64.length > 0
      ? extractMedialAxisFromPaths(
          paths64,
          angleDeg,
          tipDiameterMm,
          maxDepthMm,
          stepdownMm,
          job.tool.feedRateMmMin,
          sampleStepMm,
          undefined,
          medialExcludePolys,
          originCursor
        )
      : [];

  // Direct centerline scoring for open single-stroke contours (e.g. .cxf / Hershey stick fonts)
  if (openContours.length > 0) {
    emitOpenCenterlineScoring(
      openContours,
      maxDepthMm,
      stepdownMm,
      job.tool.feedRateMmMin,
      vbitSegments,
      originCursor
    );
  }

  if (vbitRestFloor.length > 0) {
    const skipClearedHole =
      flatCleared.length > 0 ? createFlatClearedHoleFilter(flatRegion) : undefined;
    emitFlatClearingMultiPass(
      vbitRestFloor,
      maxDepthMm,
      job.tool,
      cleanupDir,
      JoinType.Miter,
      vbitSegments,
      { scale: CLIPPER_SCALE, skipThinScanlines: true, skipRing0Path: skipClearedHole }
    );
  } else if (flatClearedFallbackSingleBit && flatRegion.length > 0) {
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
