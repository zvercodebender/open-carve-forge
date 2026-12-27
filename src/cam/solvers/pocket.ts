import {
  difference,
  EndType,
  FillRule,
  inflatePaths,
  intersect,
  JoinType,
  Path64,
  Paths64,
  union,
} from 'clipper2-ts';
import { pointInPolygon } from '../cad';
import {
  MutableCursor2D,
  orderClosedLoopsNearestNeighbor,
  orderOpenChainsNearestNeighbor,
  orderProfileLoopsInnerBeforeOuter,
  partitionPaths64IntoRegions,
  rotateClosedLoop,
} from '../optimize';
import { getWorkOriginOffsetMm } from '../post/grbl';
import {
  HoldingTabParams,
  JobConfig,
  ManualHoldingTab,
  MOVE_ARC,
  MOVE_FEED,
  Point2D,
  ToolBit,
  ToolpathSegment,
} from '../types';

const CLIPPER_SCALE = 1000;
const MAX_OFFSET_RINGS = 500;
const MITER_LIMIT = 2.5;
const ARC_TOLERANCE_MM = 0.05;
const DEFAULT_RAMP_ANGLE_DEG = 5;
const MIN_RAMP_LENGTH_MM = 2.0;
const DEFAULT_REST_OVERLAP_MM = 0.15;
const MIN_HELIX_RADIUS_MM = 0.25;
const MAX_HELIX_HALF_TURNS = 40;

interface DetectedCircle {
  cx: number;
  cy: number;
  r: number;
  clockwise: boolean;
}

/**
 * Detects whether a closed polygon loop represents a circular bore / pocket / profile.
 */
function detectCircleLoop(pts: Point2D[]): DetectedCircle | null {
  if (pts.length < 12) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let area2 = 0;

  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a.x < minX) minX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.x > maxX) maxX = a.x;
    if (a.y > maxY) maxY = a.y;
    area2 += a.x * b.y - b.x * a.y;
  }

  const rx = 0.5 * (maxX - minX);
  const ry = 0.5 * (maxY - minY);
  const maxR = Math.max(rx, ry);
  if (maxR < MIN_HELIX_RADIUS_MM) return null;
  if (Math.abs(rx - ry) / maxR > 0.04) return null;

  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);

  let sumR = 0;
  for (const p of pts) {
    sumR += Math.hypot(p.x - cx, p.y - cy);
  }
  const meanR = sumR / pts.length;
  if (meanR < MIN_HELIX_RADIUS_MM) return null;

  const tol = Math.max(0.12, meanR * 0.025);
  for (const p of pts) {
    if (Math.abs(Math.hypot(p.x - cx, p.y - cy) - meanR) > tol) {
      return null;
    }
  }

  return { cx, cy, r: meanR, clockwise: area2 < 0 };
}

/**
 * Computes minimum Euclidean distance from point `pt` to any boundary edge in `domainLoops`.
 */
function minDistanceToDomain(pt: Point2D, domainLoops: Point2D[][]): number {
  let minDistSq = Infinity;
  for (const loop of domainLoops) {
    const n = loop.length;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      let t = 0;
      if (lenSq > 1e-12) {
        t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
      }
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      const dSq = (pt.x - px) ** 2 + (pt.y - py) ** 2;
      if (dSq < minDistSq) minDistSq = dSq;
    }
  }
  return Math.sqrt(minDistSq);
}

/**
 * Emits a smooth 3D helical ramp entry using 180° `MOVE_ARC` (`G2`/`G3`) half-turns
 * from `zStart` down to `zTarget` at `<= DEFAULT_RAMP_ANGLE_DEG`, followed by a full
 * 360° flat cleanup circle at `zTarget`. Returns the final XY coordinate on the helix.
 */
