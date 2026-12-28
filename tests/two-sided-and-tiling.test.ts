import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { parseProjectFromJson, serializeProjectToJson } from '../src/cam/project';
import {
  clipSegmentsToTileBox,
  computeAlignmentPinPositions,
  computeTileGrid,
  generateAlignmentPinSegments,
  mirrorContoursForBackSide,
} from '../src/cam/tiling';
import {
  Contour2D,
  JobConfig,
  MOVE_ARC,
  MOVE_FEED,
  ToolpathSegment,
  TwoSidedFlipParams,
} from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function assertGrblTileSafe(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode
    .split('\n')
    .map((l) => l.replace(/;.*$/, '').trim())
    .filter((l) => l.length > 0 && !l.startsWith('('));

  expect(lines).toContain('G21');
  expect(lines).toContain('G90');
  expect(lines).toContain('G17');
  expect(lines.some((l) => l === 'M5' || l.startsWith('M5 '))).toBe(true);
  expect(lines[lines.length - 1]).toBe('M2');
  expect(gcode).not.toMatch(/\bG64\b/);

  let curZ = safeZMm;
  let minZ = 0;

  for (const line of lines) {
    const zMatch = line.match(/Z(-?\d+(?:\.\d+)?)/);
    const hasXY = /[XY]-?\d/.test(line);

    if (line.startsWith('G0 ')) {
      if (hasXY) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 0.001);
      }
      if (zMatch) {
        const nz = parseFloat(zMatch[1]);
        expect(nz).toBeGreaterThan(0);
        curZ = nz;
      }
    } else if (/^G[123]\s/.test(line) && zMatch) {
      curZ = parseFloat(zMatch[1]);
      if (curZ < minZ) minZ = curZ;
    }
  }

  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.002);
}

describe('Two-Sided Job Flip & Alignment Dowel Pins (#2)', () => {
  const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
  const sixteenthEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-1.5875')!;
  const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;

  it('computes strictly mirror-symmetric alignment pin sets for 2, 3, and 4 pins across X and Y flip axes', () => {
    const W = 200;
    const H = 120;

    for (const flipAxis of ['x', 'y'] as const) {
      for (const pinCount of [2, 3, 4] as const) {
        const pins = computeAlignmentPinPositions(W, H, {
          enabled: true,
          flipAxis,
          activeSide: 'top',
          includeAlignmentPins: true,
          pinCount,
          pinDiameterMm: 6.35,
          pinDepthMm: 10,
          pinInsetMm: 12,
        });

        expect(pins).toHaveLength(pinCount);

        // Every pin reflected across the flip axis must land exactly on a pin in the same set
        for (const p of pins) {
          const reflected =
            flipAxis === 'x' ? { x: W - p.x, y: p.y } : { x: p.x, y: H - p.y };
          const hasMatch = pins.some(
            (q) => Math.hypot(q.x - reflected.x, q.y - reflected.y) < 1e-6
          );
          expect(hasMatch).toBe(true);
        }
      }
    }
  });

  it('peck-drills exact bit-size dowels and helically bores oversized dowels with GRBL safety', () => {
    const baseFlip: TwoSidedFlipParams = {
      enabled: true,
      flipAxis: 'x',
      activeSide: 'top',
      includeAlignmentPins: true,
      pinCount: 3,
      pinDiameterMm: 6.35,
      pinDepthMm: 10.0,
      pinInsetMm: 12.0,
    };

    // Exact 6.35 mm bit for 6.35 mm dowel -> peck drilling (MOVE_FEED vertical strokes, no arcs)
    const peckSegs = generateAlignmentPinSegments(
      { stockWidthMm: 200, stockHeightMm: 120, safeZMm: 5 },
      baseFlip,
      quarterEndmill
    );
    expect(peckSegs.some((s) => s.type === MOVE_FEED && Math.abs(s.z2 - -10) < 0.01)).toBe(true);
    expect(peckSegs.some((s) => s.type === MOVE_ARC)).toBe(false);

    // 1/16" (1.5875 mm) bit for 6.35 mm dowel -> helical G2 circular bore arcs
    const helicalSegs = generateAlignmentPinSegments(
      { stockWidthMm: 200, stockHeightMm: 120, safeZMm: 5 },
      baseFlip,
      sixteenthEndmill
    );
    const arcs = helicalSegs.filter((s) => s.type === MOVE_ARC);
    expect(arcs.length).toBeGreaterThanOrEqual(18);
    expect(Math.min(...arcs.map((a) => a.z2))).toBeCloseTo(-10.0, 3);
  });

  it('mirrors contours on bottom side and emits a dedicated GRBL-safe dowel pin step file', () => {
    const offCenterBox: Contour2D = {
      id: 'off-center',
      closed: true,
      points: [
        { x: 20, y: 30 },
        { x: 50, y: 30 },
        { x: 50, y: 60 },
        { x: 20, y: 60 },
      ],
    };

    const mirrored = mirrorContoursForBackSide([offCenterBox], 200, 120, 'x');
    const xs = mirrored[0].points.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(150, 4);
    expect(Math.max(...xs)).toBeCloseTo(180, 4);

    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 200,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      origin: 'center',
      twoSidedFlip: {
        enabled: true,
        flipAxis: 'x',
        activeSide: 'bottom',
        includeAlignmentPins: true,
        pinCount: 3,
        pinDiameterMm: 6.35,
        pinDepthMm: 10,
        pinInsetMm: 12,
      },
      contours: [offCenterBox],
    };

    const res = computeJob(job, 'Flip Sign');
    expect(res.stepFiles).toBeDefined();
    expect(res.stepFiles!.length).toBeGreaterThanOrEqual(2);
    expect(res.stepFiles![0].stepId).toBe('two-sided-alignment-pins');
    expect(res.stepFiles![0].filename).toMatch(/^01-flip-sign-alignment-dowel-pins-/);

    assertGrblTileSafe(res.stepFiles![0].gcode, 5, 10);
    for (const sf of res.stepFiles!.slice(1)) {
      assertGrblTileSafe(sf.gcode, 5, 4);
    }
  });
});

