import { Contour2D, Point2D } from '../types';

const MM_PER_INCH = 25.4;
const DEFAULT_DPI = 96;
const PX_TO_MM = MM_PER_INCH / DEFAULT_DPI;
const EPSILON = 1e-6;
const MAX_SUBDIV_DEPTH = 16;
/** Maximum allowed `<g>` / `<a>` / `<svg>` nesting depth during SVG import. */
export const MAX_SVG_NESTING_DEPTH = 64;
/** Maximum total contours permitted from a single SVG import before aborting. */
export const MAX_SVG_CONTOURS = 20_000;
/** Maximum total vertices permitted across all contours in a single SVG import. */
export const MAX_SVG_TOTAL_VERTICES = 250_000;
/** Maximum attributes parsed per SVG element before ignoring excess attributes. */
export const MAX_SVG_ELEMENT_ATTRS = 128;
const FORBIDDEN_ATTR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 2D affine matrix [a, b, c, d, e, f] mapping (x, y) -> (a*x + c*y + e, b*x + d*y + f) */
type Matrix2D = [number, number, number, number, number, number];

const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];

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

interface ParsedLength {
  value: number;
  unit: string;
  mm: number;
}

function parseLengthMm(raw: string | undefined): ParsedLength | null {
  if (!raw) return null;
  const match = raw
    .trim()
    .match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(mm|cm|in|px|pt|pc|%)?$/i);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = (match[2] ?? '').toLowerCase();
  if (unit === '%') return null;

  let mm: number;
  switch (unit) {
    case 'mm':
      mm = value;
      break;
    case 'cm':
      mm = value * 10;
      break;
    case 'in':
      mm = value * MM_PER_INCH;
      break;
    case 'pt':
      mm = value * (MM_PER_INCH / 72);
      break;
    case 'pc':
      mm = value * (MM_PER_INCH / 6);
      break;
    case 'px':
    case '':
    default:
      mm = value * PX_TO_MM;
      break;
  }
  return { value, unit, mm };
}

/**
 * Parse a numeric attribute value in SVG user units.
 * If the attribute explicitly specifies a physical unit (mm/in/cm/pt/pc),
 * converts to SVG user units (px at 96 DPI).
 */
function parseUserCoord(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const match = raw
    .trim()
    .match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(mm|cm|in|px|pt|pc)?$/i);
  if (!match) return fallback;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return fallback;
  const unit = (match[2] ?? '').toLowerCase();
  switch (unit) {
    case 'mm':
      return value / PX_TO_MM;
    case 'cm':
      return (value * 10) / PX_TO_MM;
    case 'in':
      return value * DEFAULT_DPI;
    case 'pt':
      return (value * DEFAULT_DPI) / 72;
    case 'pc':
      return (value * DEFAULT_DPI) / 6;
    case 'px':
    case '':
    default:
      return value;
  }
}

function isAttrNameStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) || // A-Z
    (c >= 97 && c <= 122) || // a-z
    c === 95 || // _
    c === 58 // :
  );
}

function isAttrNameChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    isAttrNameStart(ch) ||
    (c >= 48 && c <= 57) || // 0-9
    c === 45 || // -
    c === 46 // .
  );
}

/**
 * Linear-time pure-TS SVG attribute scanner (zero regex backtracking, null-prototype
 * result map, case-insensitive prototype-pollution key filtering, and per-element cap).
 */