function emitHelicalDescent(
  cx: number,
  cy: number,
  r: number,
  startAngleRad: number,
  zStart: number,
  zTarget: number,
  clockwise: boolean,
  rampFeedRate: number,
  cutFeedRate: number,
  out: ToolpathSegment[]
): Point2D {
  const dz = Math.abs(zTarget - zStart);
  const tanRamp = Math.tan((DEFAULT_RAMP_ANGLE_DEG * Math.PI) / 180);
  const maxDropPerTurn = Math.max(0.05, 2 * Math.PI * r * tanRamp);
  const halfTurns =
    dz > 1e-4
      ? Math.min(MAX_HELIX_HALF_TURNS, Math.max(2, Math.ceil((dz / maxDropPerTurn) * 2)))
      : 0;

  const p0: Point2D = {
    x: cx + r * Math.cos(startAngleRad),
    y: cy + r * Math.sin(startAngleRad),
  };
  const pOpp: Point2D = {
    x: cx - r * Math.cos(startAngleRad),
    y: cy - r * Math.sin(startAngleRad),
  };

  let curPt = p0;
  let curZ = zStart;

  // 1. Helical downward spiral in 180° G2/G3 half-turns
  for (let h = 1; h <= halfTurns; h++) {
    const nextPt = curPt === p0 ? pOpp : p0;
    const nextZ = zStart + ((zTarget - zStart) * h) / halfTurns;
    out.push({
      type: MOVE_ARC,
      x1: curPt.x,
      y1: curPt.y,
      z1: curZ,
      x2: nextPt.x,
      y2: nextPt.y,
      z2: nextZ,
      feedRate: rampFeedRate,
      cx,
      cy,
      clockwise,
    });
    curPt = nextPt;
    curZ = nextZ;
  }

  // 2. Full 360° flat floor cleanup circle at zTarget (2 x 180° G2/G3 arcs)
  const midPt = curPt === p0 ? pOpp : p0;
  out.push({
    type: MOVE_ARC,
    x1: curPt.x,
    y1: curPt.y,
    z1: zTarget,
    x2: midPt.x,
    y2: midPt.y,
    z2: zTarget,
    feedRate: cutFeedRate,
    cx,
    cy,
    clockwise,
  });
  out.push({
    type: MOVE_ARC,
    x1: midPt.x,
    y1: midPt.y,
    z1: zTarget,
    x2: curPt.x,
    y2: curPt.y,
    z2: zTarget,
    feedRate: cutFeedRate,
    cx,
    cy,
    clockwise,
  });

  return curPt;
}

/**
 * Emits a level closed loop starting at the closest point on `pts` to `leadFromPt`,
 * with a short safe feed lead-in from `leadFromPt` at `zTarget`.
 */
function emitLevelLoopFromLead(
  pts: Point2D[],
  leadFromPt: Point2D,
  zTarget: number,
  feedRate: number,
  out: ToolpathSegment[]
): void {
  if (pts.length < 3) return;
  const { edgeLens, totalLen } = computeClosedLoopLengths(pts);
  if (totalLen < 1e-4) return;

  const proj = projectPointToClosedLoop(pts, edgeLens, totalLen, leadFromPt);
  const startPt = sampleLoopAtDistance(pts, edgeLens, totalLen, proj.arcDist);

  if (Math.hypot(startPt.x - leadFromPt.x, startPt.y - leadFromPt.y) > 1e-4) {
    out.push({
      type: MOVE_FEED,
      x1: leadFromPt.x,
      y1: leadFromPt.y,
      z1: zTarget,
      x2: startPt.x,
      y2: startPt.y,
      z2: zTarget,
      feedRate,
    });
  }

  const cutStops = new Set<number>([proj.arcDist, proj.arcDist + totalLen]);
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    let vDist = acc;
    while (vDist < proj.arcDist) vDist += totalLen;
    if (vDist > proj.arcDist + 1e-6 && vDist < proj.arcDist + totalLen - 1e-6) {
      cutStops.add(vDist);
    }
    acc += edgeLens[i];
  }

  const sorted = Array.from(cutStops).sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) {
    const p1 = sampleLoopAtDistance(pts, edgeLens, totalLen, sorted[i]);
    const p2 = sampleLoopAtDistance(pts, edgeLens, totalLen, sorted[i + 1]);
    if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-6) continue;
    out.push({
      type: MOVE_FEED,
      x1: p1.x,
      y1: p1.y,
      z1: zTarget,
      x2: p2.x,
      y2: p2.y,
      z2: zTarget,
      feedRate,
    });
  }
}

interface ResolvedLoopTab {
  /** Center arc-length along the loop in [0, totalLen) */
  center: number;
  halfWidth: number;
  topZ: number;
  rampLen: number;
}

