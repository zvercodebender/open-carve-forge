import {
  ArcFittingParams,
  MOVE_ARC,
  MOVE_FEED,
  ToolpathSegment,
} from './types';

const DEFAULT_ARC_TOL_MM = 0.03;
const DEFAULT_MIN_RADIUS_MM = 0.25;
const DEFAULT_MAX_RADIUS_MM = 2000;
const MAX_FITTED_SWEEP_RAD = Math.PI + 0.02;
const MIN_ARC_SEGMENTS = 3;

interface Point3D {
  x: number;
  y: number;
  z: number;
}

/**
 * Computes the signed angular sweep (radians) of a `MOVE_ARC` segment.
 * Negative for CW (`G2`), positive for CCW (`G3`). Handles full 360° arcs cleanly.
 */
export function arcSweepRad(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  clockwise: boolean
): number {
  const chord = Math.hypot(x2 - x1, y2 - y1);
  if (chord < 1e-4) {
    return clockwise ? -2 * Math.PI : 2 * Math.PI;
  }

  const a1 = Math.atan2(y1 - cy, x1 - cx);
  const a2 = Math.atan2(y2 - cy, x2 - cx);
  let delta = a2 - a1;

  if (clockwise) {
    while (delta >= 0) delta -= 2 * Math.PI;
    if (delta < -2 * Math.PI) delta += 2 * Math.PI;
  } else {
    while (delta <= 0) delta += 2 * Math.PI;
    if (delta > 2 * Math.PI) delta -= 2 * Math.PI;
  }
  return delta;
}

/**
 * Returns the true 3D travel length of any `ToolpathSegment` (arc/helix length for `MOVE_ARC`).
 */
export function segmentLengthMm(seg: ToolpathSegment): number {
  if (
    seg.type === MOVE_ARC &&
    seg.cx !== undefined &&
    seg.cy !== undefined &&
    seg.clockwise !== undefined
  ) {
    const r = Math.hypot(seg.x1 - seg.cx, seg.y1 - seg.cy);
    if (r > 1e-6) {
      const sweep = Math.abs(
        arcSweepRad(seg.x1, seg.y1, seg.x2, seg.y2, seg.cx, seg.cy, seg.clockwise)
      );
      return Math.hypot(r * sweep, seg.z2 - seg.z1);
    }
  }
  return Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1, seg.z2 - seg.z1);
}

/**
 * Expands a `MOVE_ARC` segment (planar or 3D helical) into linear sub-segments for
 * Three.js / Canvas2D preview buffers and 3D carved wood material-removal simulation.
 */
export function tessellateArcSegment(
  seg: ToolpathSegment,
  chordTolMm = 0.12
): ToolpathSegment[] {
  if (
    seg.type !== MOVE_ARC ||
    seg.cx === undefined ||
    seg.cy === undefined ||
    seg.clockwise === undefined
  ) {
    return [seg];
  }

  const r1 = Math.hypot(seg.x1 - seg.cx, seg.y1 - seg.cy);
  const r2 = Math.hypot(seg.x2 - seg.cx, seg.y2 - seg.cy);
  const r = 0.5 * (r1 + r2);
  if (r < 1e-4) {
    return [{ ...seg, type: MOVE_FEED, cx: undefined, cy: undefined, clockwise: undefined }];
  }

  const startAngle = Math.atan2(seg.y1 - seg.cy, seg.x1 - seg.cx);
  const sweep = arcSweepRad(seg.x1, seg.y1, seg.x2, seg.y2, seg.cx, seg.cy, seg.clockwise);
  const absSweep = Math.abs(sweep);

  const tol = Math.max(0.01, chordTolMm);
  const cosHalf = Math.max(-1, Math.min(1, 1 - tol / r));
  const maxStep = 2 * Math.acos(cosHalf);
  const steps = Math.min(
    128,
    Math.max(4, maxStep > 1e-4 ? Math.ceil(absSweep / maxStep) : Math.ceil(absSweep / 0.15))
  );

  const out: ToolpathSegment[] = [];
  let px = seg.x1;
  let py = seg.y1;
  let pz = seg.z1;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const isLast = i === steps;
    const angle = startAngle + sweep * t;
    const ri = r1 + (r2 - r1) * t;
    const nx = isLast ? seg.x2 : seg.cx + ri * Math.cos(angle);
    const ny = isLast ? seg.y2 : seg.cy + ri * Math.sin(angle);
    const nz = isLast ? seg.z2 : seg.z1 + (seg.z2 - seg.z1) * t;

    out.push({
      type: MOVE_ARC,
      x1: px,
      y1: py,
      z1: pz,
      x2: nx,
      y2: ny,
      z2: nz,
      feedRate: seg.feedRate,
    });
    px = nx;
    py = ny;
    pz = nz;
  }

  return out;
}