function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  const len = attrText.length;
  let i = 0;
  let count = 0;

  while (i < len && count < MAX_SVG_ELEMENT_ATTRS) {
    // Skip whitespace and stray non-name characters
    while (i < len && /\s/.test(attrText[i])) i++;
    if (i >= len) break;
    if (!isAttrNameStart(attrText[i])) {
      i++;
      continue;
    }

    const nameStart = i;
    while (i < len && isAttrNameChar(attrText[i])) i++;
    const key = attrText.slice(nameStart, i);

    while (i < len && /\s/.test(attrText[i])) i++;
    if (i >= len || attrText[i] !== '=') {
      continue;
    }
    i++; // consume '='
    while (i < len && /\s/.test(attrText[i])) i++;
    if (i >= len) break;

    let value = '';
    const quote = attrText[i];
    if (quote === '"' || quote === "'") {
      i++;
      const valStart = i;
      while (i < len && attrText[i] !== quote) i++;
      value = attrText.slice(valStart, i);
      if (i < len) i++; // consume closing quote
    } else {
      const valStart = i;
      while (i < len && !/[\s"'=<>`]/.test(attrText[i])) i++;
      value = attrText.slice(valStart, i);
    }

    if (FORBIDDEN_ATTR_KEYS.has(key.toLowerCase())) continue;
    attrs[key] = value;
    count++;
  }

  return attrs;
}

function parseTransform(transformStr: string | undefined): Matrix2D {
  if (!transformStr) return IDENTITY_MATRIX;
  let result: Matrix2D = IDENTITY_MATRIX;
  const fnRegex = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  let match: RegExpExecArray | null;

  while ((match = fnRegex.exec(transformStr)) !== null) {
    const fn = match[1].toLowerCase();
    const args = extractNumbers(match[2]);
    let m: Matrix2D = IDENTITY_MATRIX;

    switch (fn) {
      case 'matrix':
        if (args.length >= 6) {
          m = [args[0], args[1], args[2], args[3], args[4], args[5]];
        }
        break;
      case 'translate': {
        const tx = args[0] ?? 0;
        const ty = args[1] ?? 0;
        m = [1, 0, 0, 1, tx, ty];
        break;
      }
      case 'scale': {
        const sx = args[0] ?? 1;
        const sy = args.length >= 2 ? args[1] : sx;
        m = [sx, 0, 0, sy, 0, 0];
        break;
      }
      case 'rotate': {
        const deg = args[0] ?? 0;
        const rad = (deg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        if (args.length >= 3) {
          const cx = args[1];
          const cy = args[2];
          m = multiplyMatrix(
            [1, 0, 0, 1, cx, cy],
            multiplyMatrix([cos, sin, -sin, cos, 0, 0], [1, 0, 0, 1, -cx, -cy])
          );
        } else {
          m = [cos, sin, -sin, cos, 0, 0];
        }
        break;
      }
      case 'skewx': {
        const rad = ((args[0] ?? 0) * Math.PI) / 180;
        m = [1, 0, Math.tan(rad), 1, 0, 0];
        break;
      }
      case 'skewy': {
        const rad = ((args[0] ?? 0) * Math.PI) / 180;
        m = [1, Math.tan(rad), 0, 1, 0, 0];
        break;
      }
    }

    result = multiplyMatrix(result, m);
  }

  return result;
}

function extractNumbers(input: string): number[] {
  const nums: number[] = [];
  const regex = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const n = Number.parseFloat(match[0]);
    if (Number.isFinite(n)) nums.push(n);
  }
  return nums;
}

function pointLineDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  return Math.abs(dx * (a.y - p.y) - (a.x - p.x) * dy) / Math.sqrt(lenSq);
}

function pointsClose(a: Point2D, b: Point2D, eps = EPSILON): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

function flattenQuadraticBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  tol: number,
  out: Point2D[],
  depth = 0
): void {
  // Exact max deviation of quadratic Bezier from chord p0->p2 is at t=0.5:
  // |B(0.5) - (p0+p2)/2| = 0.25 * |p0 - 2*p1 + p2|
  const err = 0.25 * Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
  if (err <= tol || depth >= MAX_SUBDIV_DEPTH) {
    out.push(p2);
    return;
  }

  const q0: Point2D = { x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) };
  const q1: Point2D = { x: 0.5 * (p1.x + p2.x), y: 0.5 * (p1.y + p2.y) };
  const mid: Point2D = { x: 0.5 * (q0.x + q1.x), y: 0.5 * (q0.y + q1.y) };

  flattenQuadraticBezier(p0, q0, mid, tol, out, depth + 1);
  flattenQuadraticBezier(mid, q1, p2, tol, out, depth + 1);
}

function flattenCubicBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  tol: number,
  out: Point2D[],
  depth = 0
): void {
  const d1 = pointLineDistance(p1, p0, p3);
  const d2 = pointLineDistance(p2, p0, p3);
  // Conservative flatness bound for cubic Bezier (actual max <= 0.75 * max(d1, d2))
  const err = 0.75 * Math.max(d1, d2);

  if (err <= tol || depth >= MAX_SUBDIV_DEPTH) {
    out.push(p3);
    return;
  }

  const p01: Point2D = { x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) };
  const p12: Point2D = { x: 0.5 * (p1.x + p2.x), y: 0.5 * (p1.y + p2.y) };
  const p23: Point2D = { x: 0.5 * (p2.x + p3.x), y: 0.5 * (p2.y + p3.y) };
  const p012: Point2D = { x: 0.5 * (p01.x + p12.x), y: 0.5 * (p01.y + p12.y) };
  const p123: Point2D = { x: 0.5 * (p12.x + p23.x), y: 0.5 * (p12.y + p23.y) };
  const mid: Point2D = { x: 0.5 * (p012.x + p123.x), y: 0.5 * (p012.y + p123.y) };

  flattenCubicBezier(p0, p01, p012, mid, tol, out, depth + 1);
  flattenCubicBezier(mid, p123, p23, p3, tol, out, depth + 1);
}

