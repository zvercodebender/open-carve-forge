import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import {
  applyToolCollisionEnvelope,
  computeToolTipOffsetMm,
  solveRelief,
} from '../src/cam/solvers/relief';
import {
  BUILTIN_TEMPLATES,
  parseTemplateFromJson,
  serializeTemplateToJson,
} from '../src/cam/templates';
import { HeightmapGrid, JobConfig, MOVE_FEED, ToolpathTemplate } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function assertGrblDialectSafety(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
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

  expect(curZ).toBeGreaterThanOrEqual(safeZMm - 1e-3);
}

describe('Part A: 3D Relief Heightmap Solver & Collision Dilation (relief.ts)', () => {
  const tbn = DEFAULT_TOOLS.find((t) => t.id === 'tbn-0.5')!; // 0.5mm tip (r=0.25), 10 deg angle
  const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;

  it('computes exact spherical tip drop and conical wall rise for tapered ball nose', () => {
    const rTip = 0.25;
    // At center d = 0 -> 0
    expect(computeToolTipOffsetMm(0, tbn)).toBeCloseTo(0, 6);
    // At d = 0.15 <= rTip -> rTip - sqrt(rTip^2 - d^2) = 0.25 - 0.20 = 0.05
    expect(computeToolTipOffsetMm(0.15, tbn)).toBeCloseTo(0.05, 6);
    // At d = rTip -> rTip = 0.25
    expect(computeToolTipOffsetMm(rTip, tbn)).toBeCloseTo(rTip, 6);
    // At d = 0.50 > rTip, alpha = 5 deg -> 0.25 + 0.25 / tan(5 deg) = 3.107513 mm
    const expectedCone = rTip + (0.5 - rTip) / Math.tan((5 * Math.PI) / 180);
    expect(computeToolTipOffsetMm(0.5, tbn)).toBeCloseTo(expectedCone, 4);
  });

  it('prevents tapered ball-nose tip and flutes from gouging a vertical relief cliff', () => {
    // 40x20 grid at 0.25 mm/pixel (10mm x 5mm). Left half (x < 20) at Z=0, right half at Z=-10mm.
    const width = 40;
    const height = 20;
    const pixelSizeMm = 0.25;
    const data = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        data[y * width + x] = x < 20 ? 1.0 : 0.0;
      }
    }

    const grid: HeightmapGrid = {
      width,
      height,
      pixelSizeMm,
      minZMm: -10.0,
      maxZMm: 0.0,
      data,
    };

    const safeZ = applyToolCollisionEnvelope(grid, tbn);
    const midY = 10;

    // On top plateau (x=10), stays at Z=0
    expect(safeZ[midY * width + 10]).toBeCloseTo(0, 4);

    // 1 pixel right of cliff (x=20, d=0.25mm = r_tip): must lift to -0.25mm instead of -10mm
    expect(safeZ[midY * width + 20]).toBeCloseTo(-0.25, 3);

    // 2 pixels right of cliff (x=21, d=0.50mm): conical flute keeps Z around -3.1075mm
    const expectedAt2Px = -(0.25 + 0.25 / Math.tan((5 * Math.PI) / 180));
    expect(safeZ[midY * width + 21]).toBeCloseTo(expectedAt2Px, 2);

    // Far from cliff (x=35, d=4.0mm > cone clearance distance): reaches full -10mm floor
    expect(safeZ[midY * width + 35]).toBeCloseTo(-10.0, 3);
  });

  it('simplifies collinear flat raster lines within 0.002mm and supports raster_x, raster_y, raster_45', () => {
    // Perfectly flat floor at Z = -2.0 mm across 41x21 grid (10mm x 5mm at 0.25mm/px)
    const flatGrid: HeightmapGrid = {
      width: 41,
      height: 21,
      pixelSizeMm: 0.25,
      minZMm: -2.0,
      maxZMm: 0.0,
      data: new Float32Array(41 * 21).fill(0.0),
    };

    const baseReliefJob: JobConfig = {
      stockWidthMm: 20,
      stockHeightMm: 20,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 6.0,
      tool: { ...tbn, stepoverRatio: 1.0 }, // 0.5mm stepover -> 11 raster rows
      mode: 'relief',
      heightmap: flatGrid,
      relief: {
        strategy: 'raster_x',
        includeRoughing: false,
        roughingAllowanceMm: 0.5,
      },
      contours: [],
    };

    const segsX = solveRelief(baseReliefJob);
    // 11 rows x 1 simplified segment + 10 serpentine connectors = ~21 segments (vs 440 unsimplified!)
    expect(segsX.length).toBeGreaterThanOrEqual(11);
    expect(segsX.length).toBeLessThan(35);

    const segsY = solveRelief({
      ...baseReliefJob,
      relief: { ...baseReliefJob.relief!, strategy: 'raster_y' },
    });
    expect(segsY.length).toBeGreaterThanOrEqual(21);
    expect(segsY.length).toBeLessThan(60);

    const segs45 = solveRelief({
      ...baseReliefJob,
      relief: { ...baseReliefJob.relief!, strategy: 'raster_45' },
    });
    expect(segs45.length).toBeGreaterThan(10);
    // Diagonal moves have both |dx| > 0 and |dy| > 0
    const diagMoves = segs45.filter(
      (s) => Math.abs(s.x2 - s.x1) > 0.1 && Math.abs(s.y2 - s.y1) > 0.1
    );
    expect(diagMoves.length).toBeGreaterThan(5);
  });

  it('generates Z-level roughing + tapered ball-nose finishing passes and passes GRBL safety', () => {
    // Smooth dome centered in a 24x24 grid (12mm x 12mm at 0.5mm/px), depth -6.0mm
    const width = 25;
    const height = 25;
    const data = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dist = Math.hypot(x - 12, y - 12) / 10;
        data[y * width + x] = Math.max(0, Math.cos(Math.min(1, dist) * (Math.PI / 2)));
      }
    }

    const domeGrid: HeightmapGrid = {
      width,
      height,
      pixelSizeMm: 0.5,
      minZMm: -6.0,
      maxZMm: 0.0,
      data,
    };

    const job: JobConfig = {
      stockWidthMm: 20,
      stockHeightMm: 20,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 6.0,
      tool: { ...tbn, stepoverRatio: 1.0 },
      mode: 'relief',
      heightmap: domeGrid,
      relief: {
        strategy: 'raster_x',
        includeRoughing: true,
        roughingAllowanceMm: 0.5,
        roughingTool: quarterEndmill,
      },
      contours: [],
    };

    const result = computeJob(job);
    const feedSegs = result.segments.filter((s) => s.type === MOVE_FEED);
    expect(feedSegs.length).toBeGreaterThan(20);

    // Must contain roughing feed rate (1800) AND finishing feed rate (2000)
    expect(feedSegs.some((s) => s.feedRate === quarterEndmill.feedRateMmMin)).toBe(true);
    expect(feedSegs.some((s) => s.feedRate === tbn.feedRateMmMin)).toBe(true);

    // Must carve down near floor (-6.0mm) and crest near top (0mm)
    const zs = feedSegs.flatMap((s) => [s.z1, s.z2]);
    expect(Math.min(...zs)).toBeLessThan(-5.0);
    expect(Math.max(...zs)).toBeGreaterThan(-0.5);

    assertGrblDialectSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);
  });
});