/**
 * Solves a 3x3 linear system A * x = b using Gaussian elimination with partial pivoting.
 */
function solve3x3(A: number[][], b: number[]): [number, number, number] | null {
  const m = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];

  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(m[col][col]);
    for (let r = col + 1; r < 3; r++) {
      const v = Math.abs(m[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }
    const piv = m[col][col];
    for (let c = col; c < 4; c++) m[col][c] /= piv;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = m[r][col];
      for (let c = col; c < 4; c++) {
        m[r][c] -= factor * m[col][c];
      }
    }
  }

  return [m[0][3], m[1][3], m[2][3]];
}

/**
 * Fits a circle to `pts[start..end]` via Kåsa algebraic least-squares and projects
 * the resulting center strictly onto the perpendicular bisector of `pts[start] -> pts[end]`
 * so start and end radii are identical to float64 precision (prevents GRBL Error 33).
 */
function fitCircleBisectorExact(
  pts: Point3D[],
  start: number,
  end: number
): { cx: number; cy: number; r: number } | null {
  const p0 = pts[start];
  const pEnd = pts[end];
  const chordDx = pEnd.x - p0.x;
  const chordDy = pEnd.y - p0.y;
  const chordLen = Math.hypot(chordDx, chordDy);
  if (chordLen < 1e-4) return null;

  const count = end - start + 1;
  if (count < 4) return null;

  // Center coordinates around p0 for numerical stability
  let sXX = 0;
  let sXY = 0;
  let sYY = 0;
  let sX = 0;
  let sY = 0;
  let sXZ = 0;
  let sYZ = 0;
  let sZ = 0;

  for (let i = start; i <= end; i++) {
    const ux = pts[i].x - p0.x;
    const uy = pts[i].y - p0.y;
    const z = ux * ux + uy * uy;
    sXX += ux * ux;
    sXY += ux * uy;
    sYY += uy * uy;
    sX += ux;
    sY += uy;
    sXZ += ux * z;
    sYZ += uy * z;
    sZ += z;
  }

  const sol = solve3x3(
    [
      [2 * sXX, 2 * sXY, sX],
      [2 * sXY, 2 * sYY, sY],
      [2 * sX, 2 * sY, count],
    ],
    [sXZ, sYZ, sZ]
  );

  let rawCx: number;
  let rawCy: number;

  if (sol) {
    rawCx = p0.x + sol[0];
    rawCy = p0.y + sol[1];
  } else {
    // Fallback to 3-point circumcircle
    const pm = pts[(start + end) >> 1];
    const ax = pm.x - p0.x;
    const ay = pm.y - p0.y;
    const bx = pEnd.x - p0.x;
    const by = pEnd.y - p0.y;
    const det = 2 * (ax * by - ay * bx);
    if (Math.abs(det) < 1e-9) return null;
    const a2 = ax * ax + ay * ay;
    const b2 = bx * bx + by * by;
    rawCx = p0.x + (by * a2 - ay * b2) / det;
    rawCy = p0.y + (ax * b2 - bx * a2) / det;
  }

  if (!Number.isFinite(rawCx) || !Number.isFinite(rawCy)) return null;

  // Project onto exact perpendicular bisector of p0 -> pEnd
  const mx = 0.5 * (p0.x + pEnd.x);
  const my = 0.5 * (p0.y + pEnd.y);
  const nx = -chordDy / chordLen;
  const ny = chordDx / chordLen;
  const h = (rawCx - mx) * nx + (rawCy - my) * ny;
  const cx = mx + h * nx;
  const cy = my + h * ny;
  const r = Math.hypot(p0.x - cx, p0.y - cy);

  if (!Number.isFinite(r) || r < 1e-4) return null;
  return { cx, cy, r };
}