interface CenterArcParams {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  phiRad: number;
  theta1: number;
  deltaTheta: number;
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const dot = ux * vx + uy * vy;
  const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (len < 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, dot / len));
  const sign = ux * vy - uy * vx < 0 ? -1 : 1;
  return sign * Math.acos(cos);
}

/**
 * W3C SVG 1.1 Appendix F.6.5 / F.6.6 endpoint-to-center arc conversion.
 */
function endpointToCenterArc(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  xAxisRotationDeg: number,
  largeArcFlag: boolean,
  sweepFlag: boolean,
  x2: number,
  y2: number
): CenterArcParams | null {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) return null;
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) return null;

  const phiRad = ((xAxisRotationDeg % 360) * Math.PI) / 180;
  const cosPhi = Math.cos(phiRad);
  const sinPhi = Math.sin(phiRad);

  // Step 1: Compute (x1', y1')
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // F.6.6.3: Ensure radii are large enough
  const rxSqInit = rx * rx;
  const rySqInit = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const lambda = x1pSq / rxSqInit + y1pSq / rySqInit;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  // Step 2: Compute (cx', cy')
  const rxSq = rx * rx;
  const rySq = ry * ry;
  const num = Math.max(0, rxSq * rySq - rxSq * y1pSq - rySq * x1pSq);
  const den = rxSq * y1pSq + rySq * x1pSq;
  const coef = (largeArcFlag === sweepFlag ? -1 : 1) * (den > 1e-12 ? Math.sqrt(num / den) : 0);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  // Step 3: Compute (cx, cy) from (cx', cy')
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  // Step 4: Compute theta1 and deltaTheta
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const theta1 = vectorAngle(1, 0, ux, uy);
  let deltaTheta = vectorAngle(ux, uy, vx, vy);

  if (!sweepFlag && deltaTheta > 0) {
    deltaTheta -= 2 * Math.PI;
  } else if (sweepFlag && deltaTheta < 0) {
    deltaTheta += 2 * Math.PI;
  }

  return { cx, cy, rx, ry, phiRad, theta1, deltaTheta };
}

function evalEllipticalArc(arc: CenterArcParams, theta: number): Point2D {
  const cosPhi = Math.cos(arc.phiRad);
  const sinPhi = Math.sin(arc.phiRad);
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  return {
    x: arc.cx + cosPhi * arc.rx * cosT - sinPhi * arc.ry * sinT,
    y: arc.cy + sinPhi * arc.rx * cosT + cosPhi * arc.ry * sinT,
  };
}

function flattenArcSpan(
  evalMm: (theta: number) => Point2D,
  t0: number,
  t1: number,
  p0: Point2D,
  p1: Point2D,
  tol: number,
  out: Point2D[],
  depth = 0
): void {
  const tm = 0.5 * (t0 + t1);
  const pm = evalMm(tm);
  const errMid = pointLineDistance(pm, p0, p1);

  if (errMid <= tol || depth >= MAX_SUBDIV_DEPTH) {
    // Also verify quarter points so S-like or asymmetric transforms don't hide sagitta
    const pq1 = evalMm(t0 + 0.25 * (t1 - t0));
    const pq3 = evalMm(t0 + 0.75 * (t1 - t0));
    const errQ = Math.max(pointLineDistance(pq1, p0, p1), pointLineDistance(pq3, p0, p1));
    if (errQ <= tol || depth >= MAX_SUBDIV_DEPTH) {
      out.push(p1);
      return;
    }
  }

  flattenArcSpan(evalMm, t0, tm, p0, pm, tol, out, depth + 1);
  flattenArcSpan(evalMm, tm, t1, pm, p1, tol, out, depth + 1);
}

function flattenEllipticalArcMm(
  arc: CenterArcParams,
  toMm: (p: Point2D) => Point2D,
  tol: number,
  out: Point2D[]
): void {
  const evalMm = (theta: number) => toMm(evalEllipticalArc(arc, theta));
  // Split into chunks <= 90 degrees so midpoint error is always well-behaved
  const chunks = Math.max(1, Math.ceil(Math.abs(arc.deltaTheta) / (Math.PI / 2)));
  const step = arc.deltaTheta / chunks;

  let tStart = arc.theta1;
  let pStart = evalMm(tStart);

  for (let i = 1; i <= chunks; i++) {
    const tEnd = arc.theta1 + i * step;
    const pEnd = evalMm(tEnd);
    flattenArcSpan(evalMm, tStart, tEnd, pStart, pEnd, tol, out, 0);
    tStart = tEnd;
    pStart = pEnd;
  }
}

class PathDataScanner {
  private pos = 0;
  private readonly len: number;

  constructor(private readonly src: string) {
    this.len = src.length;
  }

