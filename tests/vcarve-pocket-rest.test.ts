import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { computeVCarveDepthMm } from '../src/cam/solvers/vcarve';
import { solvePocket } from '../src/cam/solvers/pocket';
import { JobConfig, MOVE_FEED, MOVE_RAPID } from '../src/cam/types';

describe('Medial-Axis V-Carve Solver (vcarve.ts)', () => {
  const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;

  it('computes exact V-bit depth from boundary clearance radius and tip width', () => {
    // 60 deg included angle => half-angle = 30 deg => tan(30 deg) = 0.577350269
    // r = 3.0 mm, tipDiameter = 0.1 mm (r_tip = 0.05 mm)
    // z = -(3.0 - 0.05) / tan(30 deg) = -2.95 / 0.577350269 = -5.10955 mm
    const z = computeVCarveDepthMm(3.0, 60, 0.1, 10.0);
    expect(z).toBeCloseTo(-5.1095, 3);
  });

  it('clamps V-carve depth at maxCutDepthMm for wide strokes', () => {
    // Wide radius (r = 12 mm) would exceed 4.0 mm maxCutDepthMm
    const z = computeVCarveDepthMm(12.0, 60, 0.1, 4.0);
    expect(z).toBeCloseTo(-4.0, 4);
  });

  it('tapers Z smoothly up toward 0 at sharp acute corners', () => {
    const triangleJob: JobConfig = {
      stockWidthMm: 80,
      stockHeightMm: 80,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 6.0,
      tool: vbit60,
      mode: 'vcarve',
      contours: [
        {
          id: 'sharp-triangle',
          closed: true,
          points: [
            { x: 40, y: 70 },
            { x: 65, y: 20 },
            { x: 15, y: 20 },
          ],
        },
      ],
    };

    const result = computeJob(triangleJob);
    const feedSegments = result.segments.filter((s) => s.type === MOVE_FEED);
    expect(feedSegments.length).toBeGreaterThan(6);

    const zs = feedSegments.flatMap((s) => [s.z1, s.z2]);
    // Must reach deeper interior cuts while also tapering near corners (closer to Z=0)
    expect(Math.min(...zs)).toBeLessThan(-1.5);
    expect(Math.max(...zs)).toBeGreaterThan(-0.6);
  });
});

describe('2D Pocketing, Ramped Entries & Multi-Tool Rest Machining (pocket.ts)', () => {
  const quarterInchMill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
  const sixteenthInchMill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-1.5875')!;

  // L-shaped pocket with tight 3mm inner corridor where 6.35mm bit cannot fit
  const lPocketJob: JobConfig = {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5.0,
    maxCutDepthMm: 3.0,
    tool: sixteenthInchMill,
    mode: 'pocket',
    contours: [
      {
        id: 'l-pocket',
        closed: true,
        points: [
          { x: 10, y: 10 },
          { x: 70, y: 10 },
          { x: 70, y: 40 },
          { x: 13.2, y: 40 }, // Leaves a 3.2 mm narrow vertical leg on the left
          { x: 13.2, y: 80 },
          { x: 10, y: 80 },
        ],
      },
    ],
  };

  it('uses sloped ramp entries instead of pure vertical plunges', () => {
    const segs = solvePocket(lPocketJob);
    const rampedMoves = segs.filter(
      (s) =>
        s.type === MOVE_FEED &&
        s.z2 < s.z1 &&
        Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.5
    );
    expect(rampedMoves.length).toBeGreaterThan(0);
  });

  it('generates significantly fewer cut moves when rest-machining after a 1/4" clearance pass', () => {
    const fullDetailPocket = solvePocket(lPocketJob);
    const restOnlyPocket = solvePocket(lPocketJob, quarterInchMill);

    const fullFeedLen = fullDetailPocket
      .filter((s) => s.type === MOVE_FEED)
      .reduce((acc, s) => acc + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0);

    const restFeedLen = restOnlyPocket
      .filter((s) => s.type === MOVE_FEED)
      .reduce((acc, s) => acc + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0);

    // Rest machining skips the wide 60x30mm lower basin already cleared by the 6.35mm end mill
    expect(restFeedLen).toBeGreaterThan(10);
    expect(restFeedLen).toBeLessThan(fullFeedLen * 0.45);
  });

  it('never executes lateral rapids below safeZMm', () => {
    const result = computeJob(lPocketJob);
    for (const seg of result.segments) {
      const isLateral = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) > 1e-4;
      if (seg.type === MOVE_RAPID && isLateral) {
        expect(seg.z1).toBeGreaterThanOrEqual(lPocketJob.safeZMm - 1e-4);
        expect(seg.z2).toBeGreaterThanOrEqual(lPocketJob.safeZMm - 1e-4);
      }
    }
  });

  it('respects interior islands during 2D pocketing via FillRule.EvenOdd', () => {
    const islandPocketJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 2.0,
      tool: sixteenthInchMill,
      mode: 'pocket',
      contours: [
        {
          id: 'outer-ccw',
          closed: true,
          points: [
            { x: 10, y: 10 },
            { x: 90, y: 10 },
            { x: 90, y: 90 },
            { x: 10, y: 90 },
          ],
        },
        {
          id: 'island-cw',
          closed: true,
          points: [
            { x: 35, y: 35 },
            { x: 35, y: 65 },
            { x: 65, y: 65 },
            { x: 65, y: 35 },
          ],
        },
      ],
    };

    const segs = solvePocket(islandPocketJob);
    expect(segs.length).toBeGreaterThan(20);
    // Tool radius is ~0.794mm, so no tool center may enter [35, 65] x [35, 65]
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

  it('lifts Z across evenly spaced holding tabs on the final profile cutout pass', () => {
    const profileJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 10,
      safeZMm: 5.0,
      maxCutDepthMm: 6.0,
      tool: quarterInchMill,
      mode: 'profile',
      profileTabs: {
        tabWidthMm: 8.0,
        tabHeightMm: 2.0,
        tabCount: 4,
      },
      contours: [
        {
          id: 'part-outline',
          closed: true,
          points: [
            { x: 20, y: 20 },
            { x: 80, y: 20 },
            { x: 80, y: 80 },
            { x: 20, y: 80 },
          ],
        },
      ],
    };

    const result = computeJob(profileJob);
    const finalPassSegs = result.segments.filter(
      (s) => s.type === MOVE_FEED && (s.z1 < -5.0 || s.z2 < -5.0)
    );
    expect(finalPassSegs.length).toBeGreaterThan(0);

    // Tab top Z = -6.0 + 2.0 = -4.0 mm; must lift from -6.0 up to -4.0 at least 4 times
    const tabLiftSegments = result.segments.filter(
      (s) => s.type === MOVE_FEED && Math.abs(s.z1 - -4.0) < 0.05 && Math.abs(s.z2 - -4.0) < 0.05
    );
    expect(tabLiftSegments.length).toBeGreaterThanOrEqual(4);

    // Verify GRBL dialect hygiene and depth safety
    expect(result.gcode).toContain('G21 ; Millimeters');
    expect(result.gcode).toContain('M5 ; Spindle stop');
    expect(result.gcode.trim().endsWith('M2 ; Program end')).toBe(true);
    for (const s of result.segments) {
      expect(s.z1).toBeGreaterThanOrEqual(-profileJob.maxCutDepthMm - 0.001);
      expect(s.z2).toBeGreaterThanOrEqual(-profileJob.maxCutDepthMm - 0.001);
    }
  });
});
