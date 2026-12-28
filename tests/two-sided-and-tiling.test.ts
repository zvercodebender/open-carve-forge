import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { parseProjectFromJson, serializeProjectToJson } from '../src/cam/project';
import {
  clipLinearSegmentToBox,
  clipSegmentsToTileBox,
  computeAlignmentPinPositions,
  computeTileGrid,
  generateAlignmentPinSegments,
  mirrorContoursForBackSide,
  mirrorJobForBackSide,
  orientJobForTwoSidedFlip,
} from '../src/cam/tiling';
import {
  Contour2D,
  HeightmapGrid,
  JobConfig,
  MOVE_ARC,
  MOVE_FEED,
  MOVE_RAPID,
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

  it('orientJobForTwoSidedFlip handles disabled/top/bottom states, open strokes, manual tabs, and heightmaps across X and Y', () => {
    const closedRect: Contour2D = {
      id: 'rect',
      closed: true,
      points: [
        { x: 10, y: 20 },
        { x: 40, y: 20 },
        { x: 40, y: 50 },
        { x: 10, y: 50 },
      ],
    };
    const openStroke: Contour2D = {
      id: 'cxf-stroke',
      closed: false,
      points: [
        { x: 15, y: 25 },
        { x: 35, y: 45 },
      ],
    };
    const hm: HeightmapGrid = {
      width: 2,
      height: 2,
      pixelSizeMm: 10,
      minZMm: -5,
      maxZMm: 0,
      // Row 0: [0.1, 0.2], Row 1: [0.3, 0.4]
      data: new Float32Array([0.1, 0.2, 0.3, 0.4]),
    };

    const baseJob: JobConfig = {
      mode: 'profile',
      stockWidthMm: 200,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      tool: quarterEndmill,
      contours: [closedRect, openStroke],
      profileTabs: {
        tabWidthMm: 8,
        tabHeightMm: 2,
        tabCount: 0,
        manualTabs: [{ id: 't1', x: 25, y: 20 }],
      },
      operations: [
        {
          id: 'op-1',
          name: 'Cutout',
          mode: 'profile',
          tool: quarterEndmill,
          profileTabs: {
            tabWidthMm: 8,
            tabHeightMm: 2,
            tabCount: 0,
            manualTabs: [{ id: 'op-t1', x: 40, y: 35 }],
          },
        },
      ],
      heightmap: hm,
    };

    // 1. Disabled flip with activeSide='bottom' must leave job untouched and emit no pin step
    const disabledJob: JobConfig = {
      ...baseJob,
      twoSidedFlip: {
        enabled: false,
        flipAxis: 'x',
        activeSide: 'bottom',
        includeAlignmentPins: true,
        pinCount: 3,
        pinDiameterMm: 6.35,
        pinDepthMm: 10,
        pinInsetMm: 12,
      },
    };
    expect(orientJobForTwoSidedFlip(disabledJob)).toBe(disabledJob);
    const disabledRes = computeJob({ ...disabledJob, operations: undefined, heightmap: undefined });
    expect(disabledRes.stepFiles).toBeUndefined();

    // 2. Enabled flip with activeSide='top' must NOT mirror geometry
    const topJob: JobConfig = {
      ...baseJob,
      twoSidedFlip: { ...disabledJob.twoSidedFlip!, enabled: true, activeSide: 'top' },
    };
    expect(orientJobForTwoSidedFlip(topJob)).toBe(topJob);

    // 3. Enabled flip with activeSide='bottom' across X mirrors contours, manual tabs, op tabs, and heightmap columns
    const bottomX = orientJobForTwoSidedFlip({
      ...baseJob,
      twoSidedFlip: { ...disabledJob.twoSidedFlip!, enabled: true, flipAxis: 'x', activeSide: 'bottom' },
    });
    // Closed contour points mirrored across X=100 & winding reversed
    expect(bottomX.contours[0].points[0]).toEqual({ x: 190, y: 50 });
    expect(bottomX.contours[0].points[3]).toEqual({ x: 190, y: 20 });
    // Open stroke preserves start -> end direction
    expect(bottomX.contours[1].points).toEqual([
      { x: 185, y: 25 },
      { x: 165, y: 45 },
    ]);
    expect(bottomX.profileTabs!.manualTabs![0]).toMatchObject({ x: 175, y: 20 });
    expect(bottomX.operations![0].profileTabs!.manualTabs![0]).toMatchObject({ x: 160, y: 35 });
    expect(Array.from(bottomX.heightmap!.data).map((v) => Number(v.toFixed(1)))).toEqual([
      0.2, 0.1, 0.4, 0.3,
    ]);

    // 4. Bottom flip across Y mirrors rows & Y coordinates
    const bottomY = orientJobForTwoSidedFlip({
      ...baseJob,
      twoSidedFlip: { ...disabledJob.twoSidedFlip!, enabled: true, flipAxis: 'y', activeSide: 'bottom' },
    });
    expect(bottomY.contours[1].points).toEqual([
      { x: 15, y: 95 },
      { x: 35, y: 75 },
    ]);
    expect(bottomY.profileTabs!.manualTabs![0]).toMatchObject({ x: 25, y: 100 });
    expect(bottomY.operations![0].profileTabs!.manualTabs![0]).toMatchObject({ x: 40, y: 85 });
    expect(Array.from(bottomY.heightmap!.data).map((v) => Number(v.toFixed(1)))).toEqual([
      0.3, 0.4, 0.1, 0.2,
    ]);

    // 5. Double-flip involution restores exact original geometry across both axes
    for (const axis of ['x', 'y'] as const) {
      const roundTrip = mirrorJobForBackSide(mirrorJobForBackSide(baseJob, axis), axis);
      expect(roundTrip.contours).toEqual(baseJob.contours);
      expect(roundTrip.profileTabs!.manualTabs).toEqual(baseJob.profileTabs!.manualTabs);
      expect(roundTrip.operations![0].profileTabs!.manualTabs).toEqual(
        baseJob.operations![0].profileTabs!.manualTabs
      );
      expect(Array.from(roundTrip.heightmap!.data)).toEqual(Array.from(baseJob.heightmap!.data));
    }

    // 6. Degenerate stock size returns empty / safe pins without crossing centerline
    expect(computeAlignmentPinPositions(0, 120, disabledJob.twoSidedFlip!)).toEqual([]);
    const tinyPins = computeAlignmentPinPositions(1.5, 1.5, {
      ...disabledJob.twoSidedFlip!,
      enabled: true,
      pinCount: 2,
    });
    expect(tinyPins[0].x).toBeLessThan(tinyPins[1].x);

    // 7. Non-positive / non-finite stock dimensions safely skip mirroring without NaN
    const badStockJob: JobConfig = {
      ...baseJob,
      stockWidthMm: Number.NaN,
      twoSidedFlip: { ...disabledJob.twoSidedFlip!, enabled: true, activeSide: 'bottom' },
    };
    expect(orientJobForTwoSidedFlip(badStockJob)).toBe(badStockJob);

    // 8. Mirroring a closed contour preserves exact signed area (climb/conventional winding direction)
    const signedArea = (pts: { x: number; y: number }[]) =>
      pts.reduce((acc, p, i) => {
        const next = pts[(i + 1) % pts.length];
        return acc + (p.x * next.y - next.x * p.y);
      }, 0) / 2;
    const origArea = signedArea(closedRect.points);
    expect(signedArea(bottomX.contours[0].points)).toBeCloseTo(origArea, 6);
    expect(signedArea(bottomY.contours[0].points)).toBeCloseTo(origArea, 6);
  });

  it('keeps alignment pins inside narrow asymmetric stock and aligns non-full-stock bottom-side reliefs across X and Y', () => {
    // Narrow 240 x 40 mm stock where pinInsetMm (2 mm) < pinRadius (4 mm) -> clamped safely inside stock
    for (const flipAxis of ['x', 'y'] as const) {
      const pins = computeAlignmentPinPositions(240, 40, {
        enabled: true,
        flipAxis,
        activeSide: 'top',
        includeAlignmentPins: true,
        pinCount: 4,
        pinDiameterMm: 8.0,
        pinDepthMm: 10,
        pinInsetMm: 2.0,
      });
      for (const p of pins) {
        expect(p.x).toBeGreaterThanOrEqual(4.0 - 1e-6);
        expect(p.x).toBeLessThanOrEqual(236.0 + 1e-6);
        expect(p.y).toBeGreaterThanOrEqual(4.0 - 1e-6);
        expect(p.y).toBeLessThanOrEqual(36.0 + 1e-6);
      }
    }

    // 80 x 60 mm asymmetric relief placed on a larger 200 x 120 mm board
    const hm: HeightmapGrid = {
      width: 5,
      height: 4,
      pixelSizeMm: 20, // physical footprint: 80 x 60 mm
      minZMm: -4,
      maxZMm: 0,
      // Asymmetric bright peak at col=0, row=0 (X=0, Y=0) -> Z=0; rest at Z=-4
      data: new Float32Array([
        1, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
      ]),
    };

    const baseReliefJob: JobConfig = {
      mode: 'relief',
      stockWidthMm: 200,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      tool: quarterEndmill,
      heightmap: hm,
      relief: { strategy: 'raster_x', includeRoughing: false, roughingAllowanceMm: 0.5 },
      contours: [],
    };

    const topRes = computeJob({
      ...baseReliefJob,
      twoSidedFlip: {
        enabled: true,
        flipAxis: 'x',
        activeSide: 'top',
        includeAlignmentPins: false,
        pinCount: 3,
        pinDiameterMm: 6.35,
        pinDepthMm: 10,
        pinInsetMm: 12,
      },
    });
    const topFeed = topRes.segments.filter((s) => s.type === MOVE_FEED);
    const topMaxX = Math.max(...topFeed.map((s) => Math.max(s.x1, s.x2)));
    const topMaxY = Math.max(...topFeed.map((s) => Math.max(s.y1, s.y2)));
    expect(Math.min(...topFeed.map((s) => Math.min(s.x1, s.x2)))).toBeCloseTo(0, 3);
    expect(topMaxX).toBeCloseTo(80, 3);

    // Bottom side with X-flip must occupy X in [120, 200] (= 200 - [0, 80])
    const bottomXRes = computeJob({
      ...baseReliefJob,
      twoSidedFlip: {
        enabled: true,
        flipAxis: 'x',
        activeSide: 'bottom',
        includeAlignmentPins: false,
        pinCount: 3,
        pinDiameterMm: 6.35,
        pinDepthMm: 10,
        pinInsetMm: 12,
      },
    });
    const bottomXFeed = bottomXRes.segments.filter((s) => s.type === MOVE_FEED);
    expect(Math.min(...bottomXFeed.map((s) => Math.min(s.x1, s.x2)))).toBeCloseTo(120, 3);
    expect(Math.max(...bottomXFeed.map((s) => Math.max(s.x1, s.x2)))).toBeCloseTo(200, 3);
    assertGrblTileSafe(bottomXRes.gcode, 5, 4);

    // Bottom side with Y-flip shifts relief footprint [0, 60] to [60, 120] (raster lines span [60, 60 + topMaxY])
    const bottomYRes = computeJob({
      ...baseReliefJob,
      twoSidedFlip: {
        enabled: true,
        flipAxis: 'y',
        activeSide: 'bottom',
        includeAlignmentPins: false,
        pinCount: 3,
        pinDiameterMm: 6.35,
        pinDepthMm: 10,
        pinInsetMm: 12,
      },
    });
    const bottomYFeed = bottomYRes.segments.filter((s) => s.type === MOVE_FEED);
    expect(Math.min(...bottomYFeed.map((s) => Math.min(s.y1, s.y2)))).toBeCloseTo(60, 3);
    expect(Math.max(...bottomYFeed.map((s) => Math.max(s.y1, s.y2)))).toBeCloseTo(60 + topMaxY, 3);
    assertGrblTileSafe(bottomYRes.gcode, 5, 4);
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

  it('handles Liang-Barsky 2x2 diagonal crossings, reversed segments, boundary/corner grazes, and non-finite inputs', () => {
    const tiles = computeTileGrid(600, 600, {
      enabled: true,
      tileWidthMm: 300,
      tileHeightMm: 300,
      overlapMm: 10,
      originMode: 'stock',
    });
    expect(tiles).toHaveLength(4); // R1C1, R1C2, R2C1, R2C2

    // Diagonal 3D ramp from (0, 0, 0) to (600, 600, -12) crosses the 2x2 seam junction
    const diagFwd: ToolpathSegment = {
      type: MOVE_FEED,
      x1: 0,
      y1: 0,
      z1: 0,
      x2: 600,
      y2: 600,
      z2: -12,
      feedRate: 1000,
    };
    const diagRev: ToolpathSegment = {
      type: MOVE_FEED,
      x1: 600,
      y1: 600,
      z1: -12,
      x2: 0,
      y2: 0,
      z2: 0,
      feedRate: 1000,
    };

    for (const seg of [diagFwd, diagRev]) {
      for (const tile of tiles) {
        const clipped = clipLinearSegmentToBox(seg, tile);
        if (tile.label === 'R1C1') {
          expect(clipped).not.toBeNull();
          expect(Math.min(clipped!.x1, clipped!.x2)).toBeCloseTo(0, 6);
          expect(Math.max(clipped!.x1, clipped!.x2)).toBeCloseTo(305, 6);
          expect(Math.min(clipped!.y1, clipped!.y2)).toBeCloseTo(0, 6);
          expect(Math.max(clipped!.y1, clipped!.y2)).toBeCloseTo(305, 6);
          // Z must interpolate linearly along x = y: z = -12 * (x / 600)
          expect(clipped!.z1).toBeCloseTo(-12 * (clipped!.x1 / 600), 6);
          expect(clipped!.z2).toBeCloseTo(-12 * (clipped!.x2 / 600), 6);
        } else if (tile.label === 'R2C2') {
          expect(clipped).not.toBeNull();
          expect(Math.min(clipped!.x1, clipped!.x2)).toBeCloseTo(295, 6);
          expect(Math.max(clipped!.x1, clipped!.x2)).toBeCloseTo(600, 6);
          expect(clipped!.z1).toBeCloseTo(-12 * (clipped!.x1 / 600), 6);
          expect(clipped!.z2).toBeCloseTo(-12 * (clipped!.x2 / 600), 6);
        } else {
          // Off-diagonal tiles overlap [295, 305] x [295, 305] only on the shared 10x10 mm corner seam
          expect(clipped).not.toBeNull();
          expect(Math.min(clipped!.x1, clipped!.x2)).toBeCloseTo(295, 6);
          expect(Math.max(clipped!.x1, clipped!.x2)).toBeCloseTo(305, 6);
          expect(Math.min(clipped!.y1, clipped!.y2)).toBeCloseTo(295, 6);
          expect(Math.max(clipped!.y1, clipped!.y2)).toBeCloseTo(305, 6);
          expect(clipped!.z1).toBeCloseTo(-12 * (clipped!.x1 / 600), 6);
          expect(clipped!.z2).toBeCloseTo(-12 * (clipped!.x2 / 600), 6);
        }
      }
    }

    const r1c1 = tiles[0]; // maxX = 305, maxY = 305

    // Axis-aligned segment lying strictly ON the X=305 boundary is kept & clipped to Y<=305
    const onBoundary = clipLinearSegmentToBox(
      { type: MOVE_FEED, x1: 305, y1: 100, z1: -2, x2: 305, y2: 400, z2: -5, feedRate: 800 },
      r1c1
    );
    expect(onBoundary).not.toBeNull();
    expect(onBoundary!.x1).toBe(305);
    expect(onBoundary!.x2).toBe(305);
    expect(onBoundary!.y1).toBe(100);
    expect(onBoundary!.y2).toBe(305);
    expect(onBoundary!.z2).toBeCloseTo(-2 + (-3 * 205) / 300, 6);

    // Parallel segment strictly outside X=305 (at X=305.01) is rejected
    expect(
      clipLinearSegmentToBox(
        { type: MOVE_FEED, x1: 305.01, y1: 100, z1: -2, x2: 305.01, y2: 200, z2: -2, feedRate: 800 },
        r1c1
      )
    ).toBeNull();

    // Diagonal merely grazing corner (305, 305) at a single point is rejected (zero-length)
    expect(
      clipLinearSegmentToBox(
        { type: MOVE_FEED, x1: 0, y1: 610, z1: -2, x2: 610, y2: 0, z2: -2, feedRate: 800 },
        r1c1
      )
    ).toBeNull();

    // Zero-length & non-finite segments are rejected cleanly
    expect(
      clipLinearSegmentToBox(
        { type: MOVE_FEED, x1: 100, y1: 100, z1: -2, x2: 100, y2: 100, z2: -2, feedRate: 800 },
        r1c1
      )
    ).toBeNull();
    expect(
      clipLinearSegmentToBox(
        { type: MOVE_FEED, x1: Number.NaN, y1: 100, z1: -2, x2: 120, y2: 100, z2: -2, feedRate: 800 },
        r1c1
      )
    ).toBeNull();
  });

  it('clips MOVE_ARC segments straddling a tile seam cleanly while keeping interior arcs intact', () => {
    const tiles = computeTileGrid(600, 200, {
      enabled: true,
      tileWidthMm: 300,
      tileHeightMm: 300,
      overlapMm: 0,
      originMode: 'stock',
    });

    const interiorArc: ToolpathSegment = {
      type: MOVE_ARC,
      x1: 120,
      y1: 100,
      z1: -3,
      x2: 80,
      y2: 100,
      z2: -3,
      cx: 100,
      cy: 100,
      clockwise: true,
      feedRate: 1000,
    };
    const straddlingArc: ToolpathSegment = {
      type: MOVE_ARC,
      x1: 320,
      y1: 100,
      z1: -3,
      x2: 280,
      y2: 100,
      z2: -3,
      cx: 300,
      cy: 100,
      clockwise: true,
      feedRate: 1000,
    };

    const t1 = clipSegmentsToTileBox([interiorArc, straddlingArc], tiles[0], false);
    const t2 = clipSegmentsToTileBox([interiorArc, straddlingArc], tiles[1], false);

    // Interior arc stays MOVE_ARC in tile 1 and does not appear in tile 2
    expect(t1.filter((s) => s.type === MOVE_ARC)).toHaveLength(1);
    expect(t2.filter((s) => s.type === MOVE_ARC)).toHaveLength(0);

    // Straddling arc tessellates into MOVE_FEED chords strictly within each tile's X bounds
    const t1Chords = t1.filter((s) => s.type === MOVE_FEED);
    const t2Chords = t2.filter((s) => s.type === MOVE_FEED);
    expect(t1Chords.length).toBeGreaterThan(3);
    expect(t2Chords.length).toBeGreaterThan(3);
    for (const c of t1Chords) {
      expect(Math.max(c.x1, c.x2)).toBeLessThanOrEqual(300 + 1e-6);
      expect(c.z1).toBeCloseTo(-3, 4);
      expect(c.z2).toBeCloseTo(-3, 4);
    }
    for (const c of t2Chords) {
      expect(Math.min(c.x1, c.x2)).toBeGreaterThanOrEqual(300 - 1e-6);
      expect(c.z1).toBeCloseTo(-3, 4);
      expect(c.z2).toBeCloseTo(-3, 4);
    }
  });

  it('preserves peck-drilled alignment dowel pins when combining Two-Sided Flip and XY Job Tiling', () => {
    const longPlaque: Contour2D = {
      id: 'long-two-sided',
      closed: true,
      points: [
        { x: 30, y: 30 },
        { x: 570, y: 30 },
        { x: 570, y: 170 },
        { x: 30, y: 170 },
      ],
    };

    const job: JobConfig = {
      mode: 'profile',
      stockWidthMm: 600,
      stockHeightMm: 200,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      tool: quarterEndmill,
      origin: 'bottom_left',
      twoSidedFlip: {
        enabled: true,
        flipAxis: 'x',
        activeSide: 'bottom',
        includeAlignmentPins: true,
        pinCount: 3,
        pinDiameterMm: 6.35, // matches quarterEndmill -> peck-drilling
        pinDepthMm: 10,
        pinInsetMm: 12,
      },
      tiling: {
        enabled: true,
        tileWidthMm: 300,
        tileHeightMm: 300,
        overlapMm: 6,
        originMode: 'per_tile',
      },
      contours: [longPlaque],
    };

    const res = computeJob(job, 'Tiled Flip');
    expect(res.stepFiles).toBeDefined();

    // Both tiles should include a dedicated Alignment Dowel Pins step file (pins at X=12, 300, 588)
    const pinTileFiles = res.stepFiles!.filter((sf) =>
      sf.stepId.startsWith('two-sided-alignment-pins-')
    );
    expect(pinTileFiles).toHaveLength(2);

    for (const pinFile of pinTileFiles) {
      const deepestZ = Math.min(
        ...pinFile.segments.filter((s) => s.type === MOVE_FEED).map((s) => Math.min(s.z1, s.z2))
      );
      expect(deepestZ).toBeCloseTo(-10, 3);
      assertGrblTileSafe(pinFile.gcode, 5, 10);
    }

    // Confirm synthetic approach plunges (Z > 0 -> cut Z followed by lateral move) are still stripped
    const syntheticSegments: ToolpathSegment[] = [
      { type: MOVE_RAPID, x1: 0, y1: 0, z1: 5, x2: 50, y2: 50, z2: 5, feedRate: 3000 },
      { type: MOVE_FEED, x1: 50, y1: 50, z1: 0.5, x2: 50, y2: 50, z2: -2, feedRate: 300 },
      { type: MOVE_FEED, x1: 50, y1: 50, z1: -2, x2: 150, y2: 50, z2: -2, feedRate: 1000 },
    ];
    const singleTile = computeTileGrid(600, 200, job.tiling!)[0];
    const clipped = clipSegmentsToTileBox(syntheticSegments, singleTile, false);
    expect(clipped).toHaveLength(1);
    expect(clipped[0].x1).toBe(50);
    expect(clipped[0].x2).toBe(150);
  });

  it('handles non-divisible stock dimensions, partial remainder tile spans, overlapping contours, and seam Z-stepdowns', () => {
    // 1. Non-divisible 650 x 450 mm stock on 300 x 300 mm tiles -> 3x2 grid with partial final column/row spans
    const tiles = computeTileGrid(650, 450, {
      enabled: true,
      tileWidthMm: 300,
      tileHeightMm: 300,
      overlapMm: 10,
      originMode: 'per_tile',
    });
    expect(tiles).toHaveLength(6);
    const r1c3 = tiles.find((t) => t.label === 'R1C3')!;
    const r2c3 = tiles.find((t) => t.label === 'R2C3')!;
    expect(r1c3.tileSpanXMm).toBeCloseTo(50, 4);
    expect(r1c3.tileSpanYMm).toBeCloseTo(300, 4);
    expect(r2c3.tileSpanXMm).toBeCloseTo(50, 4);
    expect(r2c3.tileSpanYMm).toBeCloseTo(150, 4);

    // Floating-point noise (600.0000001 mm) must NOT create a spurious 3rd sliver column
    const exactTiles = computeTileGrid(600.0000001, 300, {
      enabled: true,
      tileWidthMm: 300,
      tileHeightMm: 300,
      overlapMm: 6,
      originMode: 'per_tile',
    });
    expect(exactTiles).toHaveLength(2);

    // 2. Two overlapping multi-pass contours crossing both X=300 and X=600 seams on non-divisible 650 x 200 stock
    const rectA: Contour2D = {
      id: 'overlap-a',
      closed: true,
      points: [
        { x: 240, y: 30 },
        { x: 630, y: 30 },
        { x: 630, y: 120 },
        { x: 240, y: 120 },
      ],
    };
    const rectB: Contour2D = {
      id: 'overlap-b',
      closed: true,
      points: [
        { x: 270, y: 70 },
        { x: 380, y: 70 },
        { x: 380, y: 170 },
        { x: 270, y: 170 },
      ],
    };

    const job: JobConfig = {
      mode: 'profile',
      stockWidthMm: 650,
      stockHeightMm: 200,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 6, // multi-pass (2+ passes with 1/4" endmill)
      tool: quarterEndmill,
      origin: 'bottom_left',
      tiling: {
        enabled: true,
        tileWidthMm: 300,
        tileHeightMm: 300,
        overlapMm: 10,
        originMode: 'per_tile',
      },
      contours: [rectA, rectB],
    };

    const res = computeJob(job, 'Overlap NonDiv');
    expect(res.stepFiles).toBeDefined();
    expect(res.stepFiles!).toHaveLength(3);
    // Partial last column R1C3 header includes remainder span annotation
    expect(res.stepFiles![2].gcode).toContain('span 50.0x200.0mm');

    for (const tf of res.stepFiles!) {
      assertGrblTileSafe(tf.gcode, 5, 6);
    }

    // 3. Inter-pass vertical Z-stepdown on a tile boundary whose following lateral cut lies outside the tile
    // must be stripped rather than leaving an orphaned vertical hole on the seam, and NaN arcs must be skipped
    const seamSegments: ToolpathSegment[] = [
      { type: MOVE_FEED, x1: 250, y1: 100, z1: -2, x2: 305, y2: 100, z2: -2, feedRate: 1000 },
      // Inter-pass vertical step-down right on X=305 boundary, followed by lateral cut moving outside to X=350
      { type: MOVE_FEED, x1: 305, y1: 100, z1: -2, x2: 305, y2: 100, z2: -4, feedRate: 300 },
      { type: MOVE_FEED, x1: 305, y1: 100, z1: -4, x2: 350, y2: 100, z2: -4, feedRate: 1000 },
      // Malformed NaN arc
      {
        type: MOVE_ARC,
        x1: 100,
        y1: 100,
        z1: -2,
        x2: 120,
        y2: 100,
        z2: -2,
        cx: Number.NaN,
        cy: 100,
        clockwise: true,
        feedRate: 1000,
      },
    ];
    const t1 = tiles[0]; // maxX = 305
    const clippedSeam = clipSegmentsToTileBox(seamSegments, t1, false);
    expect(clippedSeam).toHaveLength(1);
    expect(clippedSeam[0]).toMatchObject({ x1: 250, x2: 305, z1: -2, z2: -2 });

    // 4. Large tile spans (4500 x 1800 mm stock, 2000 x 1000 mm tiles, max 40% overlap clamped to 400 mm)
    // verify exact Z interpolation on long 4500 mm cuts and zero triple-overlap between non-adjacent tiles
    const largeTiles = computeTileGrid(4500, 1800, {
      enabled: true,
      tileWidthMm: 2000,
      tileHeightMm: 1000,
      overlapMm: 999, // clamped to 40% of min(2000, 1000) = 400 mm -> halfOverlap = 200 mm
      originMode: 'per_tile',
    });
    expect(largeTiles).toHaveLength(6); // 3 cols x 2 rows
    const lr1c1 = largeTiles.find((t) => t.label === 'R1C1')!;
    const lr1c2 = largeTiles.find((t) => t.label === 'R1C2')!;
    const lr1c3 = largeTiles.find((t) => t.label === 'R1C3')!;
    expect(lr1c1.maxX).toBe(2200);
    expect(lr1c2.minX).toBe(1800);
    expect(lr1c2.maxX).toBe(4200);
    expect(lr1c3.minX).toBe(3800);
    // Non-adjacent tiles R1C1 and R1C3 never overlap
    expect(lr1c1.maxX).toBeLessThan(lr1c3.minX);

    const longCut: ToolpathSegment = {
      type: MOVE_FEED,
      x1: 0,
      y1: 500,
      z1: 0,
      x2: 4500,
      y2: 500,
      z2: -9.0,
      feedRate: 1500,
    };
    const c2 = clipLinearSegmentToBox(longCut, lr1c2)!;
    expect(c2.x1).toBeCloseTo(1800, 6);
    expect(c2.x2).toBeCloseTo(4200, 6);
    expect(c2.z1).toBeCloseTo(-9.0 * (1800 / 4500), 6);
    expect(c2.z2).toBeCloseTo(-9.0 * (4200 / 4500), 6);
  });
});