  skipSeparators(): void {
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') {
        this.pos++;
      } else {
        break;
      }
    }
  }

  hasMore(): boolean {
    this.skipSeparators();
    return this.pos < this.len;
  }

  peekCommand(): string | null {
    this.skipSeparators();
    if (this.pos >= this.len) return null;
    const ch = this.src[this.pos];
    if (/[a-zA-Z]/.test(ch)) {
      return ch;
    }
    return null;
  }

  readCommand(): string | null {
    const cmd = this.peekCommand();
    if (cmd !== null) {
      this.pos++;
    }
    return cmd;
  }

  readNumber(): number | null {
    this.skipSeparators();
    if (this.pos >= this.len) return null;
    const sub = this.src.slice(this.pos);
    const match = sub.match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (!match) return null;
    this.pos += match[0].length;
    const val = Number.parseFloat(match[0]);
    return Number.isFinite(val) ? val : null;
  }

  /** SVG arc flags ('0' or '1') may appear adjacent without delimiters (e.g., "0150,25"). */
  readFlag(): boolean | null {
    this.skipSeparators();
    if (this.pos >= this.len) return null;
    const ch = this.src[this.pos];
    if (ch === '0' || ch === '1') {
      this.pos++;
      return ch === '1';
    }
    return null;
  }
}

function finalizeSubpathPoints(rawPts: Point2D[], closed: boolean): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const pt of rawPts) {
    if (cleaned.length === 0 || !pointsClose(cleaned[cleaned.length - 1], pt)) {
      cleaned.push(pt);
    }
  }
  if (closed && cleaned.length > 2 && pointsClose(cleaned[0], cleaned[cleaned.length - 1])) {
    cleaned.pop();
  }
  return cleaned;
}

