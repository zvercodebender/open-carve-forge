import { Font, parse, PathCommand } from 'opentype.js';
import { Contour2D, Point2D, TextBorderShape, TextEngravingParams } from '../types';
import { getBuiltinCncFont } from './builtinFont';

const MAX_SUBDIV_DEPTH = 14;
const EPSILON = 1e-6;
const CIRCLE_BORDER_SEGMENTS = 72;

function pointsClose(a: Point2D, b: Point2D, eps = EPSILON): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

function pointLineDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dx * (a.y - p.y) - (a.x - p.x) * dy) / Math.sqrt(lenSq);
}

function flattenQuadratic(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  tol: number,
  out: Point2D[],
  depth = 0
): void {
  const err = 0.25 * Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
  if (err <= tol || depth >= MAX_SUBDIV_DEPTH) {
    out.push(p2);
    return;
  }
  const q0: Point2D = { x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) };
  const q1: Point2D = { x: 0.5 * (p1.x + p2.x), y: 0.5 * (p1.y + p2.y) };
  const mid: Point2D = { x: 0.5 * (q0.x + q1.x), y: 0.5 * (q0.y + q1.y) };
  flattenQuadratic(p0, q0, mid, tol, out, depth + 1);
  flattenQuadratic(mid, q1, p2, tol, out, depth + 1);
}

function flattenCubic(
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
  if (0.75 * Math.max(d1, d2) <= tol || depth >= MAX_SUBDIV_DEPTH) {
    out.push(p3);
    return;
  }
  const p01: Point2D = { x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) };
  const p12: Point2D = { x: 0.5 * (p1.x + p2.x), y: 0.5 * (p1.y + p2.y) };
  const p23: Point2D = { x: 0.5 * (p2.x + p3.x), y: 0.5 * (p2.y + p3.y) };
  const p012: Point2D = { x: 0.5 * (p01.x + p12.x), y: 0.5 * (p01.y + p12.y) };
  const p123: Point2D = { x: 0.5 * (p12.x + p23.x), y: 0.5 * (p12.y + p23.y) };
  const mid: Point2D = { x: 0.5 * (p012.x + p123.x), y: 0.5 * (p012.y + p123.y) };
  flattenCubic(p0, p01, p012, mid, tol, out, depth + 1);
  flattenCubic(mid, p123, p23, p3, tol, out, depth + 1);
}

function finalizePolygonPoints(raw: Point2D[]): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const pt of raw) {
    if (cleaned.length === 0 || !pointsClose(cleaned[cleaned.length - 1], pt)) {
      cleaned.push(pt);
    }
  }
  if (cleaned.length > 2 && pointsClose(cleaned[0], cleaned[cleaned.length - 1])) {
    cleaned.pop();
  }
  return cleaned;
}

/**
 * Flattens an `opentype.js` glyph Path (Y-down screen coords) into CNC Cartesian (+Y up) polygons.
 */
function flattenOpentypeCommands(commands: PathCommand[], tol: number): Point2D[][] {
  const loops: Point2D[][] = [];
  let curPts: Point2D[] = [];
  let cur: Point2D = { x: 0, y: 0 };

  const flush = () => {
    const cleaned = finalizePolygonPoints(curPts);
    if (cleaned.length >= 3) {
      loops.push(cleaned);
    }
    curPts = [];
  };

  for (const cmd of commands) {
    switch (cmd.type) {
      case 'M': {
        if (curPts.length > 0) flush();
        cur = { x: cmd.x, y: -cmd.y };
        curPts = [cur];
        break;
      }
      case 'L': {
        const next: Point2D = { x: cmd.x, y: -cmd.y };
        curPts.push(next);
        cur = next;
        break;
      }
      case 'Q': {
        const ctrl: Point2D = { x: cmd.x1, y: -cmd.y1 };
        const end: Point2D = { x: cmd.x, y: -cmd.y };
        flattenQuadratic(cur, ctrl, end, tol, curPts);
        cur = end;
        break;
      }
      case 'C': {
        const c1: Point2D = { x: cmd.x1, y: -cmd.y1 };
        const c2: Point2D = { x: cmd.x2, y: -cmd.y2 };
        const end: Point2D = { x: cmd.x, y: -cmd.y };
        flattenCubic(cur, c1, c2, end, tol, curPts);
        cur = end;
        break;
      }
      case 'Z': {
        flush();
        break;
      }
    }
  }

  if (curPts.length > 0) flush();
  return loops;
}