function projectPointToClosedLoop(
  pts: Point2D[],
  edgeLens: number[],
  totalLen: number,
  target: Point2D
): { arcDist: number; distanceMm: number } {
  let bestDistSq = Infinity;
  let bestArcDist = 0;
  let acc = 0;

  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-12) {
      t = Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / lenSq));
    }
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const distSq = (target.x - px) ** 2 + (target.y - py) ** 2;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestArcDist = (acc + edgeLens[i] * t) % totalLen;
    }
    acc += edgeLens[i];
  }

  return { arcDist: bestArcDist, distanceMm: Math.sqrt(bestDistSq) };
}

function wrapMod(val: number, len: number): number {
  return ((val % len) + len) % len;
}

function circularDelta(a: number, b: number, totalLen: number): number {
  let d = wrapMod(a, totalLen) - wrapMod(b, totalLen);
  if (d > totalLen / 2) d -= totalLen;
  if (d < -totalLen / 2) d += totalLen;
  return d;
}

function normalizeContours(job: JobConfig): Paths64 {
  const rawPaths: Paths64 = [];
  for (const contour of job.contours) {
    if (contour.closed === false) continue;
    if (contour.points.length < 3) continue;
    const path: Path64 = contour.points.map((pt) => ({
      x: Math.round(pt.x * CLIPPER_SCALE),
      y: Math.round(pt.y * CLIPPER_SCALE),
    }));
    rawPaths.push(path);
  }
  if (rawPaths.length === 0) return [];
  return union(rawPaths, FillRule.EvenOdd);
}

function path64ToPoints(path: Path64): Point2D[] {
  return path.map((pt) => ({
    x: pt.x / CLIPPER_SCALE,
    y: pt.y / CLIPPER_SCALE,
  }));
}

function computeClosedLoopLengths(pts: Point2D[]): { edgeLens: number[]; totalLen: number } {
  const edgeLens: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    edgeLens.push(len);
    totalLen += len;
  }
  return { edgeLens, totalLen };
}

/**
 * Samples a closed polyline at cumulative arc length `dist` in [0, totalLen].
 */
function sampleLoopAtDistance(
  pts: Point2D[],
  edgeLens: number[],
  totalLen: number,
  dist: number
): Point2D {
  const d = ((dist % totalLen) + totalLen) % totalLen;
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    const len = edgeLens[i];
    if (acc + len >= d - 1e-9 || i === pts.length - 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const t = len > 1e-9 ? Math.max(0, Math.min(1, (d - acc) / len)) : 0;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      };
    }
    acc += len;
  }
  return pts[0];
}

/**
 * Emits a sloped linear ramp entry along the start of a closed loop from `zStart` to `zTarget`,
 * followed by a full level cleanup pass around the loop at `zTarget`.
 */
