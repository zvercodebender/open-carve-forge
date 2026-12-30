import { Contour2D, Point2D, TextBorderShape, TextEngravingParams } from '../types';

const CIRCLE_BORDER_SEGMENTS = 72;
const CHAIN_EPS = 1e-3;

/**
 * Single parsed glyph from a `.cxf` (QCAD / LibreCAD / F-Engrave) single-line stick font.
 * All coordinates are in native `.cxf` font units (`+Y` up, baseline at `Y = 0`).
 */
export interface CxfGlyph {
  /** Unicode character represented by this glyph. */
  char: string;
  /** Chained open single-line strokes in native font units. */
  strokes: Point2D[][];
  /** Minimum X coordinate across all strokes in native font units. */
  minX: number;
  /** Maximum X coordinate across all strokes in native font units. */
  maxX: number;
  /** Minimum Y coordinate across all strokes in native font units. */
  minY: number;
  /** Maximum Y coordinate across all strokes in native font units. */
  maxY: number;
  /** Horizontal glyph width (`maxX - minX`, or `0` for whitespace). */
  width: number;
}

/**
 * Parsed single-line `.cxf` engraving font (QCAD / LibreCAD / F-Engrave format).
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export interface CxfFont {
  /** Font display name from `# Name:` header (or fallback). */
  name: string;
  /** Inter-character spacing in native font units (`# LetterSpacing:`, default `3.0`). */
  letterSpacing: number;
  /** Space character advance width in native font units (`# WordSpacing:`, default `6.75`). */
  wordSpacing: number;
  /** Line spacing multiplier (`# LineSpacingFactor:`, default `1.0`). */
  lineSpacingFactor: number;
  /** Reference uppercase cap height in native font units (used to scale to `fontHeightMm`). */
  capHeight: number;
  /** Lookup map from Unicode character to parsed `CxfGlyph`. */
  glyphs: Map<string, CxfGlyph>;
}

function parseCxfGlyphKey(headerLine: string): string | null {
  // Format examples: "[A]", "[ ]", "[0041]", "[#0041]", "[0041] A", "[[]", "[]]"
  const closeIdx = headerLine.lastIndexOf(']');
  if (!headerLine.startsWith('[') || closeIdx <= 0) return null;
  let token = headerLine.slice(1, closeIdx);
  if (token.length === 1) return token;

  // Handle hex Unicode code points like "[0041]" or "[#0041]" or "[0041] A"
  const trimmed = token.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{4,6}$/.test(trimmed)) {
    const cp = parseInt(trimmed, 16);
    if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
      return String.fromCodePoint(cp);
    }
  }

  // Fallback: if bracket contained a single char after leading/trailing spaces
  if (trimmed.length === 1) return trimmed;
  return null;
}

function flattenCxfArc(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number,
  clockwise: boolean,
  tolUnits: number
): Point2D[] {
  if (!Number.isFinite(radius) || radius <= 1e-6) return [];
  const startRad = (startDeg * Math.PI) / 180;
  let endRad = (endDeg * Math.PI) / 180;

  let sweep: number;
  if (clockwise) {
    while (endRad >= startRad) endRad -= Math.PI * 2;
    sweep = endRad - startRad; // negative
  } else {
    while (endRad <= startRad) endRad += Math.PI * 2;
    sweep = endRad - startRad; // positive
  }

  const absSweep = Math.abs(sweep);
  const maxStepAngle =
    radius > tolUnits ? 2 * Math.acos(Math.max(-1, 1 - tolUnits / radius)) : Math.PI / 6;
  const steps = Math.max(
    4,
    Math.min(128, Math.ceil(absSweep / Math.max(0.05, maxStepAngle)))
  );

  const pts: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startRad + (sweep * i) / steps;
    pts.push({
      x: cx + Math.cos(a) * radius,
      y: cy + Math.sin(a) * radius,
    });
  }
  return pts;
}

/**
 * Chains consecutive `.cxf` stroke primitives whose endpoints coincide within `CHAIN_EPS`
 * into continuous polylines to eliminate unnecessary Z-retracts mid-letter.
 */
