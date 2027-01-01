import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { simulateStockCarving } from '../src/cam/simulation';
import {
  computeInlayMetrics,
  solvePrismaticInlay,
  solvePrismaticInlayTwoBit,
} from '../src/cam/solvers/inlay';
import { Contour2D, JobConfig, MOVE_FEED, ToolpathSegment } from '../src/cam/types';

function assertGrblSafe(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode.trim().split('\n');
  expect(lines).toContain('G21 ; Millimeters');
  expect(lines).toContain('G90 ; Absolute positioning');
  expect(lines).toContain('G17 ; XY plane');
  expect(lines).toContain('M5 ; Spindle stop');
  expect(lines[lines.length - 1]).toBe('M2 ; Program end');
  expect(gcode).not.toMatch(/\bG64\b/);

  let curX = 0;
  let curY = 0;
  let curZ = safeZMm;

  for (const rawLine of lines) {
    const line = rawLine.split(';')[0].trim();
    if (!line || line.startsWith('(')) continue;
    const isG0 = /^G0\b/.test(line);
    const isG1 = /^G1\b/.test(line);
    if (!isG0 && !isG1) continue;

    const xMatch = line.match(/X(-?\d+(?:\.\d+)?)/);
    const yMatch = line.match(/Y(-?\d+(?:\.\d+)?)/);
    const zMatch = line.match(/Z(-?\d+(?:\.\d+)?)/);

    const nextX = xMatch ? Number.parseFloat(xMatch[1]) : curX;
    const nextY = yMatch ? Number.parseFloat(yMatch[1]) : curY;
    const nextZ = zMatch ? Number.parseFloat(zMatch[1]) : curZ;

    if (isG0 && Math.hypot(nextX - curX, nextY - curY) > 1e-4) {
      expect(curZ).toBeGreaterThanOrEqual(safeZMm - 1e-3);
    }
    expect(nextZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.001);

    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }
}

