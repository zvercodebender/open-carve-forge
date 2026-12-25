import { describe, expect, it } from 'vitest';
import {
  generateHorizontalScanlines,
  generateVerticalScanlines,
} from '../src/cam/clearing';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { parseProjectFromJson, serializeProjectToJson } from '../src/cam/project';
import { solvePrismaticInlayTwoBit } from '../src/cam/solvers/inlay';
import { solveVCarveTwoBit } from '../src/cam/solvers/vcarve';
import { CleanupPassDirection, JobConfig, ToolpathSegment } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

const SCALE = 1000;

function rectPath(x1: number, y1: number, x2: number, y2: number) {
  return [
    { x: Math.round(x1 * SCALE), y: Math.round(y1 * SCALE) },
    { x: Math.round(x2 * SCALE), y: Math.round(y1 * SCALE) },
    { x: Math.round(x2 * SCALE), y: Math.round(y2 * SCALE) },
    { x: Math.round(x1 * SCALE), y: Math.round(y2 * SCALE) },
  ];
}

function makeWideVCarveJob(
  cleanupDirection: CleanupPassDirection,
  mode: 'vcarve' | 'inlay_female_pocket' | 'inlay_male_plug' = 'vcarve',
  withFlatBit = true
): JobConfig {
  return {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5,
    maxCutDepthMm: 3,
    origin: 'center',
    tool: DEFAULT_TOOLS[0], // 60° V-Bit
    clearanceTool: withFlatBit ? DEFAULT_TOOLS[3] : undefined, // 1/16" end mill
    mode,
    cleanupDirection,
    inlay: {
      inlayDepthMm: 2.5,
      glueGapMm: 0.5,
      topAirGapMm: 1.0,
      mirrorAxis: 'x',
    },
    contours: [
      {
        id: 'wide-square',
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
}

function countAxisAlignedSegments(segments: ToolpathSegment[]): {
  horizontal: number;
  vertical: number;
} {
  let horizontal = 0;
  let vertical = 0;
  for (const s of segments) {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dx > 1.0 && dy < 1e-4) horizontal++;
    if (dy > 1.0 && dx < 1e-4) vertical++;
  }
  return { horizontal, vertical };
}

describe('Cleanup Pass Direction Control (Concentric / X / Y / Crosshatch)', () => {
  it('clips horizontal and vertical serpentine scanlines strictly around interior islands/holes', () => {
    // 40x40 outer square [10..50] with a 12x12 hole [24..36] in the middle
    const regionWithHole = [rectPath(10, 10, 50, 50), rectPath(24, 24, 36, 36)];

    const hSpans = generateHorizontalScanlines(regionWithHole, 2.0, SCALE);
    const vSpans = generateVerticalScanlines(regionWithHole, 2.0, SCALE);

    expect(hSpans.length).toBeGreaterThan(20);
    expect(vSpans.length).toBeGreaterThan(20);

    // Every horizontal span cutting across y in (24, 36) must stay strictly outside x in (24, 36)
    for (const s of hSpans) {
      expect(Math.abs(s.y2 - s.y1)).toBeLessThan(1e-6);
      if (s.y1 > 24.01 && s.y1 < 35.99) {
        const minX = Math.min(s.x1, s.x2);
        const maxX = Math.max(s.x1, s.x2);
        expect(maxX <= 24.01 || minX >= 35.99).toBe(true);
      }
    }

    // Every vertical span cutting across x in (24, 36) must stay strictly outside y in (24, 36)
    for (const s of vSpans) {
      expect(Math.abs(s.x2 - s.x1)).toBeLessThan(1e-6);
      if (s.x1 > 24.01 && s.x1 < 35.99) {
        const minY = Math.min(s.y1, s.y2);
        const maxY = Math.max(s.y1, s.y2);
        expect(maxY <= 24.01 || minY >= 35.99).toBe(true);
      }
    }
  });

  it('generates distinct X, Y, and Crosshatch flat cleanup passes in V-Carve two-bit mode', () => {
    const resX = solveVCarveTwoBit(makeWideVCarveJob('linear_x', 'vcarve', true));
    const resY = solveVCarveTwoBit(makeWideVCarveJob('linear_y', 'vcarve', true));
    const resCross = solveVCarveTwoBit(makeWideVCarveJob('crosshatch', 'vcarve', true));

    const countsX = countAxisAlignedSegments(resX.clearanceSegments);
    const countsY = countAxisAlignedSegments(resY.clearanceSegments);
    const countsCross = countAxisAlignedSegments(resCross.clearanceSegments);

    // Linear X has far more horizontal scanlines than vertical perimeter edges
    expect(countsX.horizontal).toBeGreaterThan(countsX.vertical * 4);
    // Linear Y has far more vertical scanlines than horizontal perimeter edges
    expect(countsY.vertical).toBeGreaterThan(countsY.horizontal * 4);
    // Crosshatch combines both X and Y scanline passes
    expect(countsCross.horizontal).toBeGreaterThan(countsY.horizontal * 4);
    expect(countsCross.vertical).toBeGreaterThan(countsX.vertical * 4);
    expect(resCross.clearanceSegments.length).toBeGreaterThan(resX.clearanceSegments.length);
    expect(resCross.clearanceSegments.length).toBeGreaterThan(resY.clearanceSegments.length);
  });

  it('supports linear X, linear Y, and crosshatch cleanup in both Female Pocket and Male Plug inlays', () => {
    for (const mode of ['inlay_female_pocket', 'inlay_male_plug'] as const) {
      const resX = solvePrismaticInlayTwoBit(makeWideVCarveJob('linear_x', mode, true));
      const resY = solvePrismaticInlayTwoBit(makeWideVCarveJob('linear_y', mode, true));
      const resCross = solvePrismaticInlayTwoBit(makeWideVCarveJob('crosshatch', mode, true));

      expect(resX.clearanceSegments.length).toBeGreaterThan(10);
      expect(resY.clearanceSegments.length).toBeGreaterThan(10);
      expect(resCross.clearanceSegments.length).toBeGreaterThan(resX.clearanceSegments.length);

      // Verify end-to-end GRBL safety for crosshatch inlay output
      const full = computeJob(makeWideVCarveJob('crosshatch', mode, true));
      expect(full.gcode).toContain('G21');
      expect(full.gcode).toContain('G90');
      expect(full.gcode).toContain('M5');
      expect(full.gcode.trim().endsWith('M2 ; Program end')).toBe(true);
    }
  });

  it('persists cleanupDirection cleanly through .ocf JSON serialization', () => {
    useProjectStore.getState().resetProject();
    useProjectStore.getState().setJob((prev) => ({
      ...prev,
      cleanupDirection: 'crosshatch',
    }));

    const json = serializeProjectToJson(useProjectStore.getState().getProjectSnapshot());
    const restored = parseProjectFromJson(json);
    expect(restored.job.cleanupDirection).toBe('crosshatch');

    useProjectStore.getState().resetProject();
  });
});
