import { Contour2D, Point2D } from '../types';

const EPSILON = 1e-6;
/** Maximum nested `INSERT` block recursion depth allowed during DXF import. */
export const MAX_DXF_INSERT_DEPTH = 16;
/** Maximum `cols` or `rows` grid repeat count allowed on a single DXF `INSERT` entity. */
export const MAX_DXF_INSERT_ARRAY_AXIS = 256;
/** Maximum total grid instances (`cols * rows`) allowed on a single DXF `INSERT` entity. */
export const MAX_DXF_INSERT_GRID_CELLS = 4096;
/** Maximum total contours permitted from a single DXF import before aborting. */
export const MAX_DXF_CONTOURS = 20_000;
/** Maximum total vertices permitted across all contours in a single DXF import. */
export const MAX_DXF_TOTAL_VERTICES = 250_000;
const MAX_SPLINE_DEPTH = 14;

/** 2D affine matrix [a, b, c, d, e, f] mapping (x, y) -> (a*x + c*y + e, b*x + d*y + f) */
type Matrix2D = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix2D, p: Point2D): Point2D {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function matrixMaxScale(m: Matrix2D): number {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return Math.max(1e-6, sx, sy);
}

interface DxfPair {
  code: number;
  value: string;
}

interface DxfVertex {
  x: number;
  y: number;
  bulge: number;
}

type DxfEntity =
  | {
      type: 'LINE';
      layer: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      type: 'LWPOLYLINE';
      layer: string;
      closed: boolean;
      vertices: DxfVertex[];
    }
  | {
      type: 'CIRCLE';
      layer: string;
      cx: number;
      cy: number;
      r: number;
    }
  | {
      type: 'ARC';
      layer: string;
      cx: number;
      cy: number;
      r: number;
      startAngleDeg: number;
      endAngleDeg: number;
    }
  | {
      type: 'ELLIPSE';
      layer: string;
      cx: number;
      cy: number;
      majorDx: number;
      majorDy: number;
      ratio: number;
      startParam: number;
      endParam: number;
    }
  | {
      type: 'SPLINE';
      layer: string;
      closed: boolean;
      degree: number;
      knots: number[];
      controlPoints: Point2D[];
      weights: number[];
      fitPoints: Point2D[];
    }
  | {
      type: 'INSERT';
      layer: string;
      blockName: string;
      x: number;
      y: number;
      scaleX: number;
      scaleY: number;
      rotationDeg: number;
      cols: number;
      rows: number;
      colSpacing: number;
      rowSpacing: number;
    };

interface DxfBlock {
  name: string;
  baseX: number;
  baseY: number;
  entities: DxfEntity[];
}

export interface DxfImportOptions {
  /** Chord error tolerance for flattening arcs, circles, ellipses, and splines in mm (default 0.05) */
  curveToleranceMm?: number;
  /** Endpoint tolerance for chaining adjacent open LINE/ARC segments into closed contours in mm (default 0.05) */
  joinToleranceMm?: number;
  /** Fallback mm-per-drawing-unit scale when `$INSUNITS` is 0 or missing (default 1.0 = mm) */
  defaultUnitScaleMm?: number;
  /** Whether to stitch touching open segments on the same layer (default true) */
  stitchOpenSegments?: boolean;
}

export interface DxfParseResult {
  contours: Contour2D[];
  unitScaleMm: number;
  unitName: string;
  layers: string[];
}

function insunitsToMm(code: number, fallback: number): { scale: number; name: string } {
  switch (code) {
    case 1:
      return { scale: 25.4, name: 'inches' };
    case 2:
      return { scale: 304.8, name: 'feet' };
    case 4:
      return { scale: 1.0, name: 'millimeters' };
    case 5:
      return { scale: 10.0, name: 'centimeters' };
    case 6:
      return { scale: 1000.0, name: 'meters' };
    case 14:
      return { scale: 100.0, name: 'decimeters' };
    default:
      return { scale: fallback, name: fallback === 25.4 ? 'inches' : 'millimeters' };
  }
}

function tokenizeDxf(dxfText: string): DxfPair[] {
  const rawLines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: DxfPair[] = [];
  let i = 0;
  while (i + 1 < rawLines.length) {
    const codeStr = rawLines[i].trim();
    if (codeStr === '') {
      i++;
      continue;
    }
    const code = Number.parseInt(codeStr, 10);
    if (!Number.isFinite(code)) {
      i++;
      continue;
    }
    const value = rawLines[i + 1].trim();
    pairs.push({ code, value });
    i += 2;
  }
  return pairs;
}

function parseFloatSafe(val: string, fallback = 0): number {
  const n = Number.parseFloat(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseIntSafe(val: string, fallback = 0): number {
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseEntityRecord(
  entityType: string,
  pairs: DxfPair[]
): DxfEntity | null {
  let layer = '0';
  let paperSpace = 0;

  for (const p of pairs) {
    if (p.code === 8 && p.value) layer = p.value;
    else if (p.code === 67) paperSpace = parseIntSafe(p.value, 0);
  }

  if (paperSpace === 1) return null;

  switch (entityType) {
    case 'LINE': {
      let x1 = 0;
      let y1 = 0;
      let x2 = 0;
      let y2 = 0;
      for (const p of pairs) {
        if (p.code === 10) x1 = parseFloatSafe(p.value);
        else if (p.code === 20) y1 = parseFloatSafe(p.value);
        else if (p.code === 11) x2 = parseFloatSafe(p.value);
        else if (p.code === 21) y2 = parseFloatSafe(p.value);
      }
      return { type: 'LINE', layer, x1, y1, x2, y2 };
    }

    case 'LWPOLYLINE': {
      let closed = false;
      const vertices: DxfVertex[] = [];
      let current: DxfVertex | null = null;

      for (const p of pairs) {
        if (p.code === 70) {
          closed = (parseIntSafe(p.value) & 1) !== 0;
        } else if (p.code === 10) {
          if (current) vertices.push(current);
          current = { x: parseFloatSafe(p.value), y: 0, bulge: 0 };
        } else if (p.code === 20 && current) {
          current.y = parseFloatSafe(p.value);
        } else if (p.code === 42 && current) {
          current.bulge = parseFloatSafe(p.value);
        }
      }
      if (current) vertices.push(current);
      if (vertices.length < 2) return null;
      return { type: 'LWPOLYLINE', layer, closed, vertices };
    }

    case 'CIRCLE': {
      let cx = 0;
      let cy = 0;
      let r = 0;
      for (const p of pairs) {
        if (p.code === 10) cx = parseFloatSafe(p.value);
        else if (p.code === 20) cy = parseFloatSafe(p.value);
        else if (p.code === 40) r = parseFloatSafe(p.value);
      }
      if (r <= EPSILON) return null;
      return { type: 'CIRCLE', layer, cx, cy, r };
    }

    case 'ARC': {
      let cx = 0;
      let cy = 0;
      let r = 0;
      let startAngleDeg = 0;
      let endAngleDeg = 360;
      for (const p of pairs) {
        if (p.code === 10) cx = parseFloatSafe(p.value);
        else if (p.code === 20) cy = parseFloatSafe(p.value);
        else if (p.code === 40) r = parseFloatSafe(p.value);
        else if (p.code === 50) startAngleDeg = parseFloatSafe(p.value);
        else if (p.code === 51) endAngleDeg = parseFloatSafe(p.value);
      }
      if (r <= EPSILON) return null;
      return { type: 'ARC', layer, cx, cy, r, startAngleDeg, endAngleDeg };
    }

    case 'ELLIPSE': {
      let cx = 0;
      let cy = 0;
      let majorDx = 1;
      let majorDy = 0;
      let ratio = 1;
      let startParam = 0;
      let endParam = Math.PI * 2;
      for (const p of pairs) {
        if (p.code === 10) cx = parseFloatSafe(p.value);
        else if (p.code === 20) cy = parseFloatSafe(p.value);
        else if (p.code === 11) majorDx = parseFloatSafe(p.value);
        else if (p.code === 21) majorDy = parseFloatSafe(p.value);
        else if (p.code === 40) ratio = parseFloatSafe(p.value, 1);
        else if (p.code === 41) startParam = parseFloatSafe(p.value, 0);
        else if (p.code === 42) endParam = parseFloatSafe(p.value, Math.PI * 2);
      }
      if (Math.hypot(majorDx, majorDy) <= EPSILON || Math.abs(ratio) <= EPSILON) {
        return null;
      }
      return {
        type: 'ELLIPSE',
        layer,
        cx,
        cy,
        majorDx,
        majorDy,
        ratio,
        startParam,
        endParam,
      };
    }

    case 'SPLINE': {
      let closed = false;
      let degree = 3;
      const knots: number[] = [];
      const controlPoints: Point2D[] = [];
      const weights: number[] = [];
      const fitPoints: Point2D[] = [];

      let curCtrl: Point2D | null = null;
      let curFit: Point2D | null = null;

      for (const p of pairs) {
        if (p.code === 70) {
          closed = (parseIntSafe(p.value) & 1) !== 0;
        } else if (p.code === 71) {
          degree = Math.max(1, parseIntSafe(p.value, 3));
        } else if (p.code === 40) {
          knots.push(parseFloatSafe(p.value));
        } else if (p.code === 41) {
          weights.push(parseFloatSafe(p.value, 1));
        } else if (p.code === 10) {
          if (curCtrl) controlPoints.push(curCtrl);
          curCtrl = { x: parseFloatSafe(p.value), y: 0 };
        } else if (p.code === 20 && curCtrl) {
          curCtrl.y = parseFloatSafe(p.value);
        } else if (p.code === 11) {
          if (curFit) fitPoints.push(curFit);
          curFit = { x: parseFloatSafe(p.value), y: 0 };
        } else if (p.code === 21 && curFit) {
          curFit.y = parseFloatSafe(p.value);
        }
      }
      if (curCtrl) controlPoints.push(curCtrl);
      if (curFit) fitPoints.push(curFit);

      if (controlPoints.length < 2 && fitPoints.length < 2) return null;
      return {
        type: 'SPLINE',
        layer,
        closed,
        degree,
        knots,
        controlPoints,
        weights,
        fitPoints,
      };
    }

    case 'INSERT': {
      let blockName = '';
      let x = 0;
      let y = 0;
      let scaleX = 1;
      let scaleY = 1;
      let rotationDeg = 0;
      let cols = 1;
      let rows = 1;
      let colSpacing = 0;
      let rowSpacing = 0;

      for (const p of pairs) {
        if (p.code === 2) blockName = p.value;
        else if (p.code === 10) x = parseFloatSafe(p.value);
        else if (p.code === 20) y = parseFloatSafe(p.value);
        else if (p.code === 41) scaleX = parseFloatSafe(p.value, 1);
        else if (p.code === 42) scaleY = parseFloatSafe(p.value, 1);
        else if (p.code === 50) rotationDeg = parseFloatSafe(p.value, 0);
        else if (p.code === 70) cols = Math.max(1, parseIntSafe(p.value, 1));
        else if (p.code === 71) rows = Math.max(1, parseIntSafe(p.value, 1));
        else if (p.code === 44) colSpacing = parseFloatSafe(p.value, 0);
        else if (p.code === 45) rowSpacing = parseFloatSafe(p.value, 0);
      }
      if (!blockName) return null;
      return {
        type: 'INSERT',
        layer,
        blockName,
        x,
        y,
        scaleX,
        scaleY,
        rotationDeg,
        cols,
        rows,
        colSpacing,
        rowSpacing,
      };
    }

    default:
      return null;
  }
}

function parseEntityStream(pairs: DxfPair[], startIdx: number, endTokens: Set<string>): {
  entities: DxfEntity[];
  nextIdx: number;
} {
  const entities: DxfEntity[] = [];
  let i = startIdx;

  while (i < pairs.length) {
    const cur = pairs[i];
    if (cur.code === 0) {
      const upper = cur.value.toUpperCase();
      if (endTokens.has(upper)) {
        return { entities, nextIdx: i };
      }

      if (upper === 'POLYLINE') {
        // Classic R12 POLYLINE -> VERTEX* -> SEQEND
        let layer = '0';
        let closed = false;
        let paperSpace = 0;
        let is3DOrMesh = false;
        i++;
        while (i < pairs.length && pairs[i].code !== 0) {
          const p = pairs[i];
          if (p.code === 8 && p.value) layer = p.value;
          else if (p.code === 67) paperSpace = parseIntSafe(p.value, 0);
          else if (p.code === 70) {
            const flags = parseIntSafe(p.value, 0);
            closed = (flags & 1) !== 0;
            // Skip 3D polygon meshes (16) and polyface meshes (64)
            is3DOrMesh = (flags & (16 | 64)) !== 0;
          }
          i++;
        }

        const vertices: DxfVertex[] = [];
        while (i < pairs.length) {
          if (pairs[i].code === 0) {
            const subType = pairs[i].value.toUpperCase();
            if (subType === 'SEQEND') {
              i++;
              while (i < pairs.length && pairs[i].code !== 0) i++;
              break;
            }
            if (subType === 'VERTEX') {
              let x = 0;
              let y = 0;
              let bulge = 0;
              let vFlags = 0;
              i++;
              while (i < pairs.length && pairs[i].code !== 0) {
                const p = pairs[i];
                if (p.code === 10) x = parseFloatSafe(p.value);
                else if (p.code === 20) y = parseFloatSafe(p.value);
                else if (p.code === 42) bulge = parseFloatSafe(p.value);
                else if (p.code === 70) vFlags = parseIntSafe(p.value);
                i++;
              }
              // Skip spline frame control vertices (16) and polyface face records (128)
              if ((vFlags & (16 | 128)) === 0) {
                vertices.push({ x, y, bulge });
              }
              continue;
            }
            // Unexpected entity without SEQEND: exit polyline cleanly
            break;
          }
          i++;
        }

        if (!paperSpace && !is3DOrMesh && vertices.length >= 2) {
          entities.push({ type: 'LWPOLYLINE', layer, closed, vertices });
        }
        continue;
      }

      // Standard single-record entity
      const recPairs: DxfPair[] = [];
      i++;
      while (i < pairs.length && pairs[i].code !== 0) {
        recPairs.push(pairs[i]);
        i++;
      }
      const parsed = parseEntityRecord(upper, recPairs);
      if (parsed) entities.push(parsed);
      continue;
    }
    i++;
  }

  return { entities, nextIdx: i };
}

function pointsClose(a: Point2D, b: Point2D, eps = EPSILON): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

function finalizePoints(raw: Point2D[], closed: boolean): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const p of raw) {
    if (cleaned.length === 0 || !pointsClose(cleaned[cleaned.length - 1], p)) {
      cleaned.push(p);
    }
  }
  if (closed && cleaned.length > 2 && pointsClose(cleaned[0], cleaned[cleaned.length - 1])) {
    cleaned.pop();
  }
  return cleaned;
}

function arcSegmentCount(radius: number, sweepRad: number, tol: number): number {
  const absSweep = Math.abs(sweepRad);
  if (radius <= tol || absSweep < 1e-6) return 2;
  const cosHalf = Math.max(-1, Math.min(1, 1 - tol / radius));
  const maxStep = 2 * Math.acos(cosHalf);
  if (maxStep <= 1e-4) return Math.min(2048, Math.max(8, Math.ceil(absSweep / 0.02)));
  return Math.min(2048, Math.max(2, Math.ceil(absSweep / maxStep)));
}

function flattenCircularArc(
  cx: number,
  cy: number,
  r: number,
  startRad: number,
  sweepRad: number,
  tolLocal: number,
  includeStart: boolean,
  out: Point2D[]
): void {
  const steps = arcSegmentCount(r, sweepRad, tolLocal);
  const startStep = includeStart ? 0 : 1;
  for (let i = startStep; i <= steps; i++) {
    const angle = startRad + (sweepRad * i) / steps;
    out.push({
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
    });
  }
}

function flattenBulgeSegment(
  p1: Point2D,
  p2: Point2D,
  bulge: number,
  tolLocal: number,
  out: Point2D[]
): void {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < EPSILON) return;

  if (Math.abs(bulge) < 1e-7) {
    out.push(p2);
    return;
  }

  const absB = Math.abs(bulge);
  const radius = (chord * (1 + bulge * bulge)) / (4 * absB);
  const sweepRad = 4 * Math.atan(bulge); // signed: >0 CCW, <0 CW
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  const h = (chord * (1 - bulge * bulge)) / (4 * bulge);
  const cx = mx + nx * h;
  const cy = my + ny * h;
  const startRad = Math.atan2(p1.y - cy, p1.x - cx);

  const steps = arcSegmentCount(radius, sweepRad, tolLocal);
  for (let i = 1; i < steps; i++) {
    const a = startRad + (sweepRad * i) / steps;
    out.push({
      x: cx + radius * Math.cos(a),
      y: cy + radius * Math.sin(a),
    });
  }
  out.push(p2);
}

function pointLineDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dx * (a.y - p.y) - (a.x - p.x) * dy) / Math.sqrt(lenSq);
}