describe('Part B: Multi-Operation Templates & Tool-Change Post-Processing', () => {
  const baseJob: JobConfig = {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5.0,
    maxCutDepthMm: 6.0,
    tool: DEFAULT_TOOLS[0],
    mode: 'pocket',
    contours: [
      {
        id: 'sign-plaque',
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

  it('emits combined GRBL G-code with (MSG, Change tool ...) + M0 pauses AND separate per-tool .nc files', () => {
    const template = BUILTIN_TEMPLATES.find((t) => t.id === 'pocket-vcarve-cutout')!;
    expect(template.steps).toHaveLength(3);

    const combinedResult = computeJob({
      ...baseJob,
      operations: template.steps,
      multiToolOutputMode: 'combined',
    });

    // Combined file must contain manual tool change messages & M0 pauses between 1/4" -> 60° V-bit -> 1/4"
    expect(combinedResult.gcode).toContain('(MSG, Change tool to 60° V-Bit (0.1mm tip))');
    expect(combinedResult.gcode).toContain('(MSG, Change tool to 1/4" (6.35mm) Upcut End Mill)');
    expect(combinedResult.gcode).toContain('M0 ; Pause for manual tool change');
    assertGrblDialectSafety(combinedResult.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);

    // Must also provide 3 standalone per-tool .nc files
    expect(combinedResult.stepFiles).toHaveLength(3);
    expect(combinedResult.stepFiles![0].filename).toMatch(/^01-.*\.nc$/);
    expect(combinedResult.stepFiles![1].filename).toMatch(/^02-.*\.nc$/);
    expect(combinedResult.stepFiles![2].filename).toMatch(/^03-.*\.nc$/);

    for (const sf of combinedResult.stepFiles!) {
      expect(sf.segments.length).toBeGreaterThan(0);
      assertGrblDialectSafety(sf.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);
    }

    // Separate mode returns stepFiles and avoids M0 in each individual file
    const separateResult = computeJob({
      ...baseJob,
      operations: template.steps,
      multiToolOutputMode: 'separate',
    });
    expect(separateResult.stepFiles).toHaveLength(3);
    expect(separateResult.stepFiles![0].gcode).not.toContain('M0 ;');
  });

  it('round-trips reusable templates via JSON and Zustand projectStore without DOM globals', () => {
    const customTemplate: ToolpathTemplate = {
      id: 'custom-batch-coasters',
      name: 'Batch Coasters',
      description: 'V-carve emblem then cutout with 4 tabs',
      steps: [
        {
          id: 's1',
          name: 'V-Carve Logo',
          mode: 'vcarve',
          tool: DEFAULT_TOOLS[0],
          maxCutDepthMm: 3.0,
        },
        {
          id: 's2',
          name: 'Cutout Coaster',
          mode: 'profile',
          tool: DEFAULT_TOOLS[2],
          maxCutDepthMm: 6.0,
          profileTabs: { tabWidthMm: 6, tabHeightMm: 1.5, tabCount: 4 },
        },
      ],
    };

    const json = serializeTemplateToJson(customTemplate);
    const parsed = parseTemplateFromJson(json);
    expect(parsed.id).toBe(customTemplate.id);
    expect(parsed.steps).toHaveLength(2);

    // Verify invalid JSON throws cleanly
    expect(() => parseTemplateFromJson('{"id":"bad"}')).toThrow();

    // Verify Zustand projectStore actions work cleanly in Node
    const store = useProjectStore.getState();
    store.importTemplateJson(json);
    expect(useProjectStore.getState().templates.some((t) => t.id === 'custom-batch-coasters')).toBe(
      true
    );

    store.applyTemplate('custom-batch-coasters');
    expect(useProjectStore.getState().activeTemplateId).toBe('custom-batch-coasters');
    expect(useProjectStore.getState().job.operations).toHaveLength(2);

    const exported = store.exportTemplateJson('custom-batch-coasters');
    expect(exported).toContain('Batch Coasters');

    store.deleteTemplate('custom-batch-coasters');
    expect(useProjectStore.getState().activeTemplateId).toBeNull();
  });
});
