import { describe, expect, it } from 'vitest';
import { Path64 } from 'clipper2-ts';
import { computeJob } from '../src/cam/engine';
import {
  computeLateralRapidDistanceMm,
  findNearestLoopVertexIndex,
  MutableCursor2D,
  orderClosedLoopsNearestNeighbor,
  orderOpenChainsNearestNeighbor,
  orderProfileLoopsInnerBeforeOuter,
  partitionPaths64IntoRegions,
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

  it('mutates MutableCursor2D in place across chained stages and respects initial cursor position', () => {
    const chains = [
      { id: 'left', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      { id: 'right', start: { x: 90, y: 0 }, end: { x: 100, y: 0 } },
    ];
    const loops = [
      makeRect('near-origin', 0, 10, 10, 10),
      makeRect('near-right', 90, 10, 10, 10),
    ];

    // Starting at X=100 picks 'right' reversed (100->90), then 'left' reversed (10->0) -> exit (0, 0)
    const cursor: MutableCursor2D = { x: 100, y: 0 };
    const orderedChains = orderOpenChainsNearestNeighbor(
      chains,
      (c) => ({ start: c.start, end: c.end }),
      cursor,
      true
    );
    expect(orderedChains.map((o) => ({ id: o.item.id, rev: o.reversed }))).toEqual([
      { id: 'right', rev: true },
      { id: 'left', rev: true },
    ]);
    expect(cursor).toEqual({ x: 0, y: 0 });

    // Threading the SAME cursor into closed-loop ordering picks 'near-origin' first, then 'near-right'
    const orderedLoops = orderClosedLoopsNearestNeighbor(loops, (c) => c.points, cursor, true);
    expect(orderedLoops.map((o) => o.item.id)).toEqual(['near-origin', 'near-right']);
    // Cursor now rests at the chosen entry vertex of 'near-right' (x=90, y=10 or y=20)
    expect(cursor.x).toBe(90);
    expect([10, 20]).toContain(cursor.y);
  });

  it('handles empty inputs, zero-length chains, sub-micron paths, and degenerate loops safely', () => {
    const untouchedCursor: MutableCursor2D = { x: 42, y: 17 };
    expect(
      orderOpenChainsNearestNeighbor([], () => ({ start: { x: 0, y: 0 }, end: { x: 0, y: 0 } }), untouchedCursor)
    ).toEqual([]);
    expect(orderClosedLoopsNearestNeighbor([], () => [], untouchedCursor)).toEqual([]);
    expect(orderProfileLoopsInnerBeforeOuter([], () => [], untouchedCursor)).toEqual([]);
    expect(untouchedCursor).toEqual({ x: 42, y: 17 });

    // Zero-length (start === end) and sub-micron (1e-6 mm) open chains
    const microChains = [
      { id: 'far-zero', start: { x: 50, y: 50 }, end: { x: 50, y: 50 } },
      { id: 'tiny', start: { x: 1, y: 1 }, end: { x: 1 + 1e-6, y: 1 } },
      { id: 'near-zero', start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
    ];
    const chainCursor: MutableCursor2D = { x: 0, y: 0 };
    const orderedMicro = orderOpenChainsNearestNeighbor(
      microChains,
      (c) => ({ start: c.start, end: c.end }),
      chainCursor,
      true
    );
    expect(orderedMicro.map((o) => o.item.id)).toEqual(['near-zero', 'tiny', 'far-zero']);
    expect(orderedMicro[0].reversed).toBe(false);
    expect(chainCursor).toEqual({ x: 50, y: 50 });

    // Degenerate 0-, 1-, and 2-vertex loops do not crash or corrupt cursor
    const degenLoops = [
      { id: 'empty', pts: [] as Point2D[] },
      { id: 'single', pts: [{ x: 10, y: 10 }] },
      { id: 'line', pts: [{ x: 20, y: 20 }, { x: 20 + 1e-6, y: 20 }] },
    ];
    const loopCursor: MutableCursor2D = { x: 0, y: 0 };
    const orderedDegen = orderClosedLoopsNearestNeighbor(
      degenLoops,
      (l) => l.pts,
      loopCursor,
      true
    );
    expect(orderedDegen).toHaveLength(3);
    expect(Number.isFinite(loopCursor.x) && Number.isFinite(loopCursor.y)).toBe(true);

    const nestedDegen = orderProfileLoopsInnerBeforeOuter(degenLoops, (l) => l.pts);
    expect(nestedDegen).toHaveLength(3);
    expect(nestedDegen.every((entry) => entry.depth === 0)).toBe(true);

    // Helper edge cases: empty/negative wraparound in rotateClosedLoop & findNearestLoopVertexIndex
    expect(findNearestLoopVertexIndex([], { x: 5, y: 5 })).toBe(0);
    expect(findNearestLoopVertexIndex([{ x: 0, y: 0 }, { x: 10, y: 0 }], { x: NaN, y: 0 })).toBe(0);
    expect(rotateClosedLoop([], 3)).toEqual([]);
    expect(rotateClosedLoop([10], 5)).toEqual([10]);
    expect(rotateClosedLoop([10, 20, 30, 40], -1)).toEqual([40, 10, 20, 30]);
    expect(rotateClosedLoop([10, 20, 30, 40], 6)).toEqual([30, 40, 10, 20]);
  });

  it('respects allowReverse=false and rotateEntryVertex=false flags', () => {
    const chains = [
      { id: 'a', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      { id: 'b', start: { x: 30, y: 0 }, end: { x: 12, y: 0 } }, // end is closer to 10, start is farther
    ];
    const noRev = orderOpenChainsNearestNeighbor(
      chains,
      (c) => ({ start: c.start, end: c.end }),
      { x: 0, y: 0 },
      false
    );
    expect(noRev.every((o) => o.reversed === false)).toBe(true);

    const rect = makeRect('box', 0, 0, 20, 20);
    // Vertex 2 (20, 20) is closest to cursor (20, 20), yet rotateEntryVertex=false must keep entryIndex=0
    const fixedEntry = orderClosedLoopsNearestNeighbor(
      [rect],
      (c) => c.points,
      { x: 20, y: 20 },
      false
    );
    expect(fixedEntry[0].entryIndex).toBe(0);
  });

  it('recovers safely from non-finite (NaN / Infinity) MutableCursor2D coordinates without dropping paths', () => {
    const chains = [
      { id: 'c0', start: { x: 5, y: 5 }, end: { x: 15, y: 5 } },
      { id: 'c1', start: { x: 25, y: 5 }, end: { x: 35, y: 5 } },
    ];
    const badChainCursor: MutableCursor2D = { x: Number.NaN, y: Number.POSITIVE_INFINITY };
    const orderedChains = orderOpenChainsNearestNeighbor(
      chains,
      (c) => ({ start: c.start, end: c.end }),
      badChainCursor
    );
    expect(orderedChains.map((o) => o.item.id)).toEqual(['c0', 'c1']);
    expect(badChainCursor).toEqual({ x: 35, y: 5 });

    const loops = [makeRect('a', 0, 0, 10, 10), makeRect('b', 20, 0, 10, 10)];
    const badLoopCursor: MutableCursor2D = { x: Number.NEGATIVE_INFINITY, y: Number.NaN };
    const orderedLoops = orderClosedLoopsNearestNeighbor(loops, (l) => l.points, badLoopCursor);
    expect(orderedLoops).toHaveLength(2);
    expect(Number.isFinite(badLoopCursor.x) && Number.isFinite(badLoopCursor.y)).toBe(true);

    const outer = makeRect('outer', 0, 0, 60, 60);
    const inner = makeRect('inner', 20, 20, 20, 20);
    const badNestedCursor: MutableCursor2D = { x: Number.NaN, y: 0 };
    const orderedNested = orderProfileLoopsInnerBeforeOuter(
      [outer, inner],
      (l) => l.points,
      badNestedCursor
    );
    expect(orderedNested.map((o) => o.item.id)).toEqual(['inner', 'outer']);
    expect(Number.isFinite(badNestedCursor.x) && Number.isFinite(badNestedCursor.y)).toBe(true);
  });

  it('orders 3-tier nested contours deepest-first and partitions Paths64 regions with islands cleanly', () => {
    const outer = makeRect('d0-outer', 0, 0, 100, 100);
    const hole = makeRect('d1-hole', 15, 15, 70, 70);
    const island = makeRect('d2-island', 35, 35, 30, 30);

    const ordered = orderProfileLoopsInnerBeforeOuter([outer, hole, island], (c) => c.points);
    expect(ordered.map((o) => ({ id: o.item.id, depth: o.depth }))).toEqual([
      { id: 'd2-island', depth: 2 },
      { id: 'd1-hole', depth: 1 },
      { id: 'd0-outer', depth: 0 },
    ]);

    // Clipper2 Paths64 region partitioning: 2 disconnected pockets, one with an interior island,
    // plus a degenerate 2-vertex path that should be filtered out cleanly
    const mkPath64 = (x: number, y: number, w: number, h: number): Path64 => [
      { x: x * 1000, y: y * 1000 },
      { x: (x + w) * 1000, y: y * 1000 },
      { x: (x + w) * 1000, y: (y + h) * 1000 },
      { x: x * 1000, y: (y + h) * 1000 },
    ];
    const pocketAOuter = mkPath64(0, 0, 50, 50);
    const pocketAIsland = mkPath64(15, 15, 20, 20);
    const pocketBOuter = mkPath64(80, 0, 40, 40);
    const degenerate: Path64 = [{ x: 0, y: 0 }, { x: 1000, y: 0 }];

    const regions = partitionPaths64IntoRegions([
      pocketAOuter,
      pocketAIsland,
      pocketBOuter,
      degenerate,
    ]);
    expect(regions).toHaveLength(2);
    const lengths = regions.map((r) => r.length).sort();
    expect(lengths).toEqual([1, 2]);
    expect(partitionPaths64IntoRegions([degenerate])).toEqual([]);
  });
});