function parsePathElement(
  d: string,
  baseId: string,
  toMm: (p: Point2D) => Point2D,
  tol: number
): Contour2D[] {
  const scanner = new PathDataScanner(d);
  const contours: Contour2D[] = [];

  let cur: Point2D = { x: 0, y: 0 };
  let start: Point2D = { x: 0, y: 0 };
  let lastCubicCtrl: Point2D | null = null;
  let lastQuadCtrl: Point2D | null = null;
  let prevCmd = '';
  let activeCmd = '';

  let currentPts: Point2D[] = [];
  let subIndex = 0;

  const flushSubpath = (closed: boolean) => {
    const cleaned = finalizeSubpathPoints(currentPts, closed);
    if (cleaned.length >= (closed ? 3 : 2)) {
      contours.push({
        id: subIndex === 0 ? baseId : `${baseId}-${subIndex}`,
        closed,
        points: cleaned,
      });
      subIndex++;
    }
    currentPts = [];
  };

  while (scanner.hasMore()) {
    const nextCmd = scanner.readCommand();
    if (nextCmd !== null) {
      activeCmd = nextCmd;
    } else if (!activeCmd) {
      break;
    }

    const cmd = activeCmd;
    const isRel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'Z') {
      cur = { ...start };
      flushSubpath(true);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      prevCmd = cmd;
      activeCmd = '';
      continue;
    }

    if (upper === 'M') {
      const x = scanner.readNumber();
      const y = scanner.readNumber();
      if (x === null || y === null) break;

      if (currentPts.length > 0) {
        flushSubpath(false);
      }

      const target: Point2D = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      cur = target;
      start = { ...target };
      currentPts = [toMm(cur)];
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      prevCmd = cmd;
      // Subsequent coordinate pairs after M/m are implicit L/l per SVG spec
      activeCmd = isRel ? 'l' : 'L';
      continue;
    }

    // Ensure subpath has a starting point if path starts without M
    if (currentPts.length === 0) {
      currentPts.push(toMm(cur));
      start = { ...cur };
    }

    switch (upper) {
      case 'L': {
        const x = scanner.readNumber();
        const y = scanner.readNumber();
        if (x === null || y === null) {
          activeCmd = '';
          break;
        }
        cur = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };
        currentPts.push(toMm(cur));
        lastCubicCtrl = null;
        lastQuadCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'H': {
        const x = scanner.readNumber();
        if (x === null) {
          activeCmd = '';
          break;
        }
        cur = { x: isRel ? cur.x + x : x, y: cur.y };
        currentPts.push(toMm(cur));
        lastCubicCtrl = null;
        lastQuadCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'V': {
        const y = scanner.readNumber();
        if (y === null) {
          activeCmd = '';
          break;
        }
        cur = { x: cur.x, y: isRel ? cur.y + y : y };
        currentPts.push(toMm(cur));
        lastCubicCtrl = null;
        lastQuadCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'C': {
        const x1 = scanner.readNumber();
        const y1 = scanner.readNumber();
        const x2 = scanner.readNumber();
        const y2 = scanner.readNumber();
        const x = scanner.readNumber();
        const y = scanner.readNumber();
        if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) {
          activeCmd = '';
          break;
        }
        const c1: Point2D = isRel ? { x: cur.x + x1, y: cur.y + y1 } : { x: x1, y: y1 };
        const c2: Point2D = isRel ? { x: cur.x + x2, y: cur.y + y2 } : { x: x2, y: y2 };
        const end: Point2D = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };

        flattenCubicBezier(toMm(cur), toMm(c1), toMm(c2), toMm(end), tol, currentPts);
        cur = end;
        lastCubicCtrl = c2;
        lastQuadCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'S': {
        const x2 = scanner.readNumber();
        const y2 = scanner.readNumber();
        const x = scanner.readNumber();
        const y = scanner.readNumber();
        if (x2 === null || y2 === null || x === null || y === null) {
          activeCmd = '';
          break;
        }
        const prevUpper = prevCmd.toUpperCase();
        const c1: Point2D =
          (prevUpper === 'C' || prevUpper === 'S') && lastCubicCtrl
            ? { x: 2 * cur.x - lastCubicCtrl.x, y: 2 * cur.y - lastCubicCtrl.y }
            : { ...cur };
        const c2: Point2D = isRel ? { x: cur.x + x2, y: cur.y + y2 } : { x: x2, y: y2 };
        const end: Point2D = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };

        flattenCubicBezier(toMm(cur), toMm(c1), toMm(c2), toMm(end), tol, currentPts);
        cur = end;
        lastCubicCtrl = c2;
        lastQuadCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'Q': {
        const x1 = scanner.readNumber();
        const y1 = scanner.readNumber();
        const x = scanner.readNumber();
        const y = scanner.readNumber();
        if (x1 === null || y1 === null || x === null || y === null) {
          activeCmd = '';
          break;
        }
        const c1: Point2D = isRel ? { x: cur.x + x1, y: cur.y + y1 } : { x: x1, y: y1 };
        const end: Point2D = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };

        flattenQuadraticBezier(toMm(cur), toMm(c1), toMm(end), tol, currentPts);
        cur = end;
        lastQuadCtrl = c1;
        lastCubicCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'T': {
        const x = scanner.readNumber();
        const y = scanner.readNumber();
        if (x === null || y === null) {
          activeCmd = '';
          break;
        }
        const prevUpper = prevCmd.toUpperCase();
        const c1: Point2D =
          (prevUpper === 'Q' || prevUpper === 'T') && lastQuadCtrl
            ? { x: 2 * cur.x - lastQuadCtrl.x, y: 2 * cur.y - lastQuadCtrl.y }
            : { ...cur };
        const end: Point2D = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };

        flattenQuadraticBezier(toMm(cur), toMm(c1), toMm(end), tol, currentPts);
        cur = end;
        lastQuadCtrl = c1;
        lastCubicCtrl = null;
        prevCmd = cmd;
        break;
      }

      case 'A': {
        const rx = scanner.readNumber();
        const ry = scanner.readNumber();
        const xAxisRotation = scanner.readNumber();
        const largeArc = scanner.readFlag();
        const sweep = scanner.readFlag();
        const x = scanner.readNumber();
        const y = scanner.readNumber();
        if (
          rx === null ||
          ry === null ||
          xAxisRotation === null ||
          largeArc === null ||
          sweep === null ||
          x === null ||
          y === null
        ) {
          activeCmd = '';
          break;
        }
        const end: Point2D = isRel ? { x: cur.x + x, y: cur.y + y } : { x, y };
        const centerArc = endpointToCenterArc(
          cur.x,
          cur.y,
          rx,
          ry,
          xAxisRotation,
          largeArc,
          sweep,
          end.x,
          end.y
        );
        if (centerArc) {
          flattenEllipticalArcMm(centerArc, toMm, tol, currentPts);
        } else {
          currentPts.push(toMm(end));
        }
        cur = end;
        lastCubicCtrl = null;
        lastQuadCtrl = null;
        prevCmd = cmd;
        break;
      }

      default:
        activeCmd = '';
        break;
    }
  }

  if (currentPts.length > 0) {
    flushSubpath(false);
  }

  return contours;
}

