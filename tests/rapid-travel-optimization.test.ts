import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import {
  computeLateralRapidDistanceMm,
  orderClosedLoopsNearestNeighbor,
  orderOpenChainsNearestNeighbor,
  orderProfileLoopsInnerBeforeOuter,
  rotateClosedLoop,
} from '../src/cam/optimize';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { Contour2D, JobConfig, MOVE_FEED, Point2D } from '../src/cam/types';

function makeRect(id: string, x: number, y: number, w: number, h: number): Contour2D {
  return {
    id,
    closed: true,
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

function signedArea(pts: ReadonlyArray<Point2D>): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return a * 0.5;
}

function assertGrblSafety(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode
    .split('\n')
    .map((l) => l.replace(/;.*$/, '').trim())
    .filter((l) => l.length > 0 && !l.startsWith('('));
  expect(lines).toContain('G21');
  expect(lines).toContain('G90');
  expect(lines).toContain('G17');
  expect(lines.some((l) => l === 'M5' || l.startsWith('M5 '))).toBe(true);
  expect(lines.some((l) => l === 'M2' || l.startsWith('M2 '))).toBe(true);

  let curZ = 0;
  let minZ = 0;
  for (const line of lines) {
    const zMatch = line.match(/Z(-?\d+(?:\.\d+)?)/);
    const hasXY = /[XY]-?\d/.test(line);

    if (line.startsWith('G0 ')) {
      if (hasXY) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 0.001);
      }
      if (zMatch) curZ = parseFloat(zMatch[1]);
    } else if (zMatch) {
      curZ = parseFloat(zMatch[1]);
      if (curZ < minZ) minZ = curZ;
    }
  }

  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.002);
}

