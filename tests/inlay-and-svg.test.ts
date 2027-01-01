import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import {
  fitContoursToStock,
  MAX_SVG_CONTOURS,
  MAX_SVG_NESTING_DEPTH,
  parseSvgToContours,
} from '../src/cam/importers/svg';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { computeInlayMetrics, solvePrismaticInlay } from '../src/cam/solvers/inlay';
import { Contour2D, JobConfig, MOVE_ARC, MOVE_FEED, MOVE_RAPID, ToolpathSegment } from '../src/cam/types';

function assertGrblSafety(gcode: string, job: JobConfig): void {
  const lines = gcode.trim().split('\n');
  expect(lines).toContain('G21 ; Millimeters');
  expect(lines).toContain('G90 ; Absolute positioning');
  expect(lines).toContain('G17 ; XY plane');
  expect(lines.some((l) => l.startsWith(`M3 S${Math.round(job.tool.spindleRpm)}`))).toBe(true);
  expect(lines).toContain('M5 ; Spindle stop');
  expect(lines[lines.length - 1]).toBe('M2 ; Program end');
  expect(gcode).not.toMatch(/\bG64\b/);

  // Track modal machine state to verify zero unsafe rapids or over-depth plunges
  let curX = 0;
  let curY = 0;
  let curZ = job.safeZMm;
  let minZ = Infinity;

  for (const rawLine of lines) {
    const line = rawLine.split(';')[0].trim();
    if (!line) continue;

    const isG0 = /^G0\b/.test(line);
    const isG1 = /^G1\b/.test(line);
    if (!isG0 && !isG1) continue;

    const xMatch = line.match(/X(-?\d+(?:\.\d+)?)/);
    const yMatch = line.match(/Y(-?\d+(?:\.\d+)?)/);
    const zMatch = line.match(/Z(-?\d+(?:\.\d+)?)/);

    const nextX = xMatch ? Number.parseFloat(xMatch[1]) : curX;
    const nextY = yMatch ? Number.parseFloat(yMatch[1]) : curY;
    const nextZ = zMatch ? Number.parseFloat(zMatch[1]) : curZ;

    if (isG0) {
      const lateralMove = Math.hypot(nextX - curX, nextY - curY) > 1e-4;
      if (lateralMove) {
        expect(curZ).toBeGreaterThanOrEqual(job.safeZMm - 1e-3);
      }
    }

    if (nextZ < minZ) minZ = nextZ;
    expect(nextZ).toBeGreaterThanOrEqual(-Math.abs(job.maxCutDepthMm) - 0.001);

    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }

  // Final Z must be at safeZ before M5 / M2
  expect(curZ).toBeGreaterThanOrEqual(job.safeZMm - 1e-3);
}

function getSegmentsBounds(segments: ToolpathSegment[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const s of segments) {
    minX = Math.min(minX, s.x1, s.x2);
    maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2);
    maxY = Math.max(maxY, s.y1, s.y2);
    minZ = Math.min(minZ, s.z1, s.z2);
    maxZ = Math.max(maxZ, s.z1, s.z2);
  }

  return { minX, maxX, minY, maxY, minZ, maxZ };
}

