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
import {
  HoldingTabParams,
  JobConfig,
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

interface TabInterval {
  start: number;
  end: number;
}

function normalizeContours(job: JobConfig): Paths64 {
  const rawPaths: Paths64 = [];
  for (const contour of job.contours) {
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
  finalDepthMm?: number
): void {
  if (pts.length < 3) return;
  const { edgeLens, totalLen } = computeClosedLoopLengths(pts);
  if (totalLen < 1e-4) return;

  const dz = Math.abs(zTarget - zStart);
  const tanRamp = Math.tan((DEFAULT_RAMP_ANGLE_DEG * Math.PI) / 180);
  const desiredRampLen = Math.max(MIN_RAMP_LENGTH_MM, dz / tanRamp);
  const rampLen = Math.min(desiredRampLen, totalLen);

  // Build ordered arc-length breakpoints for the ramp (original vertices within [0, rampLen] plus rampLen)
  const rampStops: number[] = [0];
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    acc += edgeLens[i];
    if (acc > 1e-6 && acc < rampLen - 1e-6) {
      rampStops.push(acc);
    }
  }
  if (rampLen > 1e-6) {
    rampStops.push(rampLen);
  }

  // 1. Sloped linear ramp entry from zStart down to zTarget
  for (let i = 0; i < rampStops.length - 1; i++) {
    const d1 = rampStops[i];
    const d2 = rampStops[i + 1];
    if (d2 - d1 < 1e-6) continue;
    const p1 = sampleLoopAtDistance(pts, edgeLens, totalLen, d1);
    const p2 = sampleLoopAtDistance(pts, edgeLens, totalLen, d2);
    const z1 = zStart + (zTarget - zStart) * (d1 / rampLen);
    const z2 = zStart + (zTarget - zStart) * (d2 / rampLen);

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

  // Determine holding tab intervals if active on this pass
  let tabIntervals: TabInterval[] = [];
  let tabTopZ = zTarget;
  if (
    tabs &&
    tabs.tabCount > 0 &&
    tabs.tabWidthMm > 0 &&
    tabs.tabHeightMm > 0 &&
    finalDepthMm !== undefined
  ) {
    tabTopZ = Math.min(0, -Math.abs(finalDepthMm) + tabs.tabHeightMm);
    if (zTarget < tabTopZ - 1e-4) {
      const spacing = totalLen / tabs.tabCount;
      const halfTab = Math.min(tabs.tabWidthMm / 2, spacing * 0.4);
      for (let i = 0; i < tabs.tabCount; i++) {
        const center = (i + 0.5) * spacing;
        tabIntervals.push({
          start: Math.max(0, center - halfTab),
          end: Math.min(totalLen, center + halfTab),
        });
      }
    }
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

  // Add holding tab transitions (trapezoidal ramp up/down) into [rampLen, rampLen + totalLen]
  const tabRampLen = tabs ? Math.min(tabs.tabWidthMm * 0.2, tabs.tabHeightMm, 1.0) : 0;
  for (const tab of tabIntervals) {
    const keyPoints = [
      tab.start,
      tab.start + tabRampLen,
      tab.end - tabRampLen,
      tab.end,
    ];
    for (const kp of keyPoints) {
      let d = kp;
      while (d < rampLen) d += totalLen;
      if (d > rampLen + 1e-6 && d < rampLen + totalLen - 1e-6) {
        cutStops.add(d);
      }
    }
  }

  const zAtLoopDist = (dist: number): number => {
    if (tabIntervals.length === 0) return zTarget;
    const dMod = ((dist % totalLen) + totalLen) % totalLen;
    for (const tab of tabIntervals) {
      if (dMod >= tab.start && dMod <= tab.end) {
        if (tabRampLen > 1e-4 && dMod < tab.start + tabRampLen) {
          const t = (dMod - tab.start) / tabRampLen;
          return zTarget + (tabTopZ - zTarget) * t;
        }
        if (tabRampLen > 1e-4 && dMod > tab.end - tabRampLen) {
          const t = (tab.end - dMod) / tabRampLen;
          return zTarget + (tabTopZ - zTarget) * t;
        }
        return tabTopZ;
      }
    }
    return zTarget;
  };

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

  const segments: ToolpathSegment[] = [];
  const rampFeed = Math.max(50, Math.min(job.tool.feedRateMmMin, job.tool.plungeRateMmMin));

  for (let pass = 1; pass <= passes; pass++) {
    const zStart = pass === 1 ? 0 : -Math.min(targetDepthMm, (pass - 1) * stepdownMm);
    const zTarget = -Math.min(targetDepthMm, pass * stepdownMm);

    for (const path of profilePaths) {
      const pts = path64ToPoints(path);
      emitRampedLoop(
        pts,
        zStart,
        zTarget,
        job.tool.feedRateMmMin,
        rampFeed,
        segments,
        job.profileTabs,
        targetDepthMm
      );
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
  if (normalized.length === 0) return [];

  if (job.mode === 'profile') {
    return solveProfileCutout(job, normalized);
  }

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

  // Precompute concentric inward clearing rings directly from activeToolCenterDomain
  const clearingRings: Paths64[] = [];
  for (let k = 0; k < MAX_OFFSET_RINGS; k++) {
    const ring =
      k === 0
        ? activeToolCenterDomain
        : inflatePaths(
            activeToolCenterDomain,
            -k * stepoverMm * CLIPPER_SCALE,
            JoinType.Miter,
            EndType.Polygon,
            MITER_LIMIT,
            arcTol
          );
    if (ring.length === 0) break;
    clearingRings.push(ring);
  }

  if (clearingRings.length === 0) return [];

  const segments: ToolpathSegment[] = [];
  const rampFeed = Math.max(50, Math.min(job.tool.feedRateMmMin, job.tool.plungeRateMmMin));

  for (let pass = 1; pass <= passes; pass++) {
    const zStart = pass === 1 ? 0 : -Math.min(targetDepthMm, (pass - 1) * stepdownMm);
    const zTarget = -Math.min(targetDepthMm, pass * stepdownMm);

    for (const ring of clearingRings) {
      for (const path of ring) {
        const pts = path64ToPoints(path);
        emitRampedLoop(pts, zStart, zTarget, job.tool.feedRateMmMin, rampFeed, segments);
      }
    }
  }

  return segments;
}