function flattenParametricCurve(
  evalPt: (t: number) => Point2D,
  t0: number,
  t1: number,
  p0: Point2D,
  p1: Point2D,
  tolLocal: number,
  out: Point2D[],
  depth = 0
): void {
  const tm = 0.5 * (t0 + t1);
  const pm = evalPt(tm);
  if (pointLineDistance(pm, p0, p1) <= tolLocal || depth >= MAX_SPLINE_DEPTH) {
    const pq1 = evalPt(t0 + 0.25 * (t1 - t0));
    const pq3 = evalPt(t0 + 0.75 * (t1 - t0));
    if (
      Math.max(pointLineDistance(pq1, p0, p1), pointLineDistance(pq3, p0, p1)) <= tolLocal ||
      depth >= MAX_SPLINE_DEPTH
    ) {
      out.push(p1);
      return;
    }
  }
  flattenParametricCurve(evalPt, t0, tm, p0, pm, tolLocal, out, depth + 1);
  flattenParametricCurve(evalPt, tm, t1, pm, p1, tolLocal, out, depth + 1);
}

/**
 * Evaluates a rational B-spline (NURBS) at parameter `t` using Cox-de Boor.
 */
function evaluateNurbs(
  t: number,
  degree: number,
  knots: number[],
  ctrlPts: Point2D[],
  weights: number[]
): Point2D {
  const n = ctrlPts.length;
  const p = Math.min(degree, n - 1);
  const tMin = knots[p];
  const tMax = knots[n];
  const u = Math.max(tMin, Math.min(tMax, t));

  // Find knot span index k such that knots[k] <= u < knots[k+1]
  let k = p;
  if (u >= tMax - 1e-12) {
    k = n - 1;
    while (k > p && knots[k] >= tMax - 1e-12) k--;
  } else {
    for (let i = p; i < n; i++) {
      if (u >= knots[i] && u < knots[i + 1]) {
        k = i;
        break;
      }
    }
  }

  // De Boor in homogeneous coordinates (x*w, y*w, w)
  const dX: number[] = [];
  const dY: number[] = [];
  const dW: number[] = [];
  for (let j = 0; j <= p; j++) {
    const idx = Math.max(0, Math.min(n - 1, k - p + j));
    const w = weights[idx] ?? 1;
    dX.push(ctrlPts[idx].x * w);
    dY.push(ctrlPts[idx].y * w);
    dW.push(w);
  }

  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i0 = k - p + j;
      const denom = knots[i0 + p + 1 - r] - knots[i0];
      const alpha = Math.abs(denom) > 1e-12 ? (u - knots[i0]) / denom : 0;
      dX[j] = (1 - alpha) * dX[j - 1] + alpha * dX[j];
      dY[j] = (1 - alpha) * dY[j - 1] + alpha * dY[j];
      dW[j] = (1 - alpha) * dW[j - 1] + alpha * dW[j];
    }
  }

  const wFinal = Math.abs(dW[p]) > 1e-12 ? dW[p] : 1;
  return { x: dX[p] / wFinal, y: dY[p] / wFinal };
}