describe('XY Job Tiling for Oversized Stock (#2)', () => {
  const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;

  it('clips 3D sloped segments across tile boundaries with exact linear Z interpolation', () => {
    const tiles = computeTileGrid(600, 200, {
      enabled: true,
      tileWidthMm: 300,
      tileHeightMm: 300,
      overlapMm: 10,
      originMode: 'per_tile',
    });
    expect(tiles).toHaveLength(2);
    expect(tiles[0].label).toBe('R1C1');
    expect(tiles[1].label).toBe('R1C2');
    // Half-overlap = 5 mm across X=300 seam
    expect(tiles[0].maxX).toBe(305);
    expect(tiles[1].minX).toBe(295);

    // Single sloped 3D cut from (0, 100, 0) to (600, 100, -6.0)
    const slopedSeg: ToolpathSegment = {
      type: MOVE_FEED,
      x1: 0,
      y1: 100,
      z1: 0,
      x2: 600,
      y2: 100,
      z2: -6.0,
      feedRate: 1200,
    };

    const t1 = clipSegmentsToTileBox([slopedSeg], tiles[0], true);
    const t2 = clipSegmentsToTileBox([slopedSeg], tiles[1], true);

    expect(t1).toHaveLength(1);
    expect(t1[0].x1).toBeCloseTo(0, 4);
    expect(t1[0].x2).toBeCloseTo(305, 4);
    expect(t1[0].z2).toBeCloseTo(-3.05, 4);

    // Tile 2 shifted by originXMm = 300 -> clipped X in [295, 600] maps to [-5, 300]
    expect(t2).toHaveLength(1);
    expect(t2[0].x1).toBeCloseTo(-5, 4);
    expect(t2[0].x2).toBeCloseTo(300, 4);
    expect(t2[0].z1).toBeCloseTo(-2.95, 4);
    expect(t2[0].z2).toBeCloseTo(-6.0, 4);
  });

  it('splits an oversized 700x200 mm board into numbered GRBL-safe per-tile .nc files', () => {
    const longPlaque: Contour2D = {
      id: 'long-plaque',
      closed: true,
      points: [
        { x: 20, y: 25 },
        { x: 680, y: 25 },
        { x: 680, y: 175 },
        { x: 20, y: 175 },
      ],
    };

    const job: JobConfig = {
      mode: 'profile',
      stockWidthMm: 700,
      stockHeightMm: 200,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      tool: quarterEndmill,
      origin: 'bottom_left',
      tiling: {
        enabled: true,
        tileWidthMm: 300,
        tileHeightMm: 300,
        overlapMm: 6,
        originMode: 'per_tile',
      },
      contours: [longPlaque],
    };

    const res = computeJob(job, 'Long Sign');
    expect(res.stepFiles).toBeDefined();
    // 700 / 300 -> 3 X-tiles (R1C1, R1C2, R1C3)
    expect(res.stepFiles!).toHaveLength(3);
    expect(res.stepFiles![0].filename).toMatch(/^01-long-sign-r1c1-/);
    expect(res.stepFiles![1].filename).toMatch(/^02-long-sign-r1c2-/);
    expect(res.stepFiles![2].filename).toMatch(/^03-long-sign-r1c3-/);

    for (const tileFile of res.stepFiles!) {
      expect(tileFile.gcode).toContain('; Tile R1C');
      assertGrblTileSafe(tileFile.gcode, job.safeZMm, job.maxCutDepthMm);
      // Every per-tile shifted cutting move must stay within a single 300mm bed (+ overlap + tool radius)
      for (const s of tileFile.segments) {
        if (s.type === MOVE_FEED) {
          expect(Math.min(s.x1, s.x2)).toBeGreaterThanOrEqual(-12);
          expect(Math.max(s.x1, s.x2)).toBeLessThanOrEqual(312);
        }
      }
    }
  });

  it('persists twoSidedFlip and tiling through .ocf JSON serialization with backwards-compatible fallback', () => {
    useProjectStore.getState().resetProject();
    useProjectStore.getState().setJob((prev) => ({
      ...prev,
      twoSidedFlip: {
        enabled: true,
        flipAxis: 'y',
        activeSide: 'bottom',
        includeAlignmentPins: true,
        pinCount: 4,
        pinDiameterMm: 8.0,
        pinDepthMm: 12.0,
        pinInsetMm: 15.0,
      },
      tiling: {
        enabled: true,
        tileWidthMm: 320,
        tileHeightMm: 280,
        overlapMm: 6.5,
        originMode: 'stock',
      },
    }));

    const json = serializeProjectToJson(useProjectStore.getState().getProjectSnapshot());
    const restored = parseProjectFromJson(json);

    expect(restored.job.twoSidedFlip).toEqual({
      enabled: true,
      flipAxis: 'y',
      activeSide: 'bottom',
      includeAlignmentPins: true,
      pinCount: 4,
      pinDiameterMm: 8.0,
      pinDepthMm: 12.0,
      pinInsetMm: 15.0,
    });
    expect(restored.job.tiling).toEqual({
      enabled: true,
      tileWidthMm: 320,
      tileHeightMm: 280,
      overlapMm: 6.5,
      originMode: 'stock',
    });

    // Legacy .ocf payload without twoSidedFlip / tiling loads cleanly without throwing
    const legacyObj = JSON.parse(json);
    delete legacyObj.job.twoSidedFlip;
    delete legacyObj.job.tiling;
    const legacyRestored = parseProjectFromJson(JSON.stringify(legacyObj));
    expect(legacyRestored.job.twoSidedFlip).toBeUndefined();
    expect(legacyRestored.job.tiling).toBeUndefined();

    useProjectStore.getState().resetProject();
  });
});