function emitRampedLoop(
  pts: Point2D[],
  zStart: number,
  zTarget: number,
  feedRate: number,
  rampFeedRate: number,
  out: ToolpathSegment[],
  tabs?: HoldingTabParams,
  finalDepthMm?: number,
  assignedManualTabs?: ManualHoldingTab[]
): void {
  if (pts.length < 3) return;
  const { edgeLens, totalLen } = computeClosedLoopLengths(pts);
  if (totalLen < 1e-4) return;

  const dz = Math.abs(zTarget - zStart);
  const tanRamp = Math.tan((DEFAULT_RAMP_ANGLE_DEG * Math.PI) / 180);
  const desiredRampLen = Math.max(MIN_RAMP_LENGTH_MM, dz / tanRamp);
  const rampLen = Math.min(desiredRampLen, totalLen);

  // Resolve holding tabs active on this pass (either explicit manual tabs or auto-spaced tabs)
  const resolvedTabs: ResolvedLoopTab[] = [];
  const hasManualList = Boolean(tabs?.manualTabs && tabs.manualTabs.length > 0);

  if (tabs && finalDepthMm !== undefined) {
    if (hasManualList) {
      const loopTabs = assignedManualTabs ?? [];
      for (const mt of loopTabs) {
        const width = Math.max(0.5, mt.widthMm ?? tabs.tabWidthMm);
        const height = Math.max(0.1, mt.heightMm ?? tabs.tabHeightMm);
        const topZ = Math.min(0, -Math.abs(finalDepthMm) + height);
        if (zTarget >= topZ - 1e-4) continue;
        const proj = projectPointToClosedLoop(pts, edgeLens, totalLen, { x: mt.x, y: mt.y });
        const halfWidth = Math.min(width / 2, totalLen * 0.45);
        const ramp = Math.min(width * 0.2, height, 1.0, halfWidth * 0.8);
        resolvedTabs.push({
          center: proj.arcDist,
          halfWidth,
          topZ,
          rampLen: ramp,
        });
      }
    } else if (tabs.tabCount > 0 && tabs.tabWidthMm > 0 && tabs.tabHeightMm > 0) {
      const topZ = Math.min(0, -Math.abs(finalDepthMm) + tabs.tabHeightMm);
      if (zTarget < topZ - 1e-4) {
        const spacing = totalLen / tabs.tabCount;
        const halfWidth = Math.min(tabs.tabWidthMm / 2, spacing * 0.4);
        const ramp = Math.min(tabs.tabWidthMm * 0.2, tabs.tabHeightMm, 1.0, halfWidth * 0.8);
        for (let i = 0; i < tabs.tabCount; i++) {
          resolvedTabs.push({
            center: wrapMod((i + 0.5) * spacing, totalLen),
            halfWidth,
            topZ,
            rampLen: ramp,
          });
        }
      }
    }
  }

  const zAtLoopDist = (dist: number): number => {
    if (resolvedTabs.length === 0) return zTarget;
    let bestZ = zTarget;
    for (const tab of resolvedTabs) {
      const absDelta = Math.abs(circularDelta(dist, tab.center, totalLen));
      if (absDelta <= tab.halfWidth + 1e-6) {
        let tabZ = tab.topZ;
        if (tab.rampLen > 1e-4 && absDelta > tab.halfWidth - tab.rampLen) {
          const t = Math.max(0, Math.min(1, (tab.halfWidth - absDelta) / tab.rampLen));
          tabZ = zTarget + (tab.topZ - zTarget) * t;
        }
        if (tabZ > bestZ) bestZ = tabZ;
      }
    }
    return bestZ;
  };

  // Build ordered arc-length breakpoints for the ramp (vertices + tab edges within [0, rampLen])
  const rampStopSet = new Set<number>([0]);
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    acc += edgeLens[i];
    if (acc > 1e-6 && acc < rampLen - 1e-6) {
      rampStopSet.add(acc);
    }
  }
  for (const tab of resolvedTabs) {
    const keyPoints = [
      tab.center - tab.halfWidth,
      tab.center - tab.halfWidth + tab.rampLen,
      tab.center + tab.halfWidth - tab.rampLen,
      tab.center + tab.halfWidth,
    ];
    for (const kp of keyPoints) {
      const d = wrapMod(kp, totalLen);
      if (d > 1e-6 && d < rampLen - 1e-6) {
        rampStopSet.add(d);
      }
    }
  }
  if (rampLen > 1e-6) {
    rampStopSet.add(rampLen);
  }
  const rampStops = Array.from(rampStopSet).sort((a, b) => a - b);

  // 1. Sloped linear ramp entry from zStart down to zTarget (clamped above any holding tab)
  for (let i = 0; i < rampStops.length - 1; i++) {
    const d1 = rampStops[i];
    const d2 = rampStops[i + 1];
    if (d2 - d1 < 1e-6) continue;
    const p1 = sampleLoopAtDistance(pts, edgeLens, totalLen, d1);
    const p2 = sampleLoopAtDistance(pts, edgeLens, totalLen, d2);
    const rawZ1 = zStart + (zTarget - zStart) * (d1 / rampLen);
    const rawZ2 = zStart + (zTarget - zStart) * (d2 / rampLen);
    const z1 = Math.max(rawZ1, zAtLoopDist(d1));
    const z2 = Math.max(rawZ2, zAtLoopDist(d2));

    out.push({
      type: MOVE_FEED,
      x1: p1.x,
      y1: p1.y,
      z1,
      x2: p2.x,
      y2: p2.y,
      z2,
      feedRate: rampFeedRate,
    });
  }

  // 2. Full contour pass starting from ramp end (`rampLen`) around to `rampLen + totalLen`
  // Collect all breakpoints in [rampLen, rampLen + totalLen]
  const cutStops = new Set<number>([rampLen, rampLen + totalLen]);

  // Add original polygon vertices mapped into [rampLen, rampLen + totalLen]
  acc = 0;
  for (let i = 0; i < pts.length; i++) {
    let vDist = acc;
    while (vDist < rampLen) vDist += totalLen;
    if (vDist > rampLen + 1e-6 && vDist < rampLen + totalLen - 1e-6) {
      cutStops.add(vDist);
    }
    acc += edgeLens[i];
  }

  // Add holding tab transitions (trapezoidal ramp up/down) wrapped cleanly across loop seam
  for (const tab of resolvedTabs) {
    const keyPoints = [
      tab.center - tab.halfWidth,
      tab.center - tab.halfWidth + tab.rampLen,
      tab.center + tab.halfWidth - tab.rampLen,
      tab.center + tab.halfWidth,
    ];
    for (const kp of keyPoints) {
      let d = wrapMod(kp, totalLen);
      while (d < rampLen) d += totalLen;
      if (d > rampLen + 1e-6 && d < rampLen + totalLen - 1e-6) {
        cutStops.add(d);
      }
    }
  }

  const sortedStops = Array.from(cutStops).sort((a, b) => a - b);
  for (let i = 0; i < sortedStops.length - 1; i++) {
    const d1 = sortedStops[i];
    const d2 = sortedStops[i + 1];
    if (d2 - d1 < 1e-6) continue;
    const p1 = sampleLoopAtDistance(pts, edgeLens, totalLen, d1);
    const p2 = sampleLoopAtDistance(pts, edgeLens, totalLen, d2);
    const z1 = zAtLoopDist(d1);
    const z2 = zAtLoopDist(d2);

    out.push({
      type: MOVE_FEED,
      x1: p1.x,
      y1: p1.y,
      z1,
      x2: p2.x,
      y2: p2.y,
      z2,
      feedRate,
    });
  }
}