describe('Rapid-Travel Optimization (src/cam/optimize.ts)', () => {
  it('drastically reduces lateral air-travel on scrambled open chains with bidirectional reversal', () => {
    // 6 horizontal strokes placed along X in scrambled far-jumping order
    const chains = [
      { id: 'c0', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      { id: 'c5', start: { x: 110, y: 0 }, end: { x: 100, y: 0 } },
      { id: 'c1', start: { x: 25, y: 0 }, end: { x: 15, y: 0 } },
      { id: 'c4', start: { x: 80, y: 0 }, end: { x: 90, y: 0 } },
      { id: 'c2', start: { x: 35, y: 0 }, end: { x: 45, y: 0 } },
      { id: 'c3', start: { x: 70, y: 0 }, end: { x: 60, y: 0 } },
    ];

    // Naive travel distance following input order
    let naiveRapid = 0;
    for (let i = 0; i < chains.length - 1; i++) {
      naiveRapid += Math.hypot(
        chains[i + 1].start.x - chains[i].end.x,
        chains[i + 1].start.y - chains[i].end.y
      );
    }

    const ordered = orderOpenChainsNearestNeighbor(
      chains,
      (c) => ({ start: c.start, end: c.end }),
      { x: 0, y: 0 },
      true
    );

    let optRapid = 0;
    for (let i = 0; i < ordered.length - 1; i++) {
      const exit = ordered[i].reversed ? ordered[i].item.start : ordered[i].item.end;
      const entry = ordered[i + 1].reversed ? ordered[i + 1].item.end : ordered[i + 1].item.start;
      optRapid += Math.hypot(entry.x - exit.x, entry.y - exit.y);
    }

    expect(ordered.map((o) => o.item.id)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
    expect(optRapid).toBeLessThan(naiveRapid * 0.25);
  });

  it('reorders closed loops nearest-neighbor and rotates entry vertices without flipping winding', () => {
    const loops = [
      makeRect('r0', 0, 0, 20, 20),
      makeRect('r3', 150, 0, 20, 20),
      makeRect('r1', 30, 0, 20, 20),
      makeRect('r2', 80, 0, 20, 20),
    ];

    const ordered = orderClosedLoopsNearestNeighbor(
      loops,
      (c) => c.points,
      { x: 0, y: 0 },
      true
    );

    expect(ordered.map((o) => o.item.id)).toEqual(['r0', 'r1', 'r2', 'r3']);

    for (const { item, entryIndex } of ordered) {
      const rotated = rotateClosedLoop(item.points, entryIndex);
      expect(Math.sign(signedArea(rotated))).toBe(Math.sign(signedArea(item.points)));
    }
  });

  it('strictly orders interior profile holes before enclosing outer cutouts even when outer is closer', () => {
    const outer = makeRect('outer', 0, 0, 100, 100);
    const holeFar = makeRect('hole-far', 65, 65, 15, 15);
    const holeNear = makeRect('hole-near', 20, 20, 15, 15);

    // Cursor sits right on the outer corner (0, 0), yet both interior holes must cut BEFORE outer
    const ordered = orderProfileLoopsInnerBeforeOuter(
      [outer, holeFar, holeNear],
      (c) => c.points,
      { x: 0, y: 0 },
      true
    );

    expect(ordered.map((o) => o.item.id)).toEqual(['hole-near', 'hole-far', 'outer']);
    expect(ordered[0].depth).toBe(1);
    expect(ordered[1].depth).toBe(1);
    expect(ordered[2].depth).toBe(0);
  });

  it('reduces lateral G0 rapid travel across scrambled 2D pockets while preserving GRBL safety', () => {
    const endmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
    // 6 pockets arranged in scrambled far-apart order across a 240x80 mm board
    const scrambledContours = [
      makeRect('p0', 10, 10, 24, 24),
      makeRect('p5', 190, 10, 24, 24),
      makeRect('p1', 45, 10, 24, 24),
      makeRect('p4', 155, 10, 24, 24),
      makeRect('p2', 80, 10, 24, 24),
      makeRect('p3', 115, 10, 24, 24),
    ];

    const job: JobConfig = {
      mode: 'pocket',
      stockWidthMm: 240,
      stockHeightMm: 60,
      stockThicknessMm: 19,
      safeZMm: 6,
      maxCutDepthMm: 2.0,
      tool: endmill,
      contours: scrambledContours,
      origin: 'bottom_left',
    };

    const result = computeJob(job);
    assertGrblSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);

    const rapidDist = computeLateralRapidDistanceMm(result.segments);
    // Naive scrambled hopping across 6 pockets would travel > 650 mm in G0 rapids alone;
    // nearest-neighbor ordering stays well under 260 mm total lateral G0 travel.
    expect(rapidDist).toBeLessThan(260);
  });

  it('cuts inner profile hole before enclosing outer cutout in computeJob(profile) with GRBL safety', () => {
    const endmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
    const outer = makeRect('outer', 20, 20, 100, 100);
    const innerHole = makeRect('hole', 55, 55, 30, 30);

    const job: JobConfig = {
      mode: 'profile',
      stockWidthMm: 140,
      stockHeightMm: 140,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 2.0,
      tool: endmill,
      // Deliberately put outer first in input array
      contours: [outer, innerHole],
      origin: 'bottom_left',
    };

    const result = computeJob(job);
    assertGrblSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);

    const feedSegs = result.segments.filter((s) => s.type === MOVE_FEED);
    expect(feedSegs.length).toBeGreaterThan(0);

    // First cutting segment must lie inside the inner hole region (X in [50, 90], Y in [50, 90]),
    // strictly before the outer profile perimeter (X near 16.8 or 123.2).
    const firstCut = feedSegs[0];
    expect(firstCut.x1).toBeGreaterThan(45);
    expect(firstCut.x1).toBeLessThan(95);
    expect(firstCut.y1).toBeGreaterThan(45);
    expect(firstCut.y1).toBeLessThan(95);
  });

  it('keeps linear_x flat-clearing local per pocket on separated V-carve shapes (no cross-board zigzag)', () => {
    const vbit = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
    const leftBox = makeRect('left', 10, 10, 35, 35);
    const rightBox = makeRect('right', 155, 10, 35, 35);

    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 200,
      stockHeightMm: 60,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 2.0,
      cleanupDirection: 'linear_x',
      tool: vbit,
      contours: [leftBox, rightBox],
      origin: 'bottom_left',
    };

    const result = computeJob(job);
    assertGrblSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);

    // Count cross-gap rapid hops (> 80 mm lateral jump between leftBox and rightBox).
    // Without nearest-neighbor span ordering, every scanline row jumps across the 110 mm gap (~20+ hops).
    // With nearest-neighbor ordering, there should be only a small handful of cross-gap transitions.
    const crossGapHops = result.segments.filter(
      (s) => s.type === 0 && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 80
    );
    expect(crossGapHops.length).toBeLessThanOrEqual(4);
  });

  it('optimizes scrambled single-line open centerline strokes while preserving GRBL safety', () => {
    const vbit = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
    const openStrokes: Contour2D[] = [
      { id: 's0', closed: false, points: [{ x: 10, y: 20 }, { x: 20, y: 20 }] },
      { id: 's3', closed: false, points: [{ x: 140, y: 20 }, { x: 130, y: 20 }] },
      { id: 's1', closed: false, points: [{ x: 40, y: 20 }, { x: 30, y: 20 }] },
      { id: 's2', closed: false, points: [{ x: 70, y: 20 }, { x: 80, y: 20 }] },
    ];

    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 160,
      stockHeightMm: 40,
      stockThicknessMm: 12,
      safeZMm: 5,
      maxCutDepthMm: 1.0,
      tool: vbit,
      contours: openStrokes,
      origin: 'bottom_left',
    };

    const result = computeJob(job);
    assertGrblSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);

    const rapidDist = computeLateralRapidDistanceMm(result.segments);
    // Monotonic left-to-right hops across 10->140 mm (plus initial move from 0,0) stays under 130 mm
    expect(rapidDist).toBeLessThan(130);
  });
});