function buildClampedUniformKnots(numCtrl: number, degree: number): number[] {
  const p = Math.min(degree, numCtrl - 1);
  const total = numCtrl + p + 1;
  const knots: number[] = [];
  const interior = total - 2 * (p + 1);
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let i = 1; i <= interior; i++) knots.push(i / (interior + 1));
  for (let i = 0; i <= p; i++) knots.push(1);
  return knots;
}

function flattenSpline(
  entity: Extract<DxfEntity, { type: 'SPLINE' }>,
  tolLocal: number
): { points: Point2D[]; closed: boolean } {
  const ctrl = entity.controlPoints;
  if (ctrl.length < 2) {
    const pts = finalizePoints(entity.fitPoints, entity.closed);
    return { points: pts, closed: entity.closed };
  }

  const degree = Math.max(1, Math.min(entity.degree, ctrl.length - 1));
  const knots =
    entity.knots.length === ctrl.length + degree + 1
      ? entity.knots
      : buildClampedUniformKnots(ctrl.length, degree);
  const weights =
    entity.weights.length === ctrl.length
      ? entity.weights
      : new Array<number>(ctrl.length).fill(1);

  const evalPt = (t: number) => evaluateNurbs(t, degree, knots, ctrl, weights);
  const tStart = knots[degree];
  const tEnd = knots[ctrl.length];
  if (tEnd - tStart < 1e-9) {
    return { points: finalizePoints(ctrl, entity.closed), closed: entity.closed };
  }

  // Split at unique knot spans for guaranteed feature capture
  const spanBreaks: number[] = [tStart];
  for (let i = degree + 1; i <= ctrl.length; i++) {
    const kv = Math.max(tStart, Math.min(tEnd, knots[i]));
    if (kv - spanBreaks[spanBreaks.length - 1] > 1e-9) {
      spanBreaks.push(kv);
    }
  }
  if (spanBreaks[spanBreaks.length - 1] < tEnd - 1e-9) {
    spanBreaks.push(tEnd);
  }

  const out: Point2D[] = [evalPt(spanBreaks[0])];
  for (let i = 0; i < spanBreaks.length - 1; i++) {
    const a = spanBreaks[i];
    const b = spanBreaks[i + 1];
    flattenParametricCurve(evalPt, a, b, evalPt(a), evalPt(b), tolLocal, out);
  }

  const isClosed =
    entity.closed ||
    (out.length > 3 && pointsClose(out[0], out[out.length - 1], Math.max(tolLocal * 2, 1e-4)));
  return { points: finalizePoints(out, isClosed), closed: isClosed };
}