function chainStrokes(rawStrokes: Point2D[][]): Point2D[][] {
  const chained: Point2D[][] = [];

  for (const stroke of rawStrokes) {
    if (stroke.length < 2) continue;
    const prev = chained[chained.length - 1];
    if (prev && prev.length >= 2) {
      const prevEnd = prev[prev.length - 1];
      const nextStart = stroke[0];
      if (Math.hypot(prevEnd.x - nextStart.x, prevEnd.y - nextStart.y) <= CHAIN_EPS) {
        for (let i = 1; i < stroke.length; i++) {
          prev.push({ ...stroke[i] });
        }
        continue;
      }
    }
    chained.push(stroke.map((p) => ({ ...p })));
  }

  return chained;
}

/**
 * Parses a QCAD / LibreCAD / F-Engrave `.cxf` single-line stick font string into a `CxfFont`.
 * Supports `# Name`, `# LetterSpacing`, `# WordSpacing`, `# LineSpacingFactor`,
 * `[char]` / `[hex]` glyph headers, `L` lines, `A` CCW arcs, and `AR` CW arcs.
 * @param cxfText Raw UTF-8 `.cxf` font file contents.
 * @param fallbackName Optional font name if `# Name:` header is absent.
 * @returns Parsed `CxfFont` ready for `cxfFontToContours()`.
 */
export function parseCxfFont(cxfText: string, fallbackName = 'Custom CXF Stick'): CxfFont {
  let name = fallbackName;
  let letterSpacing = 3.0;
  let wordSpacing = 6.75;
  let lineSpacingFactor = 1.0;

  const glyphs = new Map<string, CxfGlyph>();
  let currentChar: string | null = null;
  let currentStrokes: Point2D[][] = [];

  const flushGlyph = () => {
    if (currentChar === null) return;
    const chained = chainStrokes(currentStrokes);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const stroke of chained) {
      for (const p of stroke) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    const hasPts = Number.isFinite(minX);
    glyphs.set(currentChar, {
      char: currentChar,
      strokes: chained,
      minX: hasPts ? minX : 0,
      maxX: hasPts ? maxX : 0,
      minY: hasPts ? minY : 0,
      maxY: hasPts ? maxY : 0,
      width: hasPts ? Math.max(0, maxX - minX) : 0,
    });
    currentChar = null;
    currentStrokes = [];
  };

  const lines = cxfText.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#')) {
      const m = /^#\s*([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(trimmed);
      if (m) {
        const key = m[1].toLowerCase();
        const val = m[2].trim();
        if (key === 'name' && val) name = val;
        else if (key === 'letterspacing') {
          const num = parseFloat(val);
          if (Number.isFinite(num) && num >= 0) letterSpacing = num;
        } else if (key === 'wordspacing') {
          const num = parseFloat(val);
          if (Number.isFinite(num) && num > 0) wordSpacing = num;
        } else if (key === 'linespacingfactor') {
          const num = parseFloat(val);
          if (Number.isFinite(num) && num > 0) lineSpacingFactor = num;
        }
      }
      continue;
    }

    if (trimmed.startsWith('[')) {
      flushGlyph();
      currentChar = parseCxfGlyphKey(trimmed);
      continue;
    }

    if (currentChar === null) continue;

    // Parse stroke primitive: L x1,y1,x2,y2 | A cx,cy,r,a1,a2 | AR cx,cy,r,a1,a2
    const spaceIdx = trimmed.search(/\s/);
    if (spaceIdx <= 0) continue;
    const cmd = trimmed.slice(0, spaceIdx).toUpperCase();
    const nums = trimmed
      .slice(spaceIdx + 1)
      .split(',')
      .map((s) => parseFloat(s.trim()));

    if (cmd === 'L' && nums.length >= 4 && nums.slice(0, 4).every(Number.isFinite)) {
      currentStrokes.push([
        { x: nums[0], y: nums[1] },
        { x: nums[2], y: nums[3] },
      ]);
    } else if (
      (cmd === 'A' || cmd === 'AR') &&
      nums.length >= 5 &&
      nums.slice(0, 5).every(Number.isFinite)
    ) {
      const pts = flattenCxfArc(
        nums[0],
        nums[1],
        Math.abs(nums[2]),
        nums[3],
        nums[4],
        cmd === 'AR',
        0.05
      );
      if (pts.length >= 2) {
        currentStrokes.push(pts);
      }
    }
  }

  flushGlyph();

  // Estimate canonical cap height from reference uppercase letters
  let capHeight = 0;
  for (const refChar of ['H', 'E', 'A', 'M', 'I']) {
    const g = glyphs.get(refChar);
    if (g && g.maxY > 0.5) {
      capHeight = g.maxY;
      break;
    }
  }
  if (capHeight <= 0.5) {
    let maxY = 0;
    for (const g of glyphs.values()) {
      if (g.maxY > maxY) maxY = g.maxY;
    }
    capHeight = maxY > 0.5 ? maxY : 9.0;
  }

  return {
    name,
    letterSpacing,
    wordSpacing,
    lineSpacingFactor,
    capHeight,
    glyphs,
  };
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
 * Converts multi-line text using a parsed single-line `.cxf` / Hershey stick font into
 * CNC Cartesian (`+Y` up, `mm`) open centerline `Contour2D[]` strokes (`closed: false`),
 * supporting alignment, line/char spacing, circular arc layout, rotation, stock centering,
 * and optional engraved centerline box/circle border (`closed: false` closed-loop polyline).
 * @param font Parsed `CxfFont`.
 * @param params Text layout parameters (`fontHeightMm`, `align`, `arcRadiusMm`, `borderShape`, etc. in `mm`).
 * @param stockWidthMm Stock width in millimeters (`mm`).
 * @param stockHeightMm Stock height in millimeters (`mm`).
 * @returns Open centerline contours (`closed: false`) plus optional open centerline-scored border contour (`closed: false`) on `layer-border`.
 */
