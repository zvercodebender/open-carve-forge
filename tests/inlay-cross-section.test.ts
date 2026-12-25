import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { computeInlayCrossSection, computeInlayMetrics } from '../src/cam/solvers/inlay';
import { JobConfig } from '../src/cam/types';

function makeInlayJob(overrides?: Partial<JobConfig>): JobConfig {
  return {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5,
    maxCutDepthMm: 6,
    origin: 'center',
    tool: DEFAULT_TOOLS[0], // 60° V-Bit
    mode: 'inlay_female_pocket',
    inlay: {
      inlayDepthMm: 4.0,
      glueGapMm: 0.5,
      topAirGapMm: 1.0,
      mirrorAxis: 'x',
    },
    contours: [],
    ...overrides,
  };
}

describe('Prismatic Inlay Mating Cross-Section Geometry', () => {
  it('computes exact female cavity, flipped male plug, glue gap, and top air gap polygons for 60° V-bit', () => {
    const job = makeInlayJob();
    const metrics = computeInlayMetrics(job);
    const geom = computeInlayCrossSection(job, 16);

    expect(geom.bitAngleDeg).toBe(60);
    expect(geom.featureWidthMm).toBe(16);
    expect(geom.femaleDepthMm).toBeCloseTo(4.0, 5);
    expect(geom.mateDepthMm).toBeCloseTo(3.5, 5);
    expect(geom.malePlugDepthMm).toBeCloseTo(4.5, 5);
    expect(geom.effectiveGlueGapMm).toBeCloseTo(0.5, 5);
    expect(geom.effectiveTopAirGapMm).toBeCloseTo(1.0, 5);
    expect(geom.maleOutwardOffsetMm).toBeCloseTo(metrics.maleOutwardOffsetMm, 5);
    expect(geom.isVPointed).toBe(false);
    expect(geom.femaleDepthClamped).toBe(false);
    expect(geom.maleDepthClamped).toBe(false);
    expect(geom.bottomsOut).toBe(false);
    expect(geom.warnings).toHaveLength(0);

    // At Z = 0.0, male plug wall half-width matches female wall half-width (8.0 mm)
    const tan30 = Math.tan((30 * Math.PI) / 180);
    expect(geom.femaleFloorHalfWidthMm).toBeCloseTo(8 - 4.0 * tan30, 5);
    expect(geom.maleNoseHalfWidthMm).toBeCloseTo(8 - 3.5 * tan30, 5);
    expect(geom.maleShoulderHalfWidthMm).toBeCloseTo(8 + 1.0 * tan30, 5);

    // Trapezoidal polygons have 4 vertices each
    expect(geom.femaleCavityPolygon).toHaveLength(4);
    expect(geom.malePlugPolygon).toHaveLength(4);
    expect(geom.glueGapPolygon).toHaveLength(4);
  });

  it('detects narrow V-pointed strokes where V-walls meet before full inlay depth', () => {
    // 60° V-bit on a 3 mm wide stroke: vMeetDepth = 1.5 / tan(30°) = 2.598 mm < 4.0 mm
    const geom = computeInlayCrossSection(makeInlayJob(), 3.0);
    const expectedVMeet = 1.5 / Math.tan((30 * Math.PI) / 180);

    expect(geom.isVPointed).toBe(true);
    expect(geom.femaleDepthMm).toBeCloseTo(expectedVMeet, 4);
    expect(geom.femaleFloorHalfWidthMm).toBe(0);
    // Triangular V-cavity has 3 points
    expect(geom.femaleCavityPolygon).toHaveLength(3);
  });

  it('matches 30° V-bit steeper wall slope and narrower outward allowance', () => {
    const job30 = makeInlayJob({ tool: DEFAULT_TOOLS[1] }); // 30° V-Bit
    const geom60 = computeInlayCrossSection(makeInlayJob(), 16);
    const geom30 = computeInlayCrossSection(job30, 16);

    expect(geom30.bitAngleDeg).toBe(30);
    expect(geom30.maleOutwardOffsetMm).toBeLessThan(geom60.maleOutwardOffsetMm);
    expect(geom30.femaleFloorHalfWidthMm).toBeGreaterThan(geom60.femaleFloorHalfWidthMm);
  });

  it('surfaces safety warnings when Max Depth Clamp truncates female/male depth or gaps are zero', () => {
    const clampedJob = makeInlayJob({
      maxCutDepthMm: 3.5,
      inlay: {
        inlayDepthMm: 4.5,
        glueGapMm: 0,
        topAirGapMm: 0,
        mirrorAxis: 'x',
      },
    });
    const geom = computeInlayCrossSection(clampedJob, 16);

    expect(geom.femaleDepthClamped).toBe(true);
    expect(geom.maleDepthClamped).toBe(true);
    expect(geom.effectiveGlueGapMm).toBe(0);
    expect(geom.effectiveTopAirGapMm).toBe(0);
    expect(geom.glueGapPolygon).toHaveLength(0);
    expect(geom.warnings.length).toBeGreaterThanOrEqual(4);
    expect(geom.warnings.some((w) => /Female pocket/.test(w))).toBe(true);
    expect(geom.warnings.some((w) => /Male plug cut/.test(w))).toBe(true);
    expect(geom.warnings.some((w) => /Glue gap is 0/.test(w))).toBe(true);
    expect(geom.warnings.some((w) => /Top air gap is 0/.test(w))).toBe(true);
  });
});