function solveProfileCutout(job: JobConfig, normalized: Paths64): ToolpathSegment[] {
  const toolRadiusMm = job.tool.diameterMm / 2;
  const targetDepthMm = Math.abs(job.maxCutDepthMm);
  const stepdownMm = Math.max(0.2, job.tool.stepdownMm);
  const passes = Math.max(1, Math.ceil(targetDepthMm / stepdownMm));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  // Positive offset expands outer part profile outward by +R and shrinks internal holes inward by -R
  const profilePaths = inflatePaths(
    normalized,
    toolRadiusMm * CLIPPER_SCALE,
    JoinType.Round,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );

  if (profilePaths.length === 0) return [];

  const loopPoints = profilePaths.map((path) => path64ToPoints(path));

  // Assign each manual holding tab to its single closest offset profile loop
  const loopManualTabs: ManualHoldingTab[][] = loopPoints.map(() => []);
  const manualTabs = job.profileTabs?.manualTabs;
  if (manualTabs && manualTabs.length > 0) {
    const maxSnapDist = Math.max(toolRadiusMm * 2.5 + 4.0, 8.0);
    const loopMetrics = loopPoints.map((pts) => computeClosedLoopLengths(pts));

    for (const tab of manualTabs) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < loopPoints.length; i++) {
        if (loopPoints[i].length < 3 || loopMetrics[i].totalLen < 1e-4) continue;
        const proj = projectPointToClosedLoop(
          loopPoints[i],
          loopMetrics[i].edgeLens,
          loopMetrics[i].totalLen,
          { x: tab.x, y: tab.y }
        );
        if (proj.distanceMm < bestDist) {
          bestDist = proj.distanceMm;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0 && bestDist <= maxSnapDist) {
        loopManualTabs[bestIdx].push(tab);
      }
    }
  }

  const segments: ToolpathSegment[] = [];
  const rampFeed = Math.max(50, Math.min(job.tool.feedRateMmMin, job.tool.plungeRateMmMin));
  const useHelical = job.helicalEntry !== false;
  const profileEntries = loopPoints.map((pts, idx) => ({
    pts,
    manualTabs: loopManualTabs[idx],
  }));
  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    job.origin ?? 'bottom_left'
  );
  const profileCursor: MutableCursor2D = { x: offsetX, y: offsetY };

  for (let pass = 1; pass <= passes; pass++) {
    const zStart = pass === 1 ? 0 : -Math.min(targetDepthMm, (pass - 1) * stepdownMm);
    const zTarget = -Math.min(targetDepthMm, pass * stepdownMm);

    // Strictly cut interior holes/islands before enclosing outer profile cutouts,
    // optimizing air-travel within each nesting tier via nearest-neighbor ordering
    const orderedProfiles = orderProfileLoopsInnerBeforeOuter(
      profileEntries,
      (entry) => entry.pts,
      profileCursor,
      true
    );

    for (const { item: entry, entryIndex } of orderedProfiles) {
      const pts = rotateClosedLoop(entry.pts, entryIndex);
      const tabsOnThisPass =
        job.profileTabs &&
        ((job.profileTabs.manualTabs && entry.manualTabs.length > 0) ||
          (!job.profileTabs.manualTabs &&
            job.profileTabs.tabCount > 0 &&
            zTarget < Math.min(0, -targetDepthMm + job.profileTabs.tabHeightMm) - 1e-4));

      const circle = useHelical && !tabsOnThisPass ? detectCircleLoop(pts) : null;
      if (circle) {
        const startAngle =
          segments.length > 0
            ? Math.atan2(
                segments[segments.length - 1].y2 - circle.cy,
                segments[segments.length - 1].x2 - circle.cx
              )
            : 0;
        const endPt = emitHelicalDescent(
          circle.cx,
          circle.cy,
          circle.r,
          startAngle,
          zStart,
          zTarget,
          circle.clockwise,
          rampFeed,
          job.tool.feedRateMmMin,
          segments
        );
        profileCursor.x = endPt.x;
        profileCursor.y = endPt.y;
      } else {
        emitRampedLoop(
          pts,
          zStart,
          zTarget,
          job.tool.feedRateMmMin,
          rampFeed,
          segments,
          job.profileTabs,
          targetDepthMm,
          entry.manualTabs
        );
        if (segments.length > 0) {
          profileCursor.x = segments[segments.length - 1].x2;
          profileCursor.y = segments[segments.length - 1].y2;
        }
      }
    }
  }

  return segments;
}