export function cxfFontToContours(
  font: CxfFont,
  params: TextEngravingParams,
  stockWidthMm: number,
  stockHeightMm: number
): Contour2D[] {
  const rawText = params.text ?? '';
  if (!rawText.trim()) return [];

  const targetCapHeightMm = Math.max(1.0, params.fontHeightMm);
  const scale = targetCapHeightMm / Math.max(0.5, font.capHeight);
  const letterGapMm = font.letterSpacing * scale + (params.charSpacingMm || 0);
  const wordAdvMm = font.wordSpacing * scale;
  const lineStepMm =
    targetCapHeightMm *
    Math.max(0.8, (params.lineSpacingRatio || 1.35) * font.lineSpacingFactor);
  const arcRadius = params.arcRadiusMm && params.arcRadiusMm > 0 ? params.arcRadiusMm : 0;
  const arcPlacement = params.arcPlacement ?? 'top';

  const lookupGlyph = (ch: string): CxfGlyph | undefined =>
    font.glyphs.get(ch) ?? font.glyphs.get(ch.toUpperCase()) ?? font.glyphs.get(ch.toLowerCase());

  const lines = rawText.split(/\r?\n/);
  const contours: Contour2D[] = [];
  let contourCounter = 0;

  lines.forEach((line, lineIdx) => {
    if (!line) return;
    const chars = Array.from(line);
    const placements: Array<{
      glyph?: CxfGlyph;
      xMm: number;
      advMm: number;
    }> = [];

    let cursorX = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === ' ') {
        placements.push({ xMm: cursorX, advMm: wordAdvMm });
        cursorX += wordAdvMm;
        continue;
      }
      const g = lookupGlyph(ch);
      if (!g) {
        cursorX += wordAdvMm * 0.6;
        continue;
      }
      const gWidthMm = Math.max(0.2 * targetCapHeightMm, g.width * scale);
      if (placements.length > 0 && chars[i - 1] !== ' ') {
        cursorX += letterGapMm;
      }
      placements.push({ glyph: g, xMm: cursorX, advMm: gWidthMm });
      cursorX += gWidthMm;
    }

    const lineWidth = cursorX;
    let alignOffsetX = 0;
    if (params.align === 'center') alignOffsetX = -lineWidth / 2;
    else if (params.align === 'right') alignOffsetX = -lineWidth;
    const baselineY = -lineIdx * lineStepMm;

    placements.forEach((item, charIdx) => {
      if (!item.glyph || item.glyph.strokes.length === 0) return;
      const g = item.glyph;

      for (const stroke of g.strokes) {
        const localMm: Point2D[] = stroke.map((p) => ({
          x: (p.x - g.minX) * scale,
          y: p.y * scale,
        }));

        let transformed: Point2D[];
        if (arcRadius > 0) {
          const lineRadius = Math.max(2.0, arcRadius - lineIdx * lineStepMm);
          const gxCenterFromLineMid = item.xMm + item.advMm / 2 - lineWidth / 2;

          if (arcPlacement === 'top') {
            const phi = Math.PI / 2 - gxCenterFromLineMid / lineRadius;
            const cosP = Math.cos(phi);
            const sinP = Math.sin(phi);
            transformed = localMm.map((p) => {
              const lx = p.x - item.advMm / 2;
              const r = lineRadius + p.y;
              return {
                x: r * cosP + lx * sinP,
                y: r * sinP - lx * cosP,
              };
            });
          } else {
            const phi = -Math.PI / 2 + gxCenterFromLineMid / lineRadius;
            const cosP = Math.cos(phi);
            const sinP = Math.sin(phi);
            transformed = localMm.map((p) => {
              const lx = p.x - item.advMm / 2;
              const r = Math.max(1.0, lineRadius - p.y);
              return {
                x: r * cosP - lx * sinP,
                y: r * sinP + lx * cosP,
              };
            });
          }
        } else {
          transformed = localMm.map((p) => ({
            x: p.x + item.xMm + alignOffsetX,
            y: p.y + baselineY,
          }));
        }

        if (transformed.length >= 2) {
          contourCounter += 1;
          contours.push({
            id: `stick-L${lineIdx}-C${charIdx}-${contourCounter}`,
            closed: false,
            layerId: 'layer-text',
            name: `Stroke ${g.char}`,
            points: transformed,
          });
        }
      }
    });
  });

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

  const shiftX = stockWidthMm / 2 - (minX + maxX) / 2;
  const shiftY = stockHeightMm / 2 - (minY + maxY) / 2;
  for (const c of contours) {
    for (const p of c.points) {
      p.x += shiftX;
      p.y += shiftY;
    }
  }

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
 * Built-in Hershey Simplex single-line `.cxf` engraving font (full printable ASCII).
 * Stored in authentic `.cxf` format (cap height = `9.0` units, baseline = `0.0`) so it
 * exercises the exact same parser as user-uploaded QCAD / LibreCAD / F-Engrave `.cxf` files.
 */