function parseRectElement(
  attrs: Record<string, string>,
  id: string,
  toMm: (p: Point2D) => Point2D,
  tol: number
): Contour2D | null {
  const x = parseUserCoord(attrs.x, 0);
  const y = parseUserCoord(attrs.y, 0);
  const w = parseUserCoord(attrs.width, 0);
  const h = parseUserCoord(attrs.height, 0);
  if (w <= 0 || h <= 0) return null;

  const hasRx = attrs.rx !== undefined;
  const hasRy = attrs.ry !== undefined;
  let rx = hasRx ? Math.max(0, parseUserCoord(attrs.rx, 0)) : 0;
  let ry = hasRy ? Math.max(0, parseUserCoord(attrs.ry, 0)) : 0;
  if (hasRx && !hasRy) ry = rx;
  if (!hasRx && hasRy) rx = ry;
  rx = Math.min(rx, w / 2);
  ry = Math.min(ry, h / 2);

  if (rx > EPSILON && ry > EPSILON) {
    const d = [
      `M ${x + rx} ${y}`,
      `H ${x + w - rx}`,
      `A ${rx} ${ry} 0 0 1 ${x + w} ${y + ry}`,
      `V ${y + h - ry}`,
      `A ${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}`,
      `H ${x + rx}`,
      `A ${rx} ${ry} 0 0 1 ${x} ${y + h - ry}`,
      `V ${y + ry}`,
      `A ${rx} ${ry} 0 0 1 ${x + rx} ${y}`,
      'Z',
    ].join(' ');
    const parsed = parsePathElement(d, id, toMm, tol);
    return parsed[0] ?? null;
  }

  const pts = [
    toMm({ x, y }),
    toMm({ x: x + w, y }),
    toMm({ x: x + w, y: y + h }),
    toMm({ x, y: y + h }),
  ];
  return { id, closed: true, points: pts };
}

function parseEllipseOrCircle(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  id: string,
  toMm: (p: Point2D) => Point2D,
  tol: number
): Contour2D | null {
  if (rx <= 0 || ry <= 0) return null;
  const arc: CenterArcParams = {
    cx,
    cy,
    rx,
    ry,
    phiRad: 0,
    theta1: 0,
    deltaTheta: 2 * Math.PI,
  };
  const startMm = toMm({ x: cx + rx, y: cy });
  const rawPts: Point2D[] = [startMm];
  flattenEllipticalArcMm(arc, toMm, tol, rawPts);
  const points = finalizeSubpathPoints(rawPts, true);
  if (points.length < 3) return null;
  return { id, closed: true, points };
}

function parsePolyElement(
  attrs: Record<string, string>,
  id: string,
  closed: boolean,
  toMm: (p: Point2D) => Point2D
): Contour2D | null {
  if (!attrs.points) return null;
  const nums = extractNumbers(attrs.points);
  const rawPts: Point2D[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    rawPts.push(toMm({ x: nums[i], y: nums[i + 1] }));
  }
  const points = finalizeSubpathPoints(rawPts, closed);
  if (points.length < (closed ? 3 : 2)) return null;
  return { id, closed, points };
}

interface SvgCoordinateSystem {
  minX: number;
  minY: number;
  vbHeight: number;
  scaleX: number;
  scaleY: number;
  hasExplicitHeight: boolean;
}

function resolveSvgCoordinateSystem(svgAttrs: Record<string, string>): SvgCoordinateSystem {
  const widthLen = parseLengthMm(svgAttrs.width);
  const heightLen = parseLengthMm(svgAttrs.height);

  let viewBox: [number, number, number, number] | null = null;
  if (svgAttrs.viewBox) {
    const vbNums = extractNumbers(svgAttrs.viewBox);
    if (vbNums.length >= 4 && vbNums[2] > 0 && vbNums[3] > 0) {
      viewBox = [vbNums[0], vbNums[1], vbNums[2], vbNums[3]];
    }
  }

  if (viewBox) {
    const [minX, minY, vbW, vbH] = viewBox;
    let scaleX: number;
    let scaleY: number;

    if (widthLen && heightLen && widthLen.mm > 0 && heightLen.mm > 0) {
      scaleX = widthLen.mm / vbW;
      scaleY = heightLen.mm / vbH;
    } else if (widthLen && widthLen.mm > 0) {
      scaleX = widthLen.mm / vbW;
      scaleY = scaleX;
    } else if (heightLen && heightLen.mm > 0) {
      scaleY = heightLen.mm / vbH;
      scaleX = scaleY;
    } else {
      // No physical width/height given: default SVG CSS px at 96 DPI
      scaleX = PX_TO_MM;
      scaleY = PX_TO_MM;
    }

    return {
      minX,
      minY,
      vbHeight: vbH,
      scaleX,
      scaleY,
      hasExplicitHeight: true,
    };
  }

  // No viewBox: SVG user units are CSS px (96 DPI -> 25.4 / 96 mm per unit)
  const scaleX = PX_TO_MM;
  const scaleY = PX_TO_MM;
  if (heightLen && heightLen.mm > 0) {
    return {
      minX: 0,
      minY: 0,
      vbHeight: heightLen.mm / PX_TO_MM,
      scaleX,
      scaleY,
      hasExplicitHeight: true,
    };
  }

  return {
    minX: 0,
    minY: 0,
    vbHeight: 0,
    scaleX,
    scaleY,
    hasExplicitHeight: false,
  };
}