function wrapAngleDiff(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

function validateArcCandidate(
  pts: Point3D[],
  start: number,
  end: number,
  tolMm: number,
  minRadiusMm: number,
  maxRadiusMm: number
): { cx: number; cy: number; r: number; clockwise: boolean } | null {
  const fit = fitCircleBisectorExact(pts, start, end);
  if (!fit) return null;
  const { cx, cy, r } = fit;
  if (r < minRadiusMm || r > maxRadiusMm) return null;

  // 1. Check monotonic winding, no sharp corners, and total sweep <= 180°
  let totalSweep = 0;
  let direction = 0; // +1 CCW, -1 CW
  const stepAngles: number[] = [];

  for (let i = start; i < end; i++) {
    const a1 = Math.atan2(pts[i].y - cy, pts[i].x - cx);
    const a2 = Math.atan2(pts[i + 1].y - cy, pts[i + 1].x - cx);
    const da = wrapAngleDiff(a2 - a1);
    if (Math.abs(da) < 1e-6) return null;
    if (direction === 0) {
      direction = da > 0 ? 1 : -1;
    } else if ((da > 0 ? 1 : -1) !== direction) {
      return null;
    }
    totalSweep += Math.abs(da);
    if (totalSweep > MAX_FITTED_SWEEP_RAD) return null;
    stepAngles.push(Math.abs(da));

    // Reject sharp interior vertices (> 40° turn between consecutive chords)
    if (i > start) {
      const v1x = pts[i].x - pts[i - 1].x;
      const v1y = pts[i].y - pts[i - 1].y;
      const v2x = pts[i + 1].x - pts[i].x;
      const v2y = pts[i + 1].y - pts[i].y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 > 1e-7 && l2 > 1e-7) {
        const cosTurn = (v1x * v2x + v1y * v2y) / (l1 * l2);
        if (cosTurn < Math.cos((40 * Math.PI) / 180)) return null;
      }
    }
  }

  // Must actually bend noticeably (avoid replacing straight lines with huge R=1999mm arcs)
  if (totalSweep < 0.05) return null;
  const clockwise = direction < 0;

  // 2. Check vertex radial deviation AND chord midpoint sagitta deviation
  for (let i = start; i <= end; i++) {
    const dr = Math.abs(Math.hypot(pts[i].x - cx, pts[i].y - cy) - r);
    if (dr > tolMm) return null;
  }
  for (let i = start; i < end; i++) {
    const mx = 0.5 * (pts[i].x + pts[i + 1].x);
    const my = 0.5 * (pts[i].y + pts[i + 1].y);
    const dMid = Math.abs(Math.hypot(mx - cx, my - cy) - r);
    if (dMid > tolMm) return null;
  }

  // 3. Tangent alignment at start & end chords (prevents rounding off adjacent straight segments)
  const checkEndpointTangent = (pOnCircle: Point3D, chordDx: number, chordDy: number, stepRad: number): boolean => {
    const chordLen = Math.hypot(chordDx, chordDy);
    if (chordLen < 1e-7) return false;
    const ux = (pOnCircle.x - cx) / r;
    const uy = (pOnCircle.y - cy) / r;
    // Unit tangent along arc direction
    const tx = clockwise ? uy : -uy;
    const ty = clockwise ? -ux : ux;
    const dot = (chordDx * tx + chordDy * ty) / chordLen;
    const maxAngle = 0.5 * stepRad + 0.12;
    return dot >= Math.cos(Math.min(0.65, maxAngle));
  };

  if (
    !checkEndpointTangent(
      pts[start],
      pts[start + 1].x - pts[start].x,
      pts[start + 1].y - pts[start].y,
      stepAngles[0]
    )
  ) {
    return null;
  }
  if (
    !checkEndpointTangent(
      pts[end],
      pts[end].x - pts[end - 1].x,
      pts[end].y - pts[end - 1].y,
      stepAngles[stepAngles.length - 1]
    )
  ) {
    return null;
  }

  // 4. Verify Z varies linearly with arc angle (planar constant-Z or uniform-slope helix)
  const z0 = pts[start].z;
  const zEnd = pts[end].z;
  const dzTotal = zEnd - z0;
  let cumAngle = 0;
  for (let i = start; i < end; i++) {
    cumAngle += stepAngles[i - start];
    const expectedZ = z0 + dzTotal * (cumAngle / totalSweep);
    if (Math.abs(pts[i + 1].z - expectedZ) > tolMm) return null;
  }

  return { cx, cy, r, clockwise };
}