function buildTextBorderContour(
  contours: Contour2D[],
  borderShape: TextBorderShape,
  marginMm: number
): Contour2D | null {
  if (borderShape === 'none' || contours.length === 0) return null;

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
  if (!Number.isFinite(minX)) return null;

  const pad = Math.max(0.5, marginMm);

  if (borderShape === 'box') {
    const bl: Point2D = { x: minX - pad, y: minY - pad };
    const br: Point2D = { x: maxX + pad, y: minY - pad };
    const tr: Point2D = { x: maxX + pad, y: maxY + pad };
    const tl: Point2D = { x: minX - pad, y: maxY + pad };
    return {
      id: 'text-border-box',
      closed: false,
      layerId: 'layer-border',
      name: 'Text Border Box',
      points: [bl, br, tr, tl, { ...bl }],
    };
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  let maxDist = 0;
  for (const c of contours) {
    for (const p of c.points) {
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d > maxDist) maxDist = d;
    }
  }
  const radius = maxDist + pad;
  const pts: Point2D[] = [];
  for (let i = 0; i <= CIRCLE_BORDER_SEGMENTS; i++) {
    const a = (2 * Math.PI * (i % CIRCLE_BORDER_SEGMENTS)) / CIRCLE_BORDER_SEGMENTS;
    pts.push({
      x: cx + Math.cos(a) * radius,
      y: cy + Math.sin(a) * radius,
    });
  }
  return {
    id: 'text-border-circle',
    closed: false,
    layerId: 'layer-border',
    name: 'Text Border Circle',
    points: pts,
  };
}

/**
 * Converts multi-line text using any `opentype.Font` into CNC Cartesian (`+Y` up, `mm`)
 * `Contour2D[]` polygons with kerning, alignment, optional circular arc wrapping,
 * rotation, stock centering, and optional engraved centerline box/circle border
 * (`closed: false` closed-loop polyline on `layer-border`).
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 * @param font Parsed `opentype.Font`.
 * @param params Text layout parameters (`fontHeightMm`, `align`, `arcRadiusMm`, `borderShape`, etc. in `mm`).
 * @param stockWidthMm Stock width in millimeters (`mm`).
 * @param stockHeightMm Stock height in millimeters (`mm`).
 * @returns Closed letter outline polygons (`closed: true`) plus optional open centerline-scored border contour (`closed: false`).
 */