const SKIP_CONTAINER_TAGS = new Set([
  'defs',
  'clippath',
  'mask',
  'symbol',
  'style',
  'title',
  'desc',
  'metadata',
  'pattern',
  'marker',
  'lineargradient',
  'radialgradient',
  'filter',
]);

/**
 * Headless pure-TypeScript SVG path & geometry contour importer.
 * Zero DOM dependencies (runs cleanly in Node/Vitest and Web Workers).
 *
 * - Parses `<svg>` viewBox/width/height (mm, cm, in, px, pt, pc at 96 DPI).
 * - Parses `<path>`, `<rect>`, `<circle>`, `<ellipse>`, `<polygon>`, `<polyline>`, `<line>`
 *   including nested `<g transform="...">` affine transforms.
 * - Flattens cubic/quadratic Beziers and elliptical arcs until chord error <= `curveToleranceMm`.
 * - Flips SVG's top-down Y axis to CNC Cartesian (+Y up, (0, 0) at bottom-left of viewBox)
 *   and normalizes all coordinates to millimeters.
 */
export function parseSvgToContours(svgText: string, curveToleranceMm = 0.05): Contour2D[] {
  const tol = Math.max(1e-4, curveToleranceMm);
  // Strip XML comments and processing instructions / DOCTYPE
  const cleaned = svgText
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '');

  const svgOpenMatch = cleaned.match(/<svg\b([^>]*)>/i);
  const svgAttrs = svgOpenMatch ? parseAttributes(svgOpenMatch[1]) : {};
  const coordSys = resolveSvgCoordinateSystem(svgAttrs);

  const contours: Contour2D[] = [];
  const transformStack: Matrix2D[] = [IDENTITY_MATRIX];
  const hiddenStack: boolean[] = [false];
  const layerStack: Array<string | undefined> = [undefined];
  const skipStack: string[] = [];
  let autoIdCounter = 0;
  let totalVertices = 0;

  const tagRegex = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(cleaned)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2].toLowerCase();
    const attrText = match[3] ?? '';
    const isSelfClosing = match[4] === '/';

    if (isClosing) {
      if (skipStack.length > 0 && skipStack[skipStack.length - 1] === tagName) {
        skipStack.pop();
        continue;
      }
      if (skipStack.length > 0) continue;

      if (tagName === 'g' || tagName === 'a' || tagName === 'svg') {
        if (transformStack.length > 1) transformStack.pop();
        if (hiddenStack.length > 1) hiddenStack.pop();
        if (layerStack.length > 1) layerStack.pop();
      }
      continue;
    }

    if (skipStack.length > 0) {
      if (!isSelfClosing && SKIP_CONTAINER_TAGS.has(tagName)) {
        if (skipStack.length >= MAX_SVG_NESTING_DEPTH) {
          throw new Error(
            `SVG container nesting depth exceeds maximum allowed limit (${MAX_SVG_NESTING_DEPTH}) at <${tagName}> — simplify or flatten deeply nested containers before importing.`
          );
        }
        skipStack.push(tagName);
      }
      continue;
    }

    if (SKIP_CONTAINER_TAGS.has(tagName)) {
      if (!isSelfClosing) {
        skipStack.push(tagName);
      }
      continue;
    }

    const attrs = parseAttributes(attrText);
    const parentTransform = transformStack[transformStack.length - 1];
    const parentHidden = hiddenStack[hiddenStack.length - 1];
    const isHidden =
      parentHidden ||
      attrs.display?.trim().toLowerCase() === 'none' ||
      attrs.visibility?.trim().toLowerCase() === 'hidden';
    const localTransform = parseTransform(attrs.transform);
    const combinedTransform = multiplyMatrix(parentTransform, localTransform);

    if (tagName === 'g' || tagName === 'a' || tagName === 'svg') {
      if (!isSelfClosing) {
        if (transformStack.length >= MAX_SVG_NESTING_DEPTH) {
          throw new Error(
            `SVG group nesting depth exceeds maximum allowed limit (${MAX_SVG_NESTING_DEPTH}) at <${tagName}> — flatten nested groups in your vector editor before importing.`
          );
        }
        transformStack.push(combinedTransform);
        hiddenStack.push(isHidden);
        const parentLayer = layerStack[layerStack.length - 1];
        const groupLabel =
          tagName === 'g'
            ? (attrs['inkscape:label']?.trim() || attrs.id?.trim() || parentLayer)
            : parentLayer;
        layerStack.push(groupLabel);
      }
      continue;
    }

    if (isHidden) continue;

    const activeLayerId = layerStack[layerStack.length - 1];
    const pushContour = (c: Contour2D) => {
      if (contours.length + 1 > MAX_SVG_CONTOURS) {
        throw new Error(
          `SVG contour count exceeds maximum allowed limit (${MAX_SVG_CONTOURS}) while parsing <${tagName}> — simplify or split the artwork into smaller files before importing.`
        );
      }
      totalVertices += c.points.length;
      if (totalVertices > MAX_SVG_TOTAL_VERTICES) {
        throw new Error(
          `SVG total vertex count (${totalVertices}) exceeds maximum allowed limit (${MAX_SVG_TOTAL_VERTICES}) while parsing <${tagName}> — simplify dense paths or raise curve tolerance before importing.`
        );
      }
      contours.push(activeLayerId ? { ...c, layerId: activeLayerId } : c);
    };

    const toMm = (rawPt: Point2D): Point2D => {
      const p = applyMatrix(combinedTransform, rawPt);
      const xMm = (p.x - coordSys.minX) * coordSys.scaleX;
      const yMm = coordSys.hasExplicitHeight
        ? (coordSys.vbHeight - (p.y - coordSys.minY)) * coordSys.scaleY
        : -p.y * coordSys.scaleY;
      return { x: xMm, y: yMm };
    };

    const nextId = () => {
      autoIdCounter += 1;
      return attrs.id?.trim() || `${tagName}-${autoIdCounter}`;
    };

    switch (tagName) {
      case 'path': {
        if (attrs.d) {
          const parsed = parsePathElement(attrs.d, nextId(), toMm, tol);
          for (const c of parsed) pushContour(c);
        }
        break;
      }
      case 'rect': {
        const contour = parseRectElement(attrs, nextId(), toMm, tol);
        if (contour) pushContour(contour);
        break;
      }
      case 'circle': {
        const cx = parseUserCoord(attrs.cx, 0);
        const cy = parseUserCoord(attrs.cy, 0);
        const r = parseUserCoord(attrs.r, 0);
        const contour = parseEllipseOrCircle(cx, cy, r, r, nextId(), toMm, tol);
        if (contour) pushContour(contour);
        break;
      }
      case 'ellipse': {
        const cx = parseUserCoord(attrs.cx, 0);
        const cy = parseUserCoord(attrs.cy, 0);
        const rx = parseUserCoord(attrs.rx, 0);
        const ry = parseUserCoord(attrs.ry, 0);
        const contour = parseEllipseOrCircle(cx, cy, rx, ry, nextId(), toMm, tol);
        if (contour) pushContour(contour);
        break;
      }
      case 'polygon': {
        const contour = parsePolyElement(attrs, nextId(), true, toMm);
        if (contour) pushContour(contour);
        break;
      }
      case 'polyline': {
        const contour = parsePolyElement(attrs, nextId(), false, toMm);
        if (contour) pushContour(contour);
        break;
      }
      case 'line': {
        const x1 = parseUserCoord(attrs.x1, 0);
        const y1 = parseUserCoord(attrs.y1, 0);
        const x2 = parseUserCoord(attrs.x2, 0);
        const y2 = parseUserCoord(attrs.y2, 0);
        const p1 = toMm({ x: x1, y: y1 });
        const p2 = toMm({ x: x2, y: y2 });
        if (!pointsClose(p1, p2)) {
          pushContour({ id: nextId(), closed: false, points: [p1, p2] });
        }
        break;
      }
      default:
        break;
    }
  }

  // If SVG had neither viewBox nor height, shift Y so bottom-left is at y = 0
  if (!coordSys.hasExplicitHeight && contours.length > 0) {
    let minY = Infinity;
    for (const c of contours) {
      for (const p of c.points) {
        if (p.y < minY) minY = p.y;
      }
    }
    if (Number.isFinite(minY)) {
      for (const c of contours) {
        for (const p of c.points) {
          p.y -= minY;
        }
      }
    }
  }

  return contours;
}

/**
 * Centers imported contours onto the stock and uniformly scales them down
 * if they exceed the available stock area (minus margin).
 */
export function fitContoursToStock(
  contours: Contour2D[],
  stockWidthMm: number,
  stockHeightMm: number,
  marginMm = 10
): Contour2D[] {
  if (contours.length === 0) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of contours) {
    for (const p of c.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return contours;

  const width = maxX - minX;
  const height = maxY - minY;
  const usableW = Math.max(1, stockWidthMm - 2 * marginMm);
  const usableH = Math.max(1, stockHeightMm - 2 * marginMm);

  let scale = 1;
  if (width > usableW || height > usableH) {
    scale = Math.min(
      width > 0 ? usableW / width : 1,
      height > 0 ? usableH / height : 1
    );
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const targetCx = stockWidthMm / 2;
  const targetCy = stockHeightMm / 2;

  return contours.map((c) => ({
    ...c,
    points: c.points.map((p) => ({
      x: (p.x - cx) * scale + targetCx,
      y: (p.y - cy) * scale + targetCy,
    })),
  }));
}