function fitChainToArcs(
  pts: Point3D[],
  feedRate: number,
  tolMm: number,
  minRadiusMm: number,
  maxRadiusMm: number,
  out: ToolpathSegment[]
): void {
  const segCount = pts.length - 1;
  let i = 0;

  while (i < segCount) {
    let bestEnd = -1;
    let bestArc: { cx: number; cy: number; r: number; clockwise: boolean } | null = null;

    if (i + MIN_ARC_SEGMENTS <= segCount) {
      let k = i + MIN_ARC_SEGMENTS;
      while (k <= segCount) {
        const candidate = validateArcCandidate(pts, i, k, tolMm, minRadiusMm, maxRadiusMm);
        if (!candidate) {
          break;
        }
        bestEnd = k;
        bestArc = candidate;
        k++;
      }
    }

    if (bestArc && bestEnd >= i + MIN_ARC_SEGMENTS) {
      out.push({
        type: MOVE_ARC,
        x1: pts[i].x,
        y1: pts[i].y,
        z1: pts[i].z,
        x2: pts[bestEnd].x,
        y2: pts[bestEnd].y,
        z2: pts[bestEnd].z,
        feedRate,
        cx: bestArc.cx,
        cy: bestArc.cy,
        clockwise: bestArc.clockwise,
      });
      i = bestEnd;
    } else {
      out.push({
        type: MOVE_FEED,
        x1: pts[i].x,
        y1: pts[i].y,
        z1: pts[i].z,
        x2: pts[i + 1].x,
        y2: pts[i + 1].y,
        z2: pts[i + 1].z,
        feedRate,
      });
      i++;
    }
  }
}

/**
 * Compresses contiguous sequences of short linear `MOVE_FEED` segments into exact tangent
 * `MOVE_ARC` (`G2`/`G3`) circular or uniform-slope helical arcs within `toleranceMm`.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function fitArcsToSegments(
  segments: ToolpathSegment[],
  options?: ArcFittingParams
): ToolpathSegment[] {
  if (options?.enabled === false || segments.length < MIN_ARC_SEGMENTS) {
    return segments;
  }

  const tolMm = Math.max(0.002, options?.toleranceMm ?? DEFAULT_ARC_TOL_MM);
  const minRadiusMm = Math.max(0.1, options?.minRadiusMm ?? DEFAULT_MIN_RADIUS_MM);
  const maxRadiusMm = Math.max(minRadiusMm + 1, options?.maxRadiusMm ?? DEFAULT_MAX_RADIUS_MM);

  const out: ToolpathSegment[] = [];
  let chainPts: Point3D[] = [];
  let chainFeed = 0;

  const flushChain = () => {
    if (chainPts.length >= 2) {
      fitChainToArcs(chainPts, chainFeed, tolMm, minRadiusMm, maxRadiusMm, out);
    }
    chainPts = [];
  };

  for (const seg of segments) {
    const isLateralFeed =
      seg.type === MOVE_FEED && Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) > 1e-5;

    if (!isLateralFeed) {
      flushChain();
      out.push(seg);
      continue;
    }

    if (chainPts.length === 0) {
      chainPts = [
        { x: seg.x1, y: seg.y1, z: seg.z1 },
        { x: seg.x2, y: seg.y2, z: seg.z2 },
      ];
      chainFeed = seg.feedRate;
      continue;
    }

    const last = chainPts[chainPts.length - 1];
    const continuous =
      Math.hypot(seg.x1 - last.x, seg.y1 - last.y) <= 1e-4 &&
      Math.abs(seg.z1 - last.z) <= 1e-4 &&
      Math.abs(seg.feedRate - chainFeed) <= 1e-3;

    if (continuous) {
      chainPts.push({ x: seg.x2, y: seg.y2, z: seg.z2 });
    } else {
      flushChain();
      chainPts = [
        { x: seg.x1, y: seg.y1, z: seg.z1 },
        { x: seg.x2, y: seg.y2, z: seg.z2 },
      ];
      chainFeed = seg.feedRate;
    }
  }

  flushChain();
  return out;
}