export function fontToContours(
  font: Font,
  params: TextEngravingParams,
  stockWidthMm: number,
  stockHeightMm: number
): Contour2D[] {
  const rawText = params.text ?? '';
  if (!rawText.trim()) return [];

  const tol = Math.max(0.005, params.curveToleranceMm ?? 0.05);
  const targetCapHeightMm = Math.max(1.0, params.fontHeightMm);
  const ascenderUnits = Math.max(100, font.ascender || font.unitsPerEm * 0.8);
  const scale = targetCapHeightMm / ascenderUnits;
  const fontSize = scale * font.unitsPerEm;
  const lineStepMm = targetCapHeightMm * Math.max(0.8, params.lineSpacingRatio || 1.35);
  const charSpacing = params.charSpacingMm || 0;
  const arcRadius = params.arcRadiusMm && params.arcRadiusMm > 0 ? params.arcRadiusMm : 0;
  const arcPlacement = params.arcPlacement ?? 'top';

  const lines = rawText.split(/\r?\n/);
  const contours: Contour2D[] = [];
  let contourCounter = 0;

  lines.forEach((line, lineIdx) => {
    if (!line) return;
    const glyphs = font.stringToGlyphs(line);
    if (glyphs.length === 0) return;

    // Precompute glyph X origins & total line width with kerning
    const glyphXs: number[] = [];
    const glyphWidths: number[] = [];
    let cursorX = 0;

    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      if (i > 0) {
        let kern = 0;
        try {
          kern = font.getKerningValue(glyphs[i - 1], g) || 0;
        } catch {
          kern = 0;
        }
        cursorX += kern * scale + charSpacing;
      }
      glyphXs.push(cursorX);
      const advMm = (g.advanceWidth || font.unitsPerEm * 0.5) * scale;
      glyphWidths.push(advMm);
      cursorX += advMm;
    }

    const lineWidth = cursorX;
    let alignOffsetX = 0;
    if (params.align === 'center') alignOffsetX = -lineWidth / 2;
    else if (params.align === 'right') alignOffsetX = -lineWidth;

    const baselineY = -lineIdx * lineStepMm;

    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      const otPath = g.getPath(0, 0, fontSize);
      const localLoops = flattenOpentypeCommands(otPath.commands, tol);
      if (localLoops.length === 0) continue;

      const gxStart = glyphXs[i];
      const gAdv = glyphWidths[i];

      for (const loop of localLoops) {
        let transformed: Point2D[];

        if (arcRadius > 0) {
          // Wrap each glyph tangent to the circular arc
          const lineRadius = Math.max(2.0, arcRadius - lineIdx * lineStepMm);
          const gxCenterFromLineMid = gxStart + gAdv / 2 - lineWidth / 2;

          if (arcPlacement === 'top') {
            const phi = Math.PI / 2 - gxCenterFromLineMid / lineRadius;
            const cosP = Math.cos(phi);
            const sinP = Math.sin(phi);
            transformed = loop.map((p) => {
              const lx = p.x - gAdv / 2;
              const ly = p.y;
              const r = lineRadius + ly;
              return {
                x: r * cosP + lx * sinP,
                y: r * sinP - lx * cosP,
              };
            });
          } else {
            const phi = -Math.PI / 2 + gxCenterFromLineMid / lineRadius;
            const cosP = Math.cos(phi);
            const sinP = Math.sin(phi);
            transformed = loop.map((p) => {
              const lx = p.x - gAdv / 2;
              const ly = p.y;
              const r = Math.max(1.0, lineRadius - ly);
              return {
                x: r * cosP - lx * sinP,
                y: r * sinP + lx * cosP,
              };
            });
          }
        } else {
          transformed = loop.map((p) => ({
            x: p.x + gxStart + alignOffsetX,
            y: p.y + baselineY,
          }));
        }

        contourCounter += 1;
        contours.push({
          id: `glyph-L${lineIdx}-G${i}-${contourCounter}`,
          closed: true,
          layerId: 'layer-text',
          points: transformed,
        });
      }
    }
  });

  if (contours.length === 0) return [];

  // Apply optional counter-clockwise rotation around bounding-box center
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

  const rotDeg = params.rotationDeg ?? 0;
  if (Math.abs(rotDeg) > 1e-4) {
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rad = (rotDeg * Math.PI) / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);

    minX = Infinity;
    minY = Infinity;
    maxX = -Infinity;
    maxY = -Infinity;

    for (const c of contours) {
      for (const p of c.points) {
        const dx = p.x - cx;
        const dy = p.y - cy;
        p.x = cx + dx * cosR - dy * sinR;
        p.y = cy + dx * sinR + dy * cosR;
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }

  // Center text onto the stock
  const shiftX = stockWidthMm / 2 - (minX + maxX) / 2;
  const shiftY = stockHeightMm / 2 - (minY + maxY) / 2;
  for (const c of contours) {
    for (const p of c.points) {
      p.x += shiftX;
      p.y += shiftY;
    }
  }

  // Add optional bounding border (box or circle)
  const borderShape = params.borderShape ?? 'none';
  if (borderShape !== 'none') {
    const border = buildTextBorderContour(contours, borderShape, params.borderMarginMm ?? 5.0);
    if (border) {
      contours.push(border);
    }
  }

  return contours;
}

/**
 * Parses a binary `.ttf` / `.otf` / `.woff` `ArrayBuffer` (or falls back to the
 * built-in geometric CNC font when `fontBuffer` is null) and returns flattened
 * CNC contours + resolved font family name.
 */
export function textToContours(
  params: TextEngravingParams,
  stockWidthMm: number,
  stockHeightMm: number,
  fontBuffer?: ArrayBuffer | null
): { contours: Contour2D[]; fontFamily: string } {
  const font = fontBuffer ? parse(fontBuffer) : getBuiltinCncFont();
  const fontFamily =
    font.names?.fontFamily?.en ??
    Object.values(font.names?.fontFamily ?? {})[0] ??
    'Custom Font';

  const contours = fontToContours(font, params, stockWidthMm, stockHeightMm);
  return { contours, fontFamily };
}