describe('Part A: Headless SVG Path & Contour Importer', () => {
  it('normalizes mm, in, and px (96 DPI) units and flips Y-axis to CNC Cartesian (+Y up)', () => {
    const svgMm = `
      <svg viewBox="0 0 100 100" width="100mm" height="100mm">
        <rect id="box" x="10" y="20" width="30" height="40" />
      </svg>
    `;
    const contoursMm = parseSvgToContours(svgMm);
    expect(contoursMm).toHaveLength(1);
    expect(contoursMm[0].id).toBe('box');
    expect(contoursMm[0].closed).toBe(true);
    expect(contoursMm[0].points).toHaveLength(4);

    // SVG top-left (10, 20) -> CNC (10, 80); bottom-right (40, 60) -> CNC (40, 40)
    const xs = contoursMm[0].points.map((p) => p.x);
    const ys = contoursMm[0].points.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(10, 4);
    expect(Math.max(...xs)).toBeCloseTo(40, 4);
    expect(Math.min(...ys)).toBeCloseTo(40, 4);
    expect(Math.max(...ys)).toBeCloseTo(80, 4);

    // Inches: 2in x 1in = 50.8mm x 25.4mm
    const svgIn = `
      <svg viewBox="0 0 200 100" width="2in" height="1in">
        <rect x="0" y="0" width="200" height="100" />
      </svg>
    `;
    const contoursIn = parseSvgToContours(svgIn);
    expect(contoursIn).toHaveLength(1);
    const inXs = contoursIn[0].points.map((p) => p.x);
    const inYs = contoursIn[0].points.map((p) => p.y);
    expect(Math.max(...inXs) - Math.min(...inXs)).toBeCloseTo(50.8, 3);
    expect(Math.max(...inYs) - Math.min(...inYs)).toBeCloseTo(25.4, 3);
    expect(Math.min(...inXs)).toBeCloseTo(0, 4);
    expect(Math.min(...inYs)).toBeCloseTo(0, 4);

    // Pixels at 96 DPI: 96px = 25.4mm
    const svgPx = `
      <svg viewBox="0 0 96 96" width="96px" height="96px">
        <rect x="0" y="0" width="96" height="96" />
      </svg>
    `;
    const contoursPx = parseSvgToContours(svgPx);
    const pxXs = contoursPx[0].points.map((p) => p.x);
    const pxYs = contoursPx[0].points.map((p) => p.y);
    expect(Math.max(...pxXs) - Math.min(...pxXs)).toBeCloseTo(25.4, 3);
    expect(Math.max(...pxYs) - Math.min(...pxYs)).toBeCloseTo(25.4, 3);
  });

  it('parses circle, ellipse, polygon, polyline, and rounded rect elements within curveToleranceMm', () => {
    const tol = 0.05;
    const svg = `
      <svg viewBox="0 0 100 100" width="100mm" height="100mm">
        <defs><rect x="0" y="0" width="100" height="100" /></defs>
        <circle id="c1" cx="50" cy="50" r="20" />
        <ellipse id="e1" cx="50" cy="50" rx="25" ry="10" />
        <polygon id="poly1" points="10,10 30,10 20,30" />
        <polyline id="line1" points="5,5 15,5 15,15" />
        <rect id="rrect" x="60" y="60" width="20" height="20" rx="4" ry="4" />
        <rect id="hidden" display="none" x="0" y="0" width="10" height="10" />
      </svg>
    `;

    const contours = parseSvgToContours(svg, tol);
    expect(contours.map((c) => c.id)).toEqual(['c1', 'e1', 'poly1', 'line1', 'rrect']);

    // Verify circle chord accuracy <= curveToleranceMm
    const circle = contours[0];
    expect(circle.closed).toBe(true);
    expect(circle.points.length).toBeGreaterThanOrEqual(24);
    for (let i = 0; i < circle.points.length; i++) {
      const p1 = circle.points[i];
      const p2 = circle.points[(i + 1) % circle.points.length];
      expect(Math.hypot(p1.x - 50, p1.y - 50)).toBeCloseTo(20, 3);
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const chordSagitta = 20 - Math.hypot(midX - 50, midY - 50);
      expect(chordSagitta).toBeLessThanOrEqual(tol + 1e-4);
    }

    // Verify polygon is closed, polyline is open
    expect(contours[2].closed).toBe(true);
    expect(contours[3].closed).toBe(false);
    expect(contours[4].closed).toBe(true);
    expect(contours[4].points.length).toBeGreaterThan(8);
  });

  it('supports all SVG path commands (M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z)', () => {
    const svg = `
      <svg viewBox="0 0 100 100" width="100mm" height="100mm">
        <path id="all-cmds" d="
          M 10 90
          L 20 90
          l 10 0
          H 40
          h 10
          V 80
          v -10
          C 50 50, 60 50, 65 60
          S 80 70, 85 55
          c 2 -5, 5 -5, 5 -15
          s -5 -10, -10 -10
          Q 70 20, 60 30
          T 40 30
          q -5 5, -10 0
          t -10 0
          A 10 10 0 0110 40
          a 10 10 0 000 20
          Z
        " />
        <g transform="translate(10, 5)">
          <path id="subpaths" d="M 0 0 H 10 V 10 H 0 Z m 20 0 h 10 v 10 h -10 z" />
        </g>
      </svg>
    `;

    const contours = parseSvgToContours(svg, 0.05);
    expect(contours).toHaveLength(3);
    expect(contours[0].id).toBe('all-cmds');
    expect(contours[0].closed).toBe(true);
    expect(contours[0].points.length).toBeGreaterThan(20);

    // Every point must be finite and inside viewBox mm bounds [0, 100]
    for (const p of contours[0].points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(-1);
      expect(p.x).toBeLessThanOrEqual(101);
      expect(p.y).toBeGreaterThanOrEqual(-1);
      expect(p.y).toBeLessThanOrEqual(101);
    }

    // Multiple subpaths inside translated <g>
    expect(contours[1].id).toBe('subpaths');
    expect(contours[2].id).toBe('subpaths-1');
    // First subpath translated by (10, 5): x in [10, 20], SVG y in [5, 15] -> CNC y in [85, 95]
    const sub1Xs = contours[1].points.map((p) => p.x);
    const sub1Ys = contours[1].points.map((p) => p.y);
    expect(Math.min(...sub1Xs)).toBeCloseTo(10, 4);
    expect(Math.max(...sub1Xs)).toBeCloseTo(20, 4);
    expect(Math.min(...sub1Ys)).toBeCloseTo(85, 4);
    expect(Math.max(...sub1Ys)).toBeCloseTo(95, 4);
  });

  it('centers and scales oversized contours onto the stock via fitContoursToStock', () => {
    const oversized: Contour2D[] = [
      {
        id: 'big',
        closed: true,
        points: [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
          { x: 200, y: 100 },
          { x: 0, y: 100 },
        ],
      },
    ];
    const fitted = fitContoursToStock(oversized, 100, 100, 10);
    const xs = fitted[0].points.map((p) => p.x);
    const ys = fitted[0].points.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(10, 4);
    expect(Math.max(...xs)).toBeCloseTo(90, 4);
    expect(Math.min(...ys)).toBeCloseTo(30, 4);
    expect(Math.max(...ys)).toBeCloseTo(70, 4);
  });

  it('rejects deeply nested SVG groups, excessive contour counts, and ignores __proto__ attributes', () => {
    // 1. Prototype-pollution attributes (mixed case & quoted/unquoted) are ignored cleanly without affecting Object.prototype
    const protoSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50" width="50mm" height="50mm" __proto__="polluted" CONSTRUCTOR="bad" Prototype='x'>
        <rect id="safe" __proto__="x" x=5 y='5' width="20" height="10" />
      </svg>
    `;
    const safeContours = parseSvgToContours(protoSvg);
    expect(safeContours).toHaveLength(1);
    expect(safeContours[0].id).toBe('safe');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // 2. Excessive <g> nesting depth throws actionable error referencing tag & limit
    const depth = MAX_SVG_NESTING_DEPTH + 4;
    const deepSvg =
      `<svg viewBox="0 0 50 50" width="50mm" height="50mm">` +
      '<g>'.repeat(depth) +
      '<rect x="1" y="1" width="10" height="10" />' +
      '</g>'.repeat(depth) +
      '</svg>';
    expect(() => parseSvgToContours(deepSvg)).toThrow(/nesting depth exceeds.*<g>.*flatten/i);

    // 3. Excessive contour count throws actionable error referencing tag & guidance
    const rectChunk = '<rect x="1" y="1" width="2" height="2" />';
    const hugeSvg = `<svg viewBox="0 0 50 50" width="50mm" height="50mm">${rectChunk.repeat(
      MAX_SVG_CONTOURS + 5
    )}</svg>`;
    expect(() => parseSvgToContours(hugeSvg)).toThrow(/contour count exceeds.*<rect>.*simplify/i);
  });
});

describe('Part B: Prismatic V-Carve Inlay Offset Solver', () => {
  const squareContour: Contour2D = {
    id: 'square-40mm',
    closed: true,
    points: [
      { x: 20, y: 20 },
      { x: 60, y: 20 },
      { x: 60, y: 60 },
      { x: 20, y: 60 },
    ],
  };

  const baseJob: JobConfig = {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5.0,
    maxCutDepthMm: 6.0,
    tool: DEFAULT_TOOLS[0], // 60° V-Bit, 0.1mm tip, 2.0mm stepdown
    mode: 'inlay_female_pocket',
    inlay: {
      inlayDepthMm: 4.0,
      glueGapMm: 0.5,
      topAirGapMm: 1.0,
      mirrorAxis: 'x',
    },
    contours: [squareContour],
  };

  it('computes exact female pocket inward boundary offsets d_in(z) = |z| * tan(alpha) + r_tip', () => {
    const segments = solvePrismaticInlay(baseJob);
    expect(segments.length).toBeGreaterThan(0);

    const tan30 = Math.tan((30 * Math.PI) / 180);
    const rTip = (baseJob.tool.tipDiameterMm ?? 0) / 2;

    // Pass 1 at z = -2.0mm
    const pass1Segs = segments.filter((s) => Math.abs(s.z1 - -2.0) < 1e-4);
    expect(pass1Segs.length).toBeGreaterThan(0);
    const pass1Bounds = getSegmentsBounds(pass1Segs);
    const expectedOffset1 = 2.0 * tan30 + rTip;
    expect(pass1Bounds.minX).toBeCloseTo(20 + expectedOffset1, 2);
    expect(pass1Bounds.maxX).toBeCloseTo(60 - expectedOffset1, 2);
    expect(pass1Bounds.minY).toBeCloseTo(20 + expectedOffset1, 2);
    expect(pass1Bounds.maxY).toBeCloseTo(60 - expectedOffset1, 2);

    // Pass 2 at z = -4.0mm (inlayDepthMm)
    const pass2Segs = segments.filter((s) => Math.abs(s.z1 - -4.0) < 1e-4);
    expect(pass2Segs.length).toBeGreaterThan(0);
    const pass2Bounds = getSegmentsBounds(pass2Segs);
    const expectedOffset2 = 4.0 * tan30 + rTip;
    expect(pass2Bounds.minX).toBeCloseTo(20 + expectedOffset2, 2);
    expect(pass2Bounds.maxX).toBeCloseTo(60 - expectedOffset2, 2);
    expect(pass2Bounds.minY).toBeCloseTo(20 + expectedOffset2, 2);
    expect(pass2Bounds.maxY).toBeCloseTo(60 - expectedOffset2, 2);

    // Deeper pass must be strictly further inward than shallower pass
    expect(pass2Bounds.minX).toBeGreaterThan(pass1Bounds.minX);
    expect(pass2Bounds.maxX).toBeLessThan(pass1Bounds.maxX);

    // Overall depth never goes deeper than -inlayDepthMm
    const allBounds = getSegmentsBounds(segments);
    expect(allBounds.minZ).toBeCloseTo(-4.0, 4);
  });

  it('mirrors male plug across X/Y axis, expands base outward by effectiveTopAirGap * tan(alpha), and mates with female pocket at exact mateDepth', () => {
    const maleJobX: JobConfig = { ...baseJob, mode: 'inlay_male_plug' };
    const metrics = computeInlayMetrics(maleJobX);
    const tan30 = Math.tan((30 * Math.PI) / 180);
    const rTip = (maleJobX.tool.tipDiameterMm ?? 0) / 2;

    // Verify F-Engrave prismatic allowance equations:
    // h_mate = 4.0 - 0.5 = 3.5 mm, h_plug = 3.5 + 1.0 = 4.5 mm, g_air_eff = 1.0 mm
    expect(metrics.mateDepthMm).toBeCloseTo(3.5, 4);
    expect(metrics.malePlugDepthMm).toBeCloseTo(4.5, 4);
    expect(metrics.effectiveTopAirGapMm).toBeCloseTo(1.0, 4);
    // Outward offset at bottom of male cut (Z = -h_plug): Delta_out = g_air_eff * tan(30°)
    const expectedDeltaOut = 1.0 * tan30;
    expect(metrics.maleOutwardOffsetMm).toBeCloseTo(expectedDeltaOut, 4);

    // Physical 3D wall-mating verification for the 40x40 mm square (half-width W = 20 mm):
    const halfWidthW = 20;
    const plugPathHalfWidth = halfWidthW + expectedDeltaOut + rTip;
    // At Z_male = -4.5 (shoulder, sitting at +1.0 mm above female board): W + 1.0 * tan(30°)
    const cutShoulderHalfWidth = plugPathHalfWidth - rTip;
    expect(cutShoulderHalfWidth).toBeCloseTo(halfWidthW + 1.0 * tan30, 4);
    // At Z_male = -3.5 (show-surface mating plane, 1.0 mm above trench floor): exact W
    const cutShowSurfaceHalfWidth = plugPathHalfWidth - (rTip + 1.0 * tan30);
    expect(cutShowSurfaceHalfWidth).toBeCloseTo(halfWidthW, 4);
    // At Z_male = 0.0 (plug nose, 4.5 mm above trench floor): matches female wall at d = 3.5 mm
    const cutNoseHalfWidth = plugPathHalfWidth - (rTip + 4.5 * tan30);
    const femaleWallAtMateDepth = halfWidthW - 3.5 * tan30;
    expect(cutNoseHalfWidth).toBeCloseTo(femaleWallAtMateDepth, 4);

    const maleSegs = solvePrismaticInlay(maleJobX);
    expect(maleSegs.length).toBeGreaterThan(0);

    const bounds = getSegmentsBounds(maleSegs);
    // Final pass reaches z = -h_plug = -4.5 mm
    expect(bounds.minZ).toBeCloseTo(-4.5, 4);

    // Original square x in [20, 60] mirrored across stockWidth=100 -> x in [40, 80]
    // Expanded male plug base boundary: [40 - (Delta_out + rTip), 80 + (Delta_out + rTip)]
    const plugMinX = 40 - (expectedDeltaOut + rTip);
    const plugMaxX = 80 + (expectedDeltaOut + rTip);
    const plugMinY = 20 - (expectedDeltaOut + rTip);
    const plugMaxY = 60 + (expectedDeltaOut + rTip);

    // Every cutting segment on a convex square must stay strictly OUTSIDE (or on the perimeter of) the expanded male plug
    const eps = 0.01;
    let touchesPlugBoundary = false;
    for (const seg of maleSegs) {
      for (const [x, y] of [
        [seg.x1, seg.y1],
        [seg.x2, seg.y2],
      ]) {
        const strictlyInsidePlug =
          x > plugMinX + eps && x < plugMaxX - eps && y > plugMinY + eps && y < plugMaxY - eps;
        expect(strictlyInsidePlug).toBe(false);

        if (
          Math.abs(x - plugMinX) < 0.02 ||
          Math.abs(x - plugMaxX) < 0.02 ||
          Math.abs(y - plugMinY) < 0.02 ||
          Math.abs(y - plugMaxY) < 0.02
        ) {
          touchesPlugBoundary = true;
        }
      }
    }
    expect(touchesPlugBoundary).toBe(true);

    // Surrounding relief trench must extend beyond the expanded plug boundary
    expect(bounds.minX).toBeLessThan(plugMinX - 1.0);
    expect(bounds.maxX).toBeGreaterThan(plugMaxX + 1.0);
    expect(bounds.minY).toBeLessThan(plugMinY - 1.0);
    expect(bounds.maxY).toBeGreaterThan(plugMaxY + 1.0);

    // Verify clamped maxCutDepthMm = 4.0 keeps nose seating at exact mateDepth = 3.5 mm
    const clampedMale = computeInlayMetrics({ ...maleJobX, maxCutDepthMm: 4.0 });
    expect(clampedMale.malePlugDepthMm).toBeCloseTo(4.0, 4);
    expect(clampedMale.effectiveTopAirGapMm).toBeCloseTo(0.5, 4);
    expect(clampedMale.maleOutwardOffsetMm).toBeCloseTo(0.5 * tan30, 4);
    const clampedNoseHalfWidth =
      halfWidthW + clampedMale.maleOutwardOffsetMm + rTip - (rTip + clampedMale.malePlugDepthMm * tan30);
    expect(clampedNoseHalfWidth).toBeCloseTo(femaleWallAtMateDepth, 4);

    // Verify mirrorAxis: 'y' mirrors Y coordinates (y in [20, 60] -> [40, 80]) while keeping X in [20, 60]
    const maleJobY: JobConfig = {
      ...baseJob,
      mode: 'inlay_male_plug',
      inlay: { ...baseJob.inlay!, mirrorAxis: 'y' },
    };
    const maleSegsY = solvePrismaticInlay(maleJobY);
    const boundsY = getSegmentsBounds(maleSegsY);
    const centerX = (boundsY.minX + boundsY.maxX) / 2;
    const centerY = (boundsY.minY + boundsY.maxY) / 2;
    expect(centerX).toBeCloseTo(40, 1);
    expect(centerY).toBeCloseTo(60, 1);
  });

  it('emits non-gouging concave-corner V-bit ramps on L-shaped male plugs without gouging thin strokes (#79)', () => {
    // Bold L-shape (16 mm wide arms) with a sharp 90° concave notch at (36, 36) -> mirrored X at (64, 36)
    const boldL: Contour2D = {
      id: 'bold-l',
      closed: true,
      points: [
        { x: 20, y: 20 },
        { x: 60, y: 20 },
        { x: 60, y: 36 },
        { x: 36, y: 36 },
        { x: 36, y: 60 },
        { x: 20, y: 60 },
      ],
    };
    const lJob: JobConfig = {
      ...baseJob,
      mode: 'inlay_male_plug',
      contours: [boldL],
    };
    const lSegs = solvePrismaticInlay(lJob);
    const rampSegs = lSegs.filter((s) => Math.abs(s.z2 - s.z1) > 0.1);
    expect(rampSegs.length).toBeGreaterThan(0);
    // Concave corner ramp must climb smoothly up to Z = 0.0 inside the mirrored concave corner bevel
    expect(rampSegs.some((s) => Math.max(s.z1, s.z2) >= -0.05)).toBe(true);

    const lResult = computeJob(lJob);
    assertGrblSafety(lResult.gcode, lJob);

    // Thin L-shape (2 mm wide arms < 2 * 3.5 * tan30 = 4.04 mm): concave ramp must stop
    // at the thin-stroke ridge instead of plunging through the opposite wall!
    const thinL: Contour2D = {
      id: 'thin-l',
      closed: true,
      points: [
        { x: 20, y: 20 },
        { x: 40, y: 20 },
        { x: 40, y: 22 },
        { x: 22, y: 22 },
        { x: 22, y: 40 },
        { x: 20, y: 40 },
      ],
    };
    const thinJob: JobConfig = {
      ...baseJob,
      mode: 'inlay_male_plug',
      contours: [thinL],
    };
    const thinSegs = solvePrismaticInlay(thinJob);
    // Mirrored thin L spans x in [60, 80], y in [20, 40], with outer back-corner at (80, 20)
    // and inner concave vertex at (78, 22). No segment may cross across the 2 mm arm to x in (78.5, 80) at z < -2.5.
    const gougesOppositeWall = thinSegs.some(
      (s) =>
        s.x2 > 78.6 &&
        s.x2 < 80.0 &&
        s.y2 > 20.0 &&
        s.y2 < 21.4 &&
        Math.min(s.z1, s.z2) < -2.5
    );
    expect(gougesOppositeWall).toBe(false);

    const thinResult = computeJob(thinJob);
    assertGrblSafety(thinResult.gcode, thinJob);
  });

  it('respects maxCutDepthMm clamp and adjusts offsets for 30° vs 60° V-bit', () => {
    const job30: JobConfig = {
      ...baseJob,
      tool: DEFAULT_TOOLS[1], // 30° V-Bit
      mode: 'inlay_male_plug',
      maxCutDepthMm: 3.0, // Clamp below h_plug = 4.5
    };
    const metrics30 = computeInlayMetrics(job30);
    const metrics60 = computeInlayMetrics({ ...baseJob, mode: 'inlay_male_plug' });

    expect(metrics30.malePlugDepthMm).toBeCloseTo(3.0, 4);
    expect(metrics30.maleOutwardOffsetMm).toBeLessThan(metrics60.maleOutwardOffsetMm);

    const result = computeJob(job30);
    assertGrblSafety(result.gcode, job30);
  });

  it('preserves interior islands when carving annular female pocket contours', () => {
    const ringContours: Contour2D[] = [
      {
        id: 'outer',
        closed: true,
        points: [
          { x: 10, y: 10 },
          { x: 90, y: 10 },
          { x: 90, y: 90 },
          { x: 10, y: 90 },
        ],
      },
      {
        id: 'island',
        closed: true,
        points: [
          { x: 35, y: 35 },
          { x: 65, y: 35 },
          { x: 65, y: 65 },
          { x: 35, y: 65 },
        ],
      },
    ];
    const ringJob: JobConfig = {
      ...baseJob,
      mode: 'inlay_female_pocket',
      contours: ringContours,
    };
    const segs = solvePrismaticInlay(ringJob);
    expect(segs.length).toBeGreaterThan(0);

    // No cutting segment should enter the protected center of the island [35, 65] x [35, 65]
    for (const s of segs) {
      for (const [x, y] of [
        [s.x1, s.y1],
        [s.x2, s.y2],
      ]) {
        const insideIsland = x > 35.1 && x < 64.9 && y > 35.1 && y < 64.9;
        expect(insideIsland).toBe(false);
      }
    }
  });

  it('runs full SVG -> computeJob -> GRBL safety & TypedArray contract for both female and male inlays', () => {
    const svg = `
      <svg viewBox="0 0 100 100" width="100mm" height="100mm">
        <path id="badge" d="M 25 25 H 75 Q 80 25 80 30 V 70 Q 80 75 75 75 H 25 Q 20 75 20 70 V 30 Q 20 25 25 25 Z" />
      </svg>
    `;
    const contours = parseSvgToContours(svg, 0.05);
    expect(contours.length).toBe(1);

    for (const mode of ['inlay_female_pocket', 'inlay_male_plug'] as const) {
      const job: JobConfig = {
        ...baseJob,
        mode,
        contours,
      };
      const result = computeJob(job);

      expect(result.segments.length).toBeGreaterThan(0);
      expect(result.vertexBuffer).toBeInstanceOf(Float32Array);
      expect(result.moveTypeBuffer).toBeInstanceOf(Uint8Array);
      expect(result.vertexBuffer.length).toBe(result.moveTypeBuffer.length * 6);
      expect(result.moveTypeBuffer.length).toBeGreaterThanOrEqual(result.segments.length);
      expect(result.estimatedSeconds).toBeGreaterThan(0);

      for (const flag of result.moveTypeBuffer) {
        expect([MOVE_RAPID, MOVE_FEED, MOVE_ARC]).toContain(flag);
      }

      assertGrblSafety(result.gcode, job);
    }
  });
});