describe('True Medial-Axis Prismatic Inlay & Two-Bit Cleanup', () => {
  const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
  const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;

  const baseInlayJob: JobConfig = {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5.0,
    maxCutDepthMm: 6.0,
    tool: vbit60,
    mode: 'inlay_female_pocket',
    inlay: {
      inlayDepthMm: 4.0,
      glueGapMm: 0.5,
      topAirGapMm: 1.0,
      mirrorAxis: 'x',
      useMedialAxis: true,
    },
    contours: [],
  };

  it('carves thin strokes smoothly via medial-axis tapering instead of vanishing', () => {
    // 2.4 mm wide stroke: half-width = 1.2 mm < d_in(4.0) = 2.36 mm
    // Without medial-axis tapering, fixed-depth offset would collapse completely!
    const thinStroke: Contour2D = {
      id: 'thin-serif-bar',
      closed: true,
      points: [
        { x: 20, y: 20 },
        { x: 22.4, y: 20 },
        { x: 22.4, y: 70 },
        { x: 20, y: 70 },
      ],
    };

    const segs = solvePrismaticInlay({
      ...baseInlayJob,
      contours: [thinStroke],
    });

    expect(segs.length).toBeGreaterThan(10);
    const zs = segs.flatMap((s) => [s.z1, s.z2]);
    // Centerline radius is 1.2mm -> z = -(1.2 - 0.05) / tan(30 deg) = -1.992 mm
    expect(Math.min(...zs)).toBeCloseTo(-1.99, 1);
    // Corners taper smoothly up toward Z=0
    expect(Math.max(...zs)).toBeGreaterThan(-0.6);
  });

  it('tapers sharp corners cleanly on acute female pocket shapes', () => {
    const triangle: Contour2D = {
      id: 'acute-triangle',
      closed: true,
      points: [
        { x: 50, y: 85 },
        { x: 80, y: 15 },
        { x: 20, y: 15 },
      ],
    };

    const segs = solvePrismaticInlay({
      ...baseInlayJob,
      contours: [triangle],
    });

    const zs = segs.flatMap((s) => [s.z1, s.z2]);
    // Deep interior reaches -inlayDepthMm (-4.0mm)
    expect(Math.min(...zs)).toBeCloseTo(-4.0, 3);
    // Acute apex ramps smoothly toward Z=0
    expect(Math.max(...zs)).toBeGreaterThan(-0.6);
  });

  it('supports rectangular box and circular relief borders around the mirrored male plug', () => {
    const diamond: Contour2D = {
      id: 'diamond',
      closed: true,
      points: [
        { x: 50, y: 70 },
        { x: 65, y: 50 },
        { x: 50, y: 30 },
        { x: 35, y: 50 },
      ],
    };

    for (const shape of ['box', 'circle'] as const) {
      const job: JobConfig = {
        ...baseInlayJob,
        mode: 'inlay_male_plug',
        inlay: {
          ...baseInlayJob.inlay!,
          plugBorderShape: shape,
          plugBorderMarginMm: 8.0,
        },
        contours: [diamond],
      };

      const result = computeJob(job);
      const feedSegs = result.segments.filter((s) => s.type === MOVE_FEED);
      expect(feedSegs.length).toBeGreaterThan(20);

      // Must never cut inside the center of the mirrored proud male prism (50, 50)
      for (const s of feedSegs) {
        if (Math.min(s.z1, s.z2) < -0.1) {
          const d1 = Math.hypot(s.x1 - 50, s.y1 - 50);
          const d2 = Math.hypot(s.x2 - 50, s.y2 - 50);
          expect(d1).toBeGreaterThan(8.0);
          expect(d2).toBeGreaterThan(8.0);
        }
      }

      assertGrblSafe(result.gcode, job.safeZMm, job.maxCutDepthMm);
    }
  });

  it('emits separate two-bit roughing + V-bit cleanup .nc files for female pocket and male plug', () => {
    const wideSquare: Contour2D = {
      id: 'wide-square',
      closed: true,
      points: [
        { x: 20, y: 20 },
        { x: 70, y: 20 },
        { x: 70, y: 70 },
        { x: 20, y: 70 },
      ],
    };

    for (const mode of ['inlay_female_pocket', 'inlay_male_plug'] as const) {
      const singleBitJob: JobConfig = {
        ...baseInlayJob,
        mode,
        inlay: {
          ...baseInlayJob.inlay!,
          plugBorderShape: mode === 'inlay_male_plug' ? 'box' : 'none',
          plugBorderMarginMm: 10.0,
        },
        contours: [wideSquare],
      };

      const twoBitJob: JobConfig = {
        ...singleBitJob,
        clearanceTool: quarterEndmill,
      };

      const twoBitRaw = solvePrismaticInlayTwoBit(twoBitJob, quarterEndmill);
      expect(twoBitRaw.clearanceSegments.length).toBeGreaterThan(0);
      expect(twoBitRaw.vbitSegments.length).toBeGreaterThan(0);

      // Verify flat endmill never violates female sloped wall or male proud prism
      const metrics = computeInlayMetrics(twoBitJob);
      if (mode === 'inlay_female_pocket') {
        const minSafeCoord = 20 + metrics.femaleTargetDepthMm * metrics.tanAlpha + metrics.tipRadiusMm + quarterEndmill.diameterMm / 2 - 0.05;
        for (const s of twoBitRaw.clearanceSegments) {
          expect(s.x1).toBeGreaterThanOrEqual(minSafeCoord);
          expect(s.y1).toBeGreaterThanOrEqual(minSafeCoord);
        }
      }

      // Compute full job and verify 2 standalone .nc files + combined M0 tool-change prompt
      const result = computeJob(twoBitJob);
      expect(result.stepFiles).toHaveLength(2);
      expect(result.stepFiles![0].toolId).toBe(quarterEndmill.id);
      expect(result.stepFiles![1].toolId).toBe(vbit60.id);
      expect(result.stepFiles![0].filename).toMatch(/^01-.*\.nc$/);
      expect(result.stepFiles![1].filename).toMatch(/^02-.*\.nc$/);

      expect(result.gcode).toContain('(MSG, Change tool to 60° V-Bit 0.1mm tip)');
      expect(result.gcode).toContain('M0 ; Pause for manual tool change');

      assertGrblSafe(result.gcode, twoBitJob.safeZMm, twoBitJob.maxCutDepthMm);
      assertGrblSafe(result.stepFiles![0].gcode, twoBitJob.safeZMm, twoBitJob.maxCutDepthMm);
      assertGrblSafe(result.stepFiles![1].gcode, twoBitJob.safeZMm, twoBitJob.maxCutDepthMm);
    }
  });

  it('clears the full 360° male plug perimeter + interior cavity with 1/4" end mill and keeps V-bit off outer scrap borders (#81)', () => {
    // Walnut Crest shield + inner diamond hole
    const shield: Contour2D = {
      id: 'crest-shield',
      closed: true,
      points: [
        { x: 50, y: 84 },
        { x: 78, y: 72 },
        { x: 75, y: 43 },
        { x: 63, y: 26 },
        { x: 50, y: 15 },
        { x: 37, y: 26 },
        { x: 25, y: 43 },
        { x: 22, y: 72 },
      ],
    };
    const innerDiamond: Contour2D = {
      id: 'crest-diamond',
      closed: true,
      points: [
        { x: 50, y: 67 },
        { x: 62, y: 50 },
        { x: 50, y: 33 },
        { x: 38, y: 50 },
      ],
    };

    const totalSegmentLengthMm = (segs: ToolpathSegment[]) =>
      segs.reduce((acc, s) => acc + Math.hypot(s.x2 - s.x1, s.y2 - s.y1, s.z2 - s.z1), 0);

    for (const shape of ['none', 'box', 'circle'] as const) {
      for (const margin of [6.0, 12.7]) {
        const twoBitJob: JobConfig = {
          ...baseInlayJob,
          mode: 'inlay_male_plug',
          clearanceTool: quarterEndmill,
          inlay: {
            ...baseInlayJob.inlay!,
            plugBorderShape: shape,
            plugBorderMarginMm: margin,
          },
          contours: [shield, innerDiamond],
        };

        const singleBitLen = totalSegmentLengthMm(
          solvePrismaticInlay({ ...twoBitJob, clearanceTool: undefined })
        );
        const res = solvePrismaticInlayTwoBit(twoBitJob, quarterEndmill);
        expect(res.clearanceSegments.length).toBeGreaterThan(100);
        expect(res.vbitSegments.length).toBeGreaterThan(50);

        // 1/4" end mill must clear all 4 outer sides around the shield (x in [22, 78], y in [15, 84])
        // even when Border Margin = 6.0 mm (< 6.35 mm bit diameter), plus the inner diamond center!
        const cXs = res.clearanceSegments.flatMap((s) => [s.x1, s.x2]);
        const cYs = res.clearanceSegments.flatMap((s) => [s.y1, s.y2]);
        expect(Math.min(...cXs)).toBeLessThan(19);
        expect(Math.max(...cXs)).toBeGreaterThan(81);
        expect(Math.min(...cYs)).toBeLessThan(12);
        expect(Math.max(...cYs)).toBeGreaterThan(87);
        const clearsInnerDiamond = res.clearanceSegments.some(
          (s) => Math.hypot((s.x1 + s.x2) / 2 - 50, (s.y1 + s.y2) / 2 - 50) < 8
        );
        expect(clearsInnerDiamond).toBe(true);

        // 60° V-bit must stay tightly on plugBoundary & inner diamond tips — never wasting passes
        // out at the outer scrap box/circle border!
        const vXs = res.vbitSegments.flatMap((s) => [s.x1, s.x2]);
        const vYs = res.vbitSegments.flatMap((s) => [s.y1, s.y2]);
        expect(Math.min(...vXs)).toBeGreaterThan(20.5);
        expect(Math.max(...vXs)).toBeLessThan(79.5);
        expect(Math.min(...vYs)).toBeGreaterThan(13.5);
        expect(Math.max(...vYs)).toBeLessThan(85.5);

        // V-bit must still clean the tight top/bottom acute tips of the inner diamond (~y=65, y=35)
        const cleansDiamondTips = res.vbitSegments.some(
          (s) => Math.abs(s.x1 - 50) < 3 && (s.y1 > 63.5 || s.y1 < 36.5) && s.y1 < 68 && s.y1 > 32
        );
        expect(cleansDiamondTips).toBe(true);

        // V-bit travel distance must drop dramatically (> 50% reduction even on tight 6 mm contour trench)
        expect(totalSegmentLengthMm(res.vbitSegments)).toBeLessThan(singleBitLen * 0.5);

        const jobRes = computeJob(twoBitJob);
        assertGrblSafe(jobRes.gcode, twoBitJob.safeZMm, twoBitJob.maxCutDepthMm);
      }
    }

    // Small interior hole (5 mm wide < 6.35 mm 1/4" end mill) must still be completely cleared by V-bit
    const smallHolePlate: Contour2D[] = [
      {
        id: 'outer-plate',
        closed: true,
        points: [
          { x: 30, y: 30 },
          { x: 70, y: 30 },
          { x: 70, y: 70 },
          { x: 30, y: 70 },
        ],
      },
      {
        id: 'tight-hole',
        closed: true,
        points: [
          { x: 47.5, y: 47.5 },
          { x: 52.5, y: 47.5 },
          { x: 52.5, y: 52.5 },
          { x: 47.5, y: 52.5 },
        ],
      },
    ];
    const holeRes = solvePrismaticInlayTwoBit(
      {
        ...baseInlayJob,
        mode: 'inlay_male_plug',
        clearanceTool: quarterEndmill,
        inlay: { ...baseInlayJob.inlay!, plugBorderShape: 'box', plugBorderMarginMm: 10 },
        contours: smallHolePlate,
      },
      quarterEndmill
    );
    const vbitClearsSmallHole = holeRes.vbitSegments.some(
      (s) => Math.hypot((s.x1 + s.x2) / 2 - 50, (s.y1 + s.y2) / 2 - 50) < 3.0
    );
    expect(vbitClearsSmallHole).toBe(true);
  });

  it('fully clears interior pockets to their center in contour-border male plugs with 1/16", 1/4", and single-bit modes (#86)', () => {
    const sixteenthEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-1.5875')!;
    const shield: Contour2D = {
      id: 'crest-shield',
      closed: true,
      points: [
        { x: 50, y: 84 },
        { x: 78, y: 72 },
        { x: 75, y: 43 },
        { x: 63, y: 26 },
        { x: 50, y: 15 },
        { x: 37, y: 26 },
        { x: 25, y: 43 },
        { x: 22, y: 72 },
      ],
    };
    const innerDiamond: Contour2D = {
      id: 'crest-diamond',
      closed: true,
      points: [
        { x: 50, y: 67 },
        { x: 62, y: 50 },
        { x: 50, y: 33 },
        { x: 38, y: 50 },
      ],
    };

    const sampleSimZ = (
      grid: { width: number; height: number; heights: Float32Array },
      stockW: number,
      stockH: number,
      xMm: number,
      yMm: number
    ): number => {
      const ix = Math.round((xMm / stockW) * (grid.width - 1));
      const iy = Math.round((yMm / stockH) * (grid.height - 1));
      return grid.heights[iy * grid.width + ix];
    };

    // 1. Two-bit mode (1/16" and 1/4" cleanup bits) with default Contour ('none') border
    for (const flatBit of [sixteenthEndmill, quarterEndmill]) {
      const job: JobConfig = {
        ...baseInlayJob,
        mode: 'inlay_male_plug',
        clearanceTool: flatBit,
        inlay: {
          ...baseInlayJob.inlay!,
          plugBorderShape: 'none',
          plugBorderMarginMm: 6.0,
        },
        contours: [shield, innerDiamond],
      };

      const metrics = computeInlayMetrics(job);
      const res = solvePrismaticInlayTwoBit(job, flatBit);

      // Cleanup bit alone must sweep across the exact center (50, 50) of the inner diamond
      const flatGrid = simulateStockCarving(
        job,
        [{ tool: flatBit, segments: res.clearanceSegments }],
        121
      );
      expect(sampleSimZ(flatGrid, job.stockWidthMm, job.stockHeightMm, 50, 50)).toBeCloseTo(
        -metrics.malePlugDepthMm,
        2
      );
      // Sample around the interior diamond floor to confirm zero uncut center pillar
      for (const [px, py] of [
        [50, 50],
        [46, 50],
        [54, 50],
        [50, 44],
        [50, 56],
      ]) {
        expect(sampleSimZ(flatGrid, job.stockWidthMm, job.stockHeightMm, px, py)).toBeCloseTo(
          -metrics.malePlugDepthMm,
          2
        );
      }

      // Proud shield wall between outer shield and inner diamond (e.g. x=69, y=50) must stay proud at Z=0
      const fullGrid = simulateStockCarving(
        job,
        [
          { tool: flatBit, segments: res.clearanceSegments },
          { tool: vbit60, segments: res.vbitSegments },
        ],
        121
      );
      expect(sampleSimZ(fullGrid, job.stockWidthMm, job.stockHeightMm, 69, 50)).toBeCloseTo(0, 2);
    }

    // 2. Single-bit V-carve mode with Contour ('none') border must clear into the inner diamond
    //    center (previously left completely uncut at Z = 0.0 due to the shrunk interior hole)
    const singleJob: JobConfig = {
      ...baseInlayJob,
      mode: 'inlay_male_plug',
      inlay: {
        ...baseInlayJob.inlay!,
        plugBorderShape: 'none',
        plugBorderMarginMm: 6.0,
      },
      contours: [shield, innerDiamond],
    };
    const singleMetrics = computeInlayMetrics(singleJob);
    const singleSegs = solvePrismaticInlay(singleJob);
    const vbitStepoverMm = vbit60.diameterMm * vbit60.stepoverRatio;
    const minDistToDiamondCenter = singleSegs.reduce(
      (min, s) =>
        Math.min(
          min,
          Math.hypot(s.x1 - 50, s.y1 - 50),
          Math.hypot(s.x2 - 50, s.y2 - 50)
        ),
      Infinity
    );
    expect(minDistToDiamondCenter).toBeLessThan(vbitStepoverMm * 1.25);
    const singleGrid = simulateStockCarving(
      singleJob,
      [{ tool: vbit60, segments: singleSegs }],
      121
    );
    expect(sampleSimZ(singleGrid, singleJob.stockWidthMm, singleJob.stockHeightMm, 50, 50)).toBeLessThan(-1.5);
    expect(singleMetrics.malePlugDepthMm).toBeCloseTo(4.5, 3);

    // 3. Nested bullseye (depth-0 outer square, depth-1 interior pocket, depth-2 inner proud island):
    //    Cleanup bit clears the entire interior ring around the proud island without touching the island
    const makeSquare = (id: string, half: number): Contour2D => ({
      id,
      closed: true,
      points: [
        { x: 50 - half, y: 50 - half },
        { x: 50 + half, y: 50 - half },
        { x: 50 + half, y: 50 + half },
        { x: 50 - half, y: 50 + half },
      ],
    });
    const bullseyeJob: JobConfig = {
      ...baseInlayJob,
      mode: 'inlay_male_plug',
      clearanceTool: sixteenthEndmill,
      inlay: {
        ...baseInlayJob.inlay!,
        plugBorderShape: 'none',
        plugBorderMarginMm: 6.0,
      },
      contours: [
        makeSquare('outer-frame', 34),
        makeSquare('interior-pocket', 26),
        makeSquare('inner-island', 8),
      ],
    };
    const bullseyeMetrics = computeInlayMetrics(bullseyeJob);
    const bullseyeRes = solvePrismaticInlayTwoBit(bullseyeJob, sixteenthEndmill);
    const bullseyeGrid = simulateStockCarving(
      bullseyeJob,
      [
        { tool: sixteenthEndmill, segments: bullseyeRes.clearanceSegments },
        { tool: vbit60, segments: bullseyeRes.vbitSegments },
      ],
      121
    );
    // Midpoint of the interior pocket ring (x=67, y=50 — 17 mm from center, 9 mm from inner island & outer pocket wall)
    expect(sampleSimZ(bullseyeGrid, 100, 100, 67, 50)).toBeCloseTo(-bullseyeMetrics.malePlugDepthMm, 2);
    expect(sampleSimZ(bullseyeGrid, 100, 100, 33, 50)).toBeCloseTo(-bullseyeMetrics.malePlugDepthMm, 2);
    // Depth-2 proud inner island center (50, 50) must remain completely uncut at Z = 0
    expect(sampleSimZ(bullseyeGrid, 100, 100, 50, 50)).toBeCloseTo(0, 2);
    // Depth-0 proud outer frame (x=80, y=50) must remain uncut at Z = 0
    expect(sampleSimZ(bullseyeGrid, 100, 100, 80, 50)).toBeCloseTo(0, 2);

    // 4. Two adjacent contours whose contour borders merge around a central enclosed gap must not
    //    leave an uncut scrap pillar trapped between them
    const leftBar: Contour2D = {
      id: 'left-c',
      closed: true,
      points: [
        { x: 25, y: 25 },
        { x: 48, y: 25 },
        { x: 48, y: 31 },
        { x: 33, y: 31 },
        { x: 33, y: 69 },
        { x: 48, y: 69 },
        { x: 48, y: 75 },
        { x: 25, y: 75 },
      ],
    };
    const rightBar: Contour2D = {
      id: 'right-c',
      closed: true,
      points: [
        { x: 52, y: 25 },
        { x: 75, y: 25 },
        { x: 75, y: 75 },
        { x: 52, y: 75 },
        { x: 52, y: 69 },
        { x: 67, y: 69 },
        { x: 67, y: 31 },
        { x: 52, y: 31 },
      ],
    };
    const mergedGapJob: JobConfig = {
      ...baseInlayJob,
      mode: 'inlay_male_plug',
      clearanceTool: sixteenthEndmill,
      inlay: {
        ...baseInlayJob.inlay!,
        plugBorderShape: 'none',
        plugBorderMarginMm: 6.0,
      },
      contours: [leftBar, rightBar],
    };
    const mergedMetrics = computeInlayMetrics(mergedGapJob);
    const mergedRes = solvePrismaticInlayTwoBit(mergedGapJob, sixteenthEndmill);
    const mergedFlatGrid = simulateStockCarving(
      mergedGapJob,
      [{ tool: sixteenthEndmill, segments: mergedRes.clearanceSegments }],
      121
    );
    // Exact center (50, 50) of the 34×38 mm enclosed cavity between the two C-bars must be cleared
    expect(sampleSimZ(mergedFlatGrid, 100, 100, 50, 50)).toBeCloseTo(-mergedMetrics.malePlugDepthMm, 2);
  });
});