interface FlattenBudget {
  n: number;
  vertices: number;
}

function flattenEntitiesToContours(
  entities: DxfEntity[],
  blocks: Map<string, DxfBlock>,
  matrix: Matrix2D,
  inheritedLayer: string | undefined,
  curveTolMm: number,
  counter: FlattenBudget,
  out: Contour2D[],
  depth = 0,
  visitingBlocks: Set<string> = new Set()
): void {
  const maxScale = matrixMaxScale(matrix);
  const tolLocal = Math.max(1e-5, curveTolMm / maxScale);

  for (const ent of entities) {
    const resolvedLayer =
      ent.layer === '0' && inheritedLayer ? inheritedLayer : ent.layer || '0';

    if (ent.type === 'INSERT') {
      if (depth >= MAX_DXF_INSERT_DEPTH) continue;
      if (visitingBlocks.has(ent.blockName)) continue;
      const block = blocks.get(ent.blockName);
      if (!block) continue;

      if (
        ent.cols > MAX_DXF_INSERT_ARRAY_AXIS ||
        ent.rows > MAX_DXF_INSERT_ARRAY_AXIS ||
        ent.cols * ent.rows > MAX_DXF_INSERT_GRID_CELLS
      ) {
        throw new Error(
          `DXF INSERT "${ent.blockName}" array (${ent.cols}×${ent.rows}) exceeds maximum allowed limit (${MAX_DXF_INSERT_ARRAY_AXIS}/axis, ${MAX_DXF_INSERT_GRID_CELLS} cells) — explode or reduce array repeats in CAD before importing.`
        );
      }

      const rad = (ent.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const sx = Math.abs(ent.scaleX) < 1e-9 ? 1 : ent.scaleX;
      const sy = Math.abs(ent.scaleY) < 1e-9 ? 1 : ent.scaleY;

      visitingBlocks.add(ent.blockName);
      try {
        for (let r = 0; r < ent.rows; r++) {
          for (let c = 0; c < ent.cols; c++) {
            const ox = ent.x + c * ent.colSpacing;
            const oy = ent.y + r * ent.rowSpacing;

            // T(ox, oy) * R(rad) * S(sx, sy) * T(-baseX, -baseY)
            const tBase: Matrix2D = [1, 0, 0, 1, -block.baseX, -block.baseY];
            const sMat: Matrix2D = [sx, 0, 0, sy, 0, 0];
            const rMat: Matrix2D = [cos, sin, -sin, cos, 0, 0];
            const tPos: Matrix2D = [1, 0, 0, 1, ox, oy];
            const localMat = multiplyMatrix(
              tPos,
              multiplyMatrix(rMat, multiplyMatrix(sMat, tBase))
            );
            const nextMat = multiplyMatrix(matrix, localMat);

            flattenEntitiesToContours(
              block.entities,
              blocks,
              nextMat,
              resolvedLayer,
              curveTolMm,
              counter,
              out,
              depth + 1,
              visitingBlocks
            );
          }
        }
      } finally {
        visitingBlocks.delete(ent.blockName);
      }
      continue;
    }

    let localPts: Point2D[] = [];
    let closed = false;

    switch (ent.type) {
      case 'LINE': {
        localPts = [
          { x: ent.x1, y: ent.y1 },
          { x: ent.x2, y: ent.y2 },
        ];
        closed = false;
        break;
      }

      case 'LWPOLYLINE': {
        closed = ent.closed;
        const verts = ent.vertices;
        if (verts.length < 2) break;
        localPts.push({ x: verts[0].x, y: verts[0].y });
        const segCount = closed ? verts.length : verts.length - 1;
        for (let i = 0; i < segCount; i++) {
          const v1 = verts[i];
          const v2 = verts[(i + 1) % verts.length];
          flattenBulgeSegment(v1, v2, v1.bulge, tolLocal, localPts);
        }
        break;
      }

      case 'CIRCLE': {
        closed = true;
        flattenCircularArc(ent.cx, ent.cy, ent.r, 0, Math.PI * 2, tolLocal, true, localPts);
        break;
      }

      case 'ARC': {
        const startRad = (ent.startAngleDeg * Math.PI) / 180;
        let sweepDeg = ent.endAngleDeg - ent.startAngleDeg;
        while (sweepDeg <= 0) sweepDeg += 360;
        const sweepRad = (sweepDeg * Math.PI) / 180;
        closed = sweepDeg >= 360 - 1e-4;
        flattenCircularArc(ent.cx, ent.cy, ent.r, startRad, sweepRad, tolLocal, true, localPts);
        break;
      }

      case 'ELLIPSE': {
        const majorLen = Math.hypot(ent.majorDx, ent.majorDy);
        const ux = ent.majorDx / majorLen;
        const uy = ent.majorDy / majorLen;
        const vx = -uy;
        const vy = ux;
        const minorLen = majorLen * ent.ratio;

        let sweep = ent.endParam - ent.startParam;
        if (sweep <= 0) sweep += Math.PI * 2;
        closed = Math.abs(sweep - Math.PI * 2) < 1e-3;

        const evalEll = (t: number): Point2D => {
          const ct = Math.cos(t);
          const st = Math.sin(t);
          return {
            x: ent.cx + ux * majorLen * ct + vx * minorLen * st,
            y: ent.cy + uy * majorLen * ct + vy * minorLen * st,
          };
        };

        const chunks = Math.max(4, Math.ceil(sweep / (Math.PI / 2)));
        localPts.push(evalEll(ent.startParam));
        for (let i = 0; i < chunks; i++) {
          const a = ent.startParam + (sweep * i) / chunks;
          const b = ent.startParam + (sweep * (i + 1)) / chunks;
          flattenParametricCurve(evalEll, a, b, evalEll(a), evalEll(b), tolLocal, localPts);
        }
        break;
      }

      case 'SPLINE': {
        const res = flattenSpline(ent, tolLocal);
        localPts = res.points;
        closed = res.closed;
        break;
      }
    }

    const mmPts = finalizePoints(
      localPts.map((p) => applyMatrix(matrix, p)),
      closed
    );
    if (mmPts.length >= (closed ? 3 : 2)) {
      if (out.length + 1 > MAX_DXF_CONTOURS) {
        throw new Error(
          `DXF contour count exceeds maximum allowed limit (${MAX_DXF_CONTOURS}) while expanding ${ent.type} on layer "${resolvedLayer}" — simplify or split the DXF in CAD before importing.`
        );
      }
      counter.vertices += mmPts.length;
      if (counter.vertices > MAX_DXF_TOTAL_VERTICES) {
        throw new Error(
          `DXF vertex count (${counter.vertices}) exceeds maximum allowed limit (${MAX_DXF_TOTAL_VERTICES}) while expanding ${ent.type} on layer "${resolvedLayer}" — simplify dense splines/polylines before importing.`
        );
      }
      counter.n += 1;
      out.push({
        id: `dxf-${ent.type.toLowerCase()}-${counter.n}`,
        layerId: resolvedLayer,
        closed,
        points: mmPts,
      });
    }
  }
}

/**
 * Chains open contours on the same layer whose endpoints touch within `joinTolMm`,
 * closing loops automatically when a chain's head meets its tail.
 */
function stitchOpenContours(contours: Contour2D[], joinTolMm: number): Contour2D[] {
  const closedList: Contour2D[] = [];
  const openByLayer = new Map<string, Contour2D[]>();

  for (const c of contours) {
    if (c.closed) {
      closedList.push(c);
    } else {
      const lid = c.layerId ?? '0';
      const arr = openByLayer.get(lid);
      if (arr) arr.push(c);
      else openByLayer.set(lid, [c]);
    }
  }

  const result: Contour2D[] = [...closedList];
  let stitchedCounter = 0;

  for (const [layerId, openContours] of openByLayer.entries()) {
    const used = new Array<boolean>(openContours.length).fill(false);

    for (let i = 0; i < openContours.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      let chain = [...openContours[i].points];

      let extended = true;
      while (extended) {
        extended = false;
        const head = chain[0];
        const tail = chain[chain.length - 1];

        let bestIdx = -1;
        let bestDist = joinTolMm;
        let attachMode: 'tail_start' | 'tail_end' | 'head_end' | 'head_start' = 'tail_start';

        for (let j = 0; j < openContours.length; j++) {
          if (used[j]) continue;
          const pts = openContours[j].points;
          const cStart = pts[0];
          const cEnd = pts[pts.length - 1];

          const dTS = Math.hypot(tail.x - cStart.x, tail.y - cStart.y);
          if (dTS <= bestDist) {
            bestDist = dTS;
            bestIdx = j;
            attachMode = 'tail_start';
          }
          const dTE = Math.hypot(tail.x - cEnd.x, tail.y - cEnd.y);
          if (dTE <= bestDist) {
            bestDist = dTE;
            bestIdx = j;
            attachMode = 'tail_end';
          }
          const dHE = Math.hypot(head.x - cEnd.x, head.y - cEnd.y);
          if (dHE <= bestDist) {
            bestDist = dHE;
            bestIdx = j;
            attachMode = 'head_end';
          }
          const dHS = Math.hypot(head.x - cStart.x, head.y - cStart.y);
          if (dHS <= bestDist) {
            bestDist = dHS;
            bestIdx = j;
            attachMode = 'head_start';
          }
        }

        if (bestIdx >= 0) {
          used[bestIdx] = true;
          const segPts = openContours[bestIdx].points;
          if (attachMode === 'tail_start') {
            chain.push(...segPts.slice(1));
          } else if (attachMode === 'tail_end') {
            chain.push(...[...segPts].reverse().slice(1));
          } else if (attachMode === 'head_end') {
            chain = [...segPts.slice(0, -1), ...chain];
          } else {
            chain = [...[...segPts].reverse().slice(0, -1), ...chain];
          }
          extended = true;
        }
      }

      const isNowClosed =
        chain.length >= 3 &&
        Math.hypot(
          chain[0].x - chain[chain.length - 1].x,
          chain[0].y - chain[chain.length - 1].y
        ) <= joinTolMm;

      const cleaned = finalizePoints(chain, isNowClosed);
      if (cleaned.length >= (isNowClosed ? 3 : 2)) {
        stitchedCounter += 1;
        result.push({
          id: isNowClosed
            ? `dxf-loop-${stitchedCounter}`
            : `dxf-path-${stitchedCounter}`,
          layerId,
          closed: isNowClosed,
          points: cleaned,
        });
      }
    }
  }

  return result;
}

/**
 * Pure TypeScript ASCII DXF vector importer.
 * Zero DOM, React, or Three.js dependencies — runs cleanly in Web Workers and Node/Vitest.
 *
 * - Reads `$INSUNITS` from `HEADER` (mm, in, cm, m, ft) and converts to millimeters (`+Y` up).
 * - Parses `LINE`, `LWPOLYLINE` (with bulge arcs), classic `POLYLINE`/`VERTEX`/`SEQEND`,
 *   `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE` (Cox-de Boor NURBS), and `INSERT` (`BLOCKS` transforms).
 * - Preserves DXF layer names (`group code 8`) on `Contour2D.layerId`.
 * - Automatically stitches touching open `LINE`/`ARC` entities on the same layer into closed contours.
 */
export function parseDxf(dxfText: string, options: DxfImportOptions = {}): DxfParseResult {
  const curveTolMm = Math.max(1e-4, options.curveToleranceMm ?? 0.05);
  const joinTolMm = Math.max(1e-4, options.joinToleranceMm ?? 0.05);
  const defaultScale = options.defaultUnitScaleMm ?? 1.0;
  const shouldStitch = options.stitchOpenSegments !== false;

  const pairs = tokenizeDxf(dxfText);
  let insunits = 0;
  const blocks = new Map<string, DxfBlock>();
  const entities: DxfEntity[] = [];

  let i = 0;
  while (i < pairs.length) {
    if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'SECTION') {
      i++;
      if (i >= pairs.length) break;
      const sectionName =
        pairs[i].code === 2 ? pairs[i].value.toUpperCase() : '';
      i++;

      if (sectionName === 'HEADER') {
        let curVar = '';
        while (i < pairs.length) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC') {
            i++;
            break;
          }
          if (pairs[i].code === 9) {
            curVar = pairs[i].value.toUpperCase();
          } else if (curVar === '$INSUNITS' && pairs[i].code === 70) {
            insunits = parseIntSafe(pairs[i].value, 0);
          }
          i++;
        }
      } else if (sectionName === 'BLOCKS') {
        while (i < pairs.length) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC') {
            i++;
            break;
          }
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'BLOCK') {
            let blockName = '';
            let baseX = 0;
            let baseY = 0;
            i++;
            while (i < pairs.length && pairs[i].code !== 0) {
              const p = pairs[i];
              if (p.code === 2) blockName = p.value;
              else if (p.code === 10) baseX = parseFloatSafe(p.value);
              else if (p.code === 20) baseY = parseFloatSafe(p.value);
              i++;
            }
            const parsed = parseEntityStream(pairs, i, new Set(['ENDBLK', 'ENDSEC']));
            i = parsed.nextIdx;
            if (i < pairs.length && pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDBLK') {
              i++;
              while (i < pairs.length && pairs[i].code !== 0) i++;
            }
            if (blockName) {
              blocks.set(blockName, {
                name: blockName,
                baseX,
                baseY,
                entities: parsed.entities,
              });
            }
            continue;
          }
          i++;
        }
      } else if (sectionName === 'ENTITIES') {
        const parsed = parseEntityStream(pairs, i, new Set(['ENDSEC', 'EOF']));
        entities.push(...parsed.entities);
        i = parsed.nextIdx;
        if (i < pairs.length && pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC') {
          i++;
        }
      } else {
        // Skip TABLES, CLASSES, OBJECTS, THUMBNAILIMAGE, etc.
        while (i < pairs.length) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC') {
            i++;
            break;
          }
          i++;
        }
      }
      continue;
    }
    i++;
  }

  const { scale: unitScaleMm, name: unitName } = insunitsToMm(insunits, defaultScale);
  const rootMatrix: Matrix2D = [unitScaleMm, 0, 0, unitScaleMm, 0, 0];
  const rawContours: Contour2D[] = [];
  flattenEntitiesToContours(
    entities,
    blocks,
    rootMatrix,
    undefined,
    curveTolMm,
    { n: 0, vertices: 0 },
    rawContours,
    0,
    new Set()
  );

  const contours = shouldStitch ? stitchOpenContours(rawContours, joinTolMm) : rawContours;
  const layerSet = new Set<string>();
  for (const c of contours) {
    if (c.layerId) layerSet.add(c.layerId);
  }

  return {
    contours,
    unitScaleMm,
    unitName,
    layers: Array.from(layerSet),
  };
}

/**
 * Convenience wrapper matching `parseSvgToContours` signature.
 */
export function parseDxfToContours(
  dxfText: string,
  options: DxfImportOptions = {}
): Contour2D[] {
  return parseDxf(dxfText, options).contours;
}