/**
 * Solves island-aware 2D pocketing, multi-tool rest machining, ramped hardwood entries,
 * and 2D profile cutouts with optional holding tabs using `clipper2-ts`.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function solvePocket(
  job: JobConfig,
  clearanceTool?: ToolBit,
  overlapMm = DEFAULT_REST_OVERLAP_MM
): ToolpathSegment[] {
  const normalized = normalizeContours(job);

  if (job.mode === 'profile') {
    const profileSegs = normalized.length > 0 ? solveProfileCutout(job, normalized) : [];
    const openContours = job.contours.filter(
      (c) => c.closed === false && c.points.length >= 2
    );
    if (openContours.length === 0) return profileSegs;

    // Score open centerline strokes (e.g. .cxf / Hershey stick fonts) directly on-path
    // ordered via nearest-neighbor to minimize air travel across disconnected letters
    const targetDepthMm = Math.abs(job.maxCutDepthMm);
    const stepdownMm = Math.max(0.2, job.tool.stepdownMm);
    const passes = Math.max(1, Math.ceil(targetDepthMm / stepdownMm));
    const { offsetX, offsetY } = getWorkOriginOffsetMm(
      job.stockWidthMm,
      job.stockHeightMm,
      job.origin ?? 'bottom_left'
    );
    const openCursor: MutableCursor2D =
      profileSegs.length > 0
        ? { x: profileSegs[profileSegs.length - 1].x2, y: profileSegs[profileSegs.length - 1].y2 }
        : { x: offsetX, y: offsetY };
    const orderedOpen = orderOpenChainsNearestNeighbor(
      openContours,
      (c) => ({ start: c.points[0], end: c.points[c.points.length - 1] }),
      openCursor,
      true
    );
    for (const { item: c, reversed } of orderedOpen) {
      const basePts = reversed ? c.points.slice().reverse() : c.points;
      for (let pass = 1; pass <= passes; pass++) {
        const z = -Math.min(targetDepthMm, pass * stepdownMm);
        const pts = pass % 2 === 1 ? basePts : basePts.slice().reverse();
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
          profileSegs.push({
            type: MOVE_FEED,
            x1: a.x,
            y1: a.y,
            z1: z,
            x2: b.x,
            y2: b.y,
            z2: z,
            feedRate: job.tool.feedRateMmMin,
          });
        }
      }
    }
    return profileSegs;
  }

  if (normalized.length === 0) return [];

  const toolRadiusMm = job.tool.diameterMm / 2;
  const stepoverMm = Math.max(
    0.15,
    job.tool.diameterMm * Math.max(0.05, job.tool.stepoverRatio)
  );
  const targetDepthMm = Math.abs(job.maxCutDepthMm);
  const stepdownMm = Math.max(0.2, job.tool.stepdownMm);
  const passes = Math.max(1, Math.ceil(targetDepthMm / stepdownMm));
  const arcTol = ARC_TOLERANCE_MM * CLIPPER_SCALE;

  // Valid tool-center domain inside the pocket (respects outer walls and inner islands)
  const detailDomain = inflatePaths(
    normalized,
    -toolRadiusMm * CLIPPER_SCALE,
    JoinType.Miter,
    EndType.Polygon,
    MITER_LIMIT,
    arcTol
  );
  if (detailDomain.length === 0) return [];

  let activeToolCenterDomain: Paths64 = detailDomain;

  // Multi-tool rest machining: subtract region already reachable by larger clearanceTool
  const roughTool = clearanceTool ?? job.clearanceTool;
  if (roughTool && roughTool.diameterMm > job.tool.diameterMm + 1e-4) {
    const roughRadiusMm = roughTool.diameterMm / 2;
    const roughCenters = inflatePaths(
      normalized,
      -roughRadiusMm * CLIPPER_SCALE,
      JoinType.Miter,
      EndType.Polygon,
      MITER_LIMIT,
      arcTol
    );

    if (roughCenters.length > 0) {
      const dilateRadiusMm = Math.max(0, roughRadiusMm - Math.max(0, overlapMm));
      const roughClearedArea = inflatePaths(
        roughCenters,
        dilateRadiusMm * CLIPPER_SCALE,
        JoinType.Round,
        EndType.Polygon,
        MITER_LIMIT,
        arcTol
      );

      // Subtract cleared area from target pocket to isolate unmachined corners & narrow channels
      const unmachinedPocket = difference(normalized, roughClearedArea, FillRule.EvenOdd);
      if (unmachinedPocket.length === 0) return [];

      // Intersect unmachined area with legal detailTool center domain to guarantee zero wall gouging
      activeToolCenterDomain = intersect(detailDomain, unmachinedPocket, FillRule.EvenOdd);
      if (activeToolCenterDomain.length === 0) return [];
    }
  }

  // Partition disjoint pocket regions (outer boundary + its islands) so each pocket clears
  // all of its concentric rings & Z stepdowns locally before rapid-hopping to the next nearest pocket
  const rawRegions = partitionPaths64IntoRegions(activeToolCenterDomain, CLIPPER_SCALE);
  if (rawRegions.length === 0) return [];

  const { offsetX, offsetY } = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    job.origin ?? 'bottom_left'
  );
  const pocketCursor: MutableCursor2D = { x: offsetX, y: offsetY };
  const orderedRegions = orderClosedLoopsNearestNeighbor(
    rawRegions,
    (regionPaths) => path64ToPoints(regionPaths[0]),
    pocketCursor,
    true
  );

  // Reset cursor to work origin before emitting passes so first entry vertex minimizes initial rapid
  pocketCursor.x = offsetX;
  pocketCursor.y = offsetY;

  const segments: ToolpathSegment[] = [];
  const rampFeed = Math.max(50, Math.min(job.tool.feedRateMmMin, job.tool.plungeRateMmMin));
  const useHelical = job.helicalEntry !== false;
  const domainLoops = activeToolCenterDomain.map((p) => path64ToPoints(p));
  const tanRamp = Math.tan((DEFAULT_RAMP_ANGLE_DEG * Math.PI) / 180);

  for (const { item: regionPaths } of orderedRegions) {
    // Precompute concentric inward clearing rings for this connected pocket region
    const clearingRings: Paths64[] = [];
    for (let k = 0; k < MAX_OFFSET_RINGS; k++) {
      const ring =
        k === 0
          ? regionPaths
          : inflatePaths(
              regionPaths,
              -k * stepoverMm * CLIPPER_SCALE,
              JoinType.Miter,
              EndType.Polygon,
              MITER_LIMIT,
              arcTol
            );
      if (ring.length === 0) break;
      clearingRings.push(ring);
    }

    if (clearingRings.length === 0) continue;
    const ringPointSets = clearingRings.map((ring) => ring.map((path) => path64ToPoints(path)));

    for (let pass = 1; pass <= passes; pass++) {
      const zStart = pass === 1 ? 0 : -Math.min(targetDepthMm, (pass - 1) * stepdownMm);
      const zTarget = -Math.min(targetDepthMm, pass * stepdownMm);
      const desiredRampLen = Math.max(MIN_RAMP_LENGTH_MM, Math.abs(zTarget - zStart) / tanRamp);

      for (const ringLoops of ringPointSets) {
        const orderedRingLoops = orderClosedLoopsNearestNeighbor(
          ringLoops,
          (pts) => pts,
          pocketCursor,
          true
        );

        for (const { item: rawPts, entryIndex } of orderedRingLoops) {
          const pts = rotateClosedLoop(rawPts, entryIndex);

          if (useHelical) {
            // Case 1: Circular pocket ring -> helical G2/G3 entry directly along the ring
            const circle = detectCircleLoop(pts);
            if (circle) {
              const startAngle =
                segments.length > 0
                  ? Math.atan2(
                      segments[segments.length - 1].y2 - circle.cy,
                      segments[segments.length - 1].x2 - circle.cx
                    )
                  : 0;
              const endPt = emitHelicalDescent(
                circle.cx,
                circle.cy,
                circle.r,
                startAngle,
                zStart,
                zTarget,
                circle.clockwise,
                rampFeed,
                job.tool.feedRateMmMin,
                segments
              );
              pocketCursor.x = endPt.x;
              pocketCursor.y = endPt.y;
              continue;
            }

            // Case 2: Tight plunge zone (perimeter shorter than 5° linear ramp) -> safe inscribed helix
            const { totalLen } = computeClosedLoopLengths(pts);
            if (totalLen < desiredRampLen && pts.length >= 3) {
              let cx = 0;
              let cy = 0;
              for (const p of pts) {
                cx += p.x;
                cy += p.y;
              }
              cx /= pts.length;
              cy /= pts.length;
              const centerPt: Point2D = { x: cx, y: cy };

              if (pointInPolygon(centerPt, pts)) {
                const clearance = minDistanceToDomain(centerPt, domainLoops);
                if (clearance >= 0.35) {
                  const rHelix = Math.min(
                    clearance * 0.85,
                    Math.max(MIN_HELIX_RADIUS_MM, job.tool.diameterMm * 0.4),
                    3.0
                  );
                  if (rHelix >= MIN_HELIX_RADIUS_MM) {
                    const endPt = emitHelicalDescent(
                      cx,
                      cy,
                      rHelix,
                      0,
                      zStart,
                      zTarget,
                      false, // CCW climb-milling helix
                      rampFeed,
                      job.tool.feedRateMmMin,
                      segments
                    );
                    emitLevelLoopFromLead(pts, endPt, zTarget, job.tool.feedRateMmMin, segments);
                    if (segments.length > 0) {
                      pocketCursor.x = segments[segments.length - 1].x2;
                      pocketCursor.y = segments[segments.length - 1].y2;
                    }
                    continue;
                  }
                }
              }
            }
          }

          emitRampedLoop(pts, zStart, zTarget, job.tool.feedRateMmMin, rampFeed, segments);
          if (segments.length > 0) {
            pocketCursor.x = segments[segments.length - 1].x2;
            pocketCursor.y = segments[segments.length - 1].y2;
          }
        }
      }
    }
  }

  return segments;
}