export const BUILTIN_HERSHEY_SIMPLEX_CXF = `# Format: CXF
# Name: Hershey Simplex (Single-Line)
# LetterSpacing: 2.2
# WordSpacing: 6.0
# LineSpacingFactor: 1.0

[A]
L 0,0,3,9
L 3,9,6,0
L 1.1,3,4.9,3

[B]
L 0,0,0,9
L 0,9,3.8,9
A 3.8,6.75,2.25,-90,90
L 3.8,4.5,0,4.5
L 3.8,4.5,4.2,4.5
A 4.2,2.25,2.25,-90,90
L 4.2,0,0,0

[C]
A 4,4.5,4.5,35,325

[D]
L 0,0,0,9
L 0,9,2.5,9
A 2.5,4.5,4.5,-90,90
L 2.5,0,0,0

[E]
L 5.5,9,0,9
L 0,9,0,0
L 0,0,5.5,0
L 0,4.5,4.2,4.5

[F]
L 5.5,9,0,9
L 0,9,0,0
L 0,4.5,4.2,4.5

[G]
A 4.2,4.5,4.5,35,345
L 8.55,3.3,4.5,3.3

[H]
L 0,0,0,9
L 6,0,6,9
L 0,4.5,6,4.5

[I]
L 0,9,3,9
L 1.5,9,1.5,0
L 0,0,3,0

[J]
L 5,9,5,2.5
A 2.5,2.5,2.5,180,360

[K]
L 0,0,0,9
L 6,9,0,3.5
L 2,5.3,6,0

[L]
L 0,9,0,0
L 0,0,5.5,0

[M]
L 0,0,0,9
L 0,9,3.5,2.5
L 3.5,2.5,7,9
L 7,9,7,0

[N]
L 0,0,0,9
L 0,9,6,0
L 6,0,6,9

[O]
A 3.5,4.5,3.5,0,360

[P]
L 0,0,0,9
L 0,9,3.5,9
A 3.5,6.75,2.25,-90,90
L 3.5,4.5,0,4.5

[Q]
A 3.5,4.5,3.5,0,360
L 4.5,2.5,7.2,-0.5

[R]
L 0,0,0,9
L 0,9,3.5,9
A 3.5,6.75,2.25,-90,90
L 3.5,4.5,0,4.5
L 3.2,4.5,5.8,0

[S]
A 2.8,6.75,2.25,20,270
AR 2.8,2.25,2.25,90,-160

[T]
L 0,9,6,9
L 3,9,3,0

[U]
L 0,9,0,3
A 3,3,3,180,360
L 6,3,6,9

[V]
L 0,9,3,0
L 3,0,6,9

[W]
L 0,9,1.8,0
L 1.8,0,3.8,6
L 3.8,6,5.8,0
L 5.8,0,7.6,9

[X]
L 0,9,6,0
L 0,0,6,9

[Y]
L 0,9,3,4.5
L 6,9,3,4.5
L 3,4.5,3,0

[Z]
L 0,9,6,9
L 6,9,0,0
L 0,0,6,0

[a]
A 2.5,3,2.5,0,360
L 5,5.5,5,0

[b]
L 0,9,0,0
A 2.5,3,2.5,0,360

[c]
A 2.7,3,2.7,45,315

[d]
L 5,9,5,0
A 2.5,3,2.5,0,360

[e]
L 0,3,5.2,3
A 2.6,3,2.6,0,320

[f]
L 1.5,0,1.5,7.2
A 3,7.2,1.5,30,180
L 0,5.5,3.5,5.5

[g]
A 2.5,3,2.5,0,360
L 5,5.5,5,-1
A 2.5,-1,2.5,190,360

[h]
L 0,9,0,0
L 0,3.5,0,3.5
A 2.4,3.5,2.4,0,180
L 4.8,3.5,4.8,0

[i]
L 0.8,5.5,0.8,0
L 0.8,7.6,0.8,8.2

[j]
L 2.5,5.5,2.5,-1
A 1,-1,1.5,180,360
L 2.5,7.6,2.5,8.2

[k]
L 0,9,0,0
L 4.5,5.5,0,2
L 1.8,3.4,4.8,0

[l]
L 0.8,9,0.8,0

[m]
L 0,5.5,0,0
A 1.6,4,1.6,0,180
L 3.2,4,3.2,0
A 4.8,4,1.6,0,180
L 6.4,4,6.4,0

[n]
L 0,5.5,0,0
A 2.4,3.5,2.4,0,180
L 4.8,3.5,4.8,0

[o]
A 2.6,3,2.6,0,360

[p]
L 0,5.5,0,-3
A 2.5,3,2.5,0,360

[q]
L 5,5.5,5,-3
A 2.5,3,2.5,0,360

[r]
L 0,5.5,0,0
A 2.2,3.5,2.2,60,180

[s]
A 2,4.2,1.5,20,270
AR 2,1.4,1.5,90,-160

[t]
L 1.8,8.2,1.8,1.2
A 3,1.2,1.2,180,300
L 0,5.5,3.8,5.5

[u]
L 0,5.5,0,2.2
A 2.3,2.2,2.3,180,360
L 4.6,5.5,4.6,0

[v]
L 0,5.5,2.5,0
L 2.5,0,5,5.5

[w]
L 0,5.5,1.4,0
L 1.4,0,3,3.8
L 3,3.8,4.6,0
L 4.6,0,6,5.5

[x]
L 0,5.5,4.8,0
L 0,0,4.8,5.5

[y]
L 0,5.5,2.4,0
L 4.8,5.5,1.2,-3

[z]
L 0,5.5,4.8,5.5
L 4.8,5.5,0,0
L 0,0,4.8,0

[0]
A 2.8,4.5,2.8,0,360
L 0.8,2,4.8,7

[1]
L 0.5,7.2,2.2,9
L 2.2,9,2.2,0
L 0.5,0,3.9,0

[2]
A 2.8,6.5,2.5,0,175
L 5.3,6.5,0,0
L 0,0,5.6,0

[3]
A 2.8,6.75,2.25,-90,150
AR 2.8,2.25,2.25,90,-150

[4]
L 4.4,0,4.4,9
L 4.4,9,0,3
L 0,3,5.8,3

[5]
L 5.2,9,0.6,9
L 0.6,9,0.2,5.2
AR 2.6,2.8,2.8,125,-150

[6]
A 3,5.5,3,45,180
L 0,5.5,0,2.7
A 2.7,2.7,2.7,0,360

[7]
L 0,9,5.6,9
L 5.6,9,1.8,0

[8]
A 2.7,6.75,2.25,0,360
A 2.7,2.25,2.25,0,360

[9]
A 2.8,6.3,2.7,0,360
L 5.5,6.3,5.5,3
A 2.8,3,2.7,215,360

[-]
L 0,4.5,4.2,4.5

[_]
L 0,0,5.5,0

[.]
L 0.5,0,0.5,0.8

[,]
L 0.8,0.8,0.2,-1.2

[:]
L 0.6,5.4,0.6,6.2
L 0.6,0.4,0.6,1.2

[;]
L 0.8,5.4,0.8,6.2
L 0.8,0.8,0.2,-1.2

[!]
L 0.8,9,0.8,2.4
L 0.8,0.4,0.8,1.1

[?]
A 2.5,6.8,2.2,-90,170
L 2.5,4.6,2.5,2.6
L 2.5,0.4,2.5,1.1

[/]
L 0,0,4.5,9

[\\]
L 0,9,4.5,0

[+]
L 0,4.5,5,4.5
L 2.5,2,2.5,7

[=]
L 0,5.8,5,5.8
L 0,3.2,5,3.2

[(]
A 4,4.5,5.5,130,230

[)]
A -1,4.5,5.5,-50,50

[']
L 0.5,9,0.5,6.8

["]
L 0.5,9,0.5,6.8
L 2.2,9,2.2,6.8

[#]
L 1.2,0,2.2,9
L 3.8,0,4.8,9
L 0,6,5.8,6
L 0,3,5.8,3

[&]
L 5.6,0,0.8,6.4
A 2.2,7.2,1.5,0,235
L 1.2,5.8,0.2,3
A 2.5,2.2,2.2,180,350
L 4.7,2.2,5.6,4.2

[@]
A 4,4.5,2,0,360
L 6,6.5,6,2.8
A 4,4.5,4,35,335
`;

let cachedBuiltinStickFont: CxfFont | null = null;

/**
 * Returns the cached built-in Hershey Simplex single-line `.cxf` engraving font.
 */
export function getBuiltinStickFont(): CxfFont {
  if (!cachedBuiltinStickFont) {
    cachedBuiltinStickFont = parseCxfFont(
      BUILTIN_HERSHEY_SIMPLEX_CXF,
      'Hershey Simplex (Single-Line)'
    );
  }
  return cachedBuiltinStickFont;
}
