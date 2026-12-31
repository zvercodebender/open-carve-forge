import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { traceBitmapToContours } from '../src/cam/importers/bitmap';
import { parseSvgToContours } from '../src/cam/importers/svg';
import { textToContours } from '../src/cam/importers/text';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { solveVCarveTwoBit } from '../src/cam/solvers/vcarve';
import { Contour2D, JobConfig, MOVE_FEED, MOVE_RAPID, ToolpathSegment } from '../src/cam/types';

function countVerticalRetracts(segments: ToolpathSegment[]): number {
  let retracts = 0;
  for (const s of segments) {
    const xy = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    if (s.type === MOVE_RAPID && s.z2 > s.z1 + 1e-4 && xy < 1e-4) {
      retracts++;
    }
  }
  return retracts;
}

function assertStrictGrblSafety(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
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
      // Never rapid laterally below safeZMm
      if (hasXY) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 0.001);
      }
      if (zMatch) {
        const nextZ = parseFloat(zMatch[1]);
        // Two-stage vertical rapid plunges must always stay strictly above top-of-stock (Z > 0)
        expect(nextZ).toBeGreaterThan(0);
        curZ = nextZ;
      }
    } else if (/^G[123]\s/.test(line) && zMatch) {
      curZ = parseFloat(zMatch[1]);
      if (curZ < minZ) minZ = curZ;
    }
  }

  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.002);
}

describe('V-Carve & Flat Clearing Vertical Retract Optimization (#32)', () => {
  const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
  const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
  const sixteenthEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-1.5875')!;

  it('eliminates spurious Voronoi chord-spur retracts on a smooth curved ring (Bold O)', () => {
    const boldO: Contour2D[] = [
      {
        id: 'outer-ring',
        closed: true,
        points: Array.from({ length: 48 }, (_, i) => ({
          x: 60 + 30 * Math.cos((2 * Math.PI * i) / 48),
          y: 60 + 30 * Math.sin((2 * Math.PI * i) / 48),
        })),
      },
      {
        id: 'inner-hole',
        closed: true,
        points: Array.from({ length: 48 }, (_, i) => ({
          x: 60 + 13 * Math.cos((2 * Math.PI * i) / 48),
          y: 60 + 13 * Math.sin((2 * Math.PI * i) / 48),
        })),
      },
    ];

    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 140,
      stockHeightMm: 140,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 4.0,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      cleanupDirection: 'concentric',
      origin: 'center',
      contours: boldO,
    };

    const result = computeJob(job);
    expect(result.stepFiles).toHaveLength(2);
    const [flatStep, vbitStep] = result.stepFiles!;

    // Previously 104 retracts on a single letter 'O'; with object-angle pruning + stay-down traversal <= 6
    expect(countVerticalRetracts(flatStep.segments)).toBeLessThanOrEqual(4);
    expect(countVerticalRetracts(vbitStep.segments)).toBeLessThanOrEqual(6);

    assertStrictGrblSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);
    assertStrictGrblSafety(flatStep.gcode, job.safeZMm, job.maxCutDepthMm);
    assertStrictGrblSafety(vbitStep.gcode, job.safeZMm, job.maxCutDepthMm);
  });

  it('preserves sharp corner ramps accurately on stars, triangles, squares, and hexagons', () => {
    // 5-point star (acute outer points ~36 deg) + 90 deg square
    const starPts = Array.from({ length: 10 }, (_, i) => {
      const r = i % 2 === 0 ? 22 : 9;
      const angle = (i * Math.PI) / 5 - Math.PI / 2;
      return { x: 40 + r * Math.cos(angle), y: 50 + r * Math.sin(angle) };
    });
    const squarePts = [
      { x: 75, y: 30 },
      { x: 115, y: 30 },
      { x: 115, y: 70 },
      { x: 75, y: 70 },
    ];
    const hexPts = Array.from({ length: 6 }, (_, i) => {
      const angle = (i * Math.PI) / 3;
      return { x: 150 + 18 * Math.cos(angle), y: 50 + 18 * Math.sin(angle) };
    });

    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 200,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 4.0,
      tool: vbit60,
      origin: 'center',
      contours: [
        { id: 'star', closed: true, points: starPts },
        { id: 'square', closed: true, points: squarePts },
        { id: 'hex', closed: true, points: hexPts },
      ],
    };

    const result = computeJob(job);
    assertStrictGrblSafety(result.gcode, job.safeZMm, job.maxCutDepthMm);

    const feedVerts = result.segments
      .filter((s) => s.type === MOVE_FEED)
      .flatMap((s) => [
        { x: s.x1, y: s.y1, z: s.z1 },
        { x: s.x2, y: s.y2, z: s.z2 },
      ]);

    // Every outer star tip, square corner, and hexagon corner must have a shallow V-ramp vertex within 1.5 mm
    const sharpCorners = [
      ...starPts.filter((_, i) => i % 2 === 0),
      ...squarePts,
      ...hexPts,
    ];
    for (const corner of sharpCorners) {
      let closestDist = Infinity;
      let shallowestNearCorner = -Infinity;
      for (const v of feedVerts) {
        const d = Math.hypot(v.x - corner.x, v.y - corner.y);
        if (d < closestDist) closestDist = d;
        if (d <= 2.0 && v.z > shallowestNearCorner) {
          shallowestNearCorner = v.z;
        }
      }
      expect(closestDist).toBeLessThan(1.5);
      expect(shallowestNearCorner).toBeGreaterThan(-0.8);
    }
  });

  it('dramatically reduces retracts across OPEN CARVE FORGE normal & inverted text (concentric, linear_x, crosshatch)', () => {
    const textContours = textToContours(
      {
        text: 'OPEN CARVE FORGE',
        fontHeightMm: 36,
        charSpacingMm: 1,
        lineSpacingRatio: 1.25,
        align: 'center',
        arcRadiusMm: 0,
        rotationDeg: 0,
        borderShape: 'none',
        borderMarginMm: 5,
      },
      240,
      140
    ).contours;

    // 1. Standard V-carve with 1/16" clearance bit (baseline: 533 V-bit retracts)
    const normalRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 240,
      stockHeightMm: 140,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      clearanceTool: sixteenthEndmill,
      cleanupDirection: 'concentric',
      origin: 'center',
      contours: textContours,
    });
    expect(normalRes.stepFiles).toHaveLength(2);
    expect(countVerticalRetracts(normalRes.stepFiles![1].segments)).toBeLessThan(140);
    assertStrictGrblSafety(normalRes.gcode, 5.0, 3.0);

    // 2. Inverted Raised Text with Linear X (baseline: 2,370 V-bit retracts)
    const linearRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 240,
      stockHeightMm: 140,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      cleanupDirection: 'linear_x',
      origin: 'center',
      contours: textContours,
      invertRaised: {
        enabled: true,
        frameShape: 'rounded_box',
        marginMm: 10,
        cornerRadiusMm: 6,
      },
    });
    expect(linearRes.stepFiles).toHaveLength(2);
    expect(countVerticalRetracts(linearRes.stepFiles![1].segments)).toBeLessThan(450);
    assertStrictGrblSafety(linearRes.gcode, 5.0, 3.0);

    // 3. Inverted Raised Text with Crosshatch (baseline: 4,484 V-bit retracts)
    const crossRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 240,
      stockHeightMm: 140,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      cleanupDirection: 'crosshatch',
      origin: 'center',
      contours: textContours,
      invertRaised: {
        enabled: true,
        frameShape: 'rounded_box',
        marginMm: 10,
        cornerRadiusMm: 6,
      },
    });
    expect(crossRes.stepFiles).toHaveLength(2);
    expect(countVerticalRetracts(crossRes.stepFiles![1].segments)).toBeLessThan(550);
    assertStrictGrblSafety(crossRes.gcode, 5.0, 3.0);
  }, 15_000);

  it('omits redundant V-bit interior air-cutting inside flat-cleared regions in two-bit mode', () => {
    const wideRect: Contour2D = {
      id: 'wide-rect',
      closed: true,
      points: [
        { x: 20, y: 20 },
        { x: 100, y: 20 },
        { x: 100, y: 60 },
        { x: 20, y: 60 },
      ],
    };

    const twoBit = solveVCarveTwoBit(
      {
        mode: 'vcarve',
        stockWidthMm: 120,
        stockHeightMm: 80,
        stockThicknessMm: 19,
        safeZMm: 5.0,
        maxCutDepthMm: 3.0,
        tool: vbit60,
        clearanceTool: quarterEndmill,
        cleanupDirection: 'concentric',
        origin: 'center',
        contours: [wideRect],
      },
      undefined,
      quarterEndmill
    );

    expect(twoBit.clearanceSegments.length).toBeGreaterThan(0);
    expect(twoBit.vbitSegments.length).toBeGreaterThan(0);

    // Center interior [32..88] x [32..48] is well inside flatCleared -> V-bit must not air-cut through the middle
    const vbitCenterInteriorMoves = twoBit.vbitSegments.filter((s) => {
      const mx = 0.5 * (s.x1 + s.x2);
      const my = 0.5 * (s.y1 + s.y2);
      return mx > 34 && mx < 86 && my > 34 && my < 46;
    });
    expect(vbitCenterInteriorMoves).toHaveLength(0);
  });

  it('links in-pocket stepovers safely without ever crossing interior islands in concentric, linear, or crosshatch clearing', () => {
    const outerWithIsland: Contour2D[] = [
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
          { x: 35, y: 65 },
          { x: 65, y: 65 },
          { x: 65, y: 35 },
        ],
      },
    ];

    for (const dir of ['concentric', 'linear_x', 'linear_y', 'crosshatch'] as const) {
      const job: JobConfig = {
        mode: 'vcarve',
        stockWidthMm: 100,
        stockHeightMm: 100,
        stockThicknessMm: 19,
        safeZMm: 5.0,
        maxCutDepthMm: 3.0,
        tool: vbit60,
        clearanceTool: quarterEndmill,
        cleanupDirection: dir,
        origin: 'center',
        contours: outerWithIsland,
      };

      const res = computeJob(job);
      assertStrictGrblSafety(res.gcode, job.safeZMm, job.maxCutDepthMm);

      // No cutting feed move (including any stay-down stepover link!) may ever enter the island [36..64] x [36..64]
      for (const s of res.segments) {
        if (s.type !== MOVE_FEED) continue;
        if (Math.min(s.z1, s.z2) >= -0.05) continue;
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          const px = s.x1 + (s.x2 - s.x1) * t;
          const py = s.y1 + (s.y2 - s.y1) * t;
          const insideIsland = px > 36.5 && px < 63.5 && py > 36.5 && py < 63.5;
          expect(insideIsland).toBe(false);
        }
      }
    }
  });

  it('produces low-retract GRBL-safe V-carve toolpaths for curved SVG and traced Bitmap contours', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="80mm" viewBox="0 0 80 80">
      <circle cx="40" cy="40" r="28"/>
      <circle cx="40" cy="40" r="14"/>
    </svg>`;
    const svgContours = parseSvgToContours(svg, 0.25);

    const svgRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 4.0,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      cleanupDirection: 'concentric',
      origin: 'center',
      contours: svgContours,
    });
    expect(svgRes.stepFiles).toHaveLength(2);
    expect(countVerticalRetracts(svgRes.stepFiles![1].segments)).toBeLessThanOrEqual(8);
    assertStrictGrblSafety(svgRes.gcode, 5.0, 4.0);

    // Synthesize a 64x64 grayscale bitmap with a dark ring and trace it
    const w = 64;
    const h = 64;
    const gray = new Uint8Array(w * h).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = Math.hypot(x - 32, y - 32);
        if (d <= 24 && d >= 12) gray[y * w + x] = 0;
      }
    }
    const traced = traceBitmapToContours(
      { width: w, height: h, data: gray, format: 'gray' },
      {
        threshold: 128,
        invert: false,
        targetWidthMm: 60,
        despeckleMinAreaPx: 4,
        smoothingIterations: 2,
        simplifyToleranceMm: 0.2,
      },
      100,
      100
    );
    expect(traced.length).toBeGreaterThanOrEqual(2);

    const traceRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      origin: 'center',
      contours: traced,
    });
    expect(countVerticalRetracts(traceRes.segments)).toBeLessThanOrEqual(16);
    assertStrictGrblSafety(traceRes.gcode, 5.0, 3.0);
  });

  it('uses two-stage rapid-to-clearance plunges strictly above stock (Z = +0.5 mm) before feeding into wood', () => {
    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 120,
      stockHeightMm: 80,
      stockThicknessMm: 19,
      safeZMm: 6.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      origin: 'center',
      contours: [
        {
          id: 'left-tri',
          closed: true,
          points: [
            { x: 15, y: 20 },
            { x: 40, y: 20 },
            { x: 27, y: 55 },
          ],
        },
        {
          id: 'right-tri',
          closed: true,
          points: [
            { x: 75, y: 20 },
            { x: 100, y: 20 },
            { x: 87, y: 55 },
          ],
        },
      ],
    };

    const res = computeJob(job);
    assertStrictGrblSafety(res.gcode, job.safeZMm, job.maxCutDepthMm);

    // Must emit vertical-only G0 rapid plunge down to Z0.500 strictly above stock before G1 plunge
    expect(res.gcode).toContain('G0 Z0.500');
    const rapidPlunges = res.segments.filter(
      (s) =>
        s.type === MOVE_RAPID &&
        Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 1e-4 &&
        s.z1 > 0.5 &&
        Math.abs(s.z2 - 0.5) < 1e-4
    );
    expect(rapidPlunges.length).toBeGreaterThanOrEqual(2);
  });

  it('handles edge cases cleanly: very narrow hairlines, sub-tip needles, low safeZ, and duplicate vertices', () => {
    // 1. Very narrow 0.35 mm hairline stroke (wider than 0.1 mm bit tip -> shallow groove, no crash)
    const hairline: Contour2D = {
      id: 'hairline',
      closed: true,
      points: [
        { x: 10, y: 10 },
        { x: 10.35, y: 10 },
        { x: 10.35, y: 80 },
        { x: 10, y: 80 },
      ],
    };
    const hairlineRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      origin: 'center',
      contours: [hairline],
    });
    expect(hairlineRes.segments.length).toBeGreaterThan(0);
    for (const s of hairlineRes.segments) {
      expect(Number.isFinite(s.x1) && Number.isFinite(s.y1) && Number.isFinite(s.z1)).toBe(true);
      expect(Number.isFinite(s.x2) && Number.isFinite(s.y2) && Number.isFinite(s.z2)).toBe(true);
    }
    assertStrictGrblSafety(hairlineRes.gcode, 5.0, 3.0);

    // 2. Sub-tip 0.06 mm needle (radius 0.03 mm < 0.05 mm tip radius -> 0 depth, graceful empty output)
    const subTipNeedle: Contour2D = {
      id: 'sub-tip-needle',
      closed: true,
      points: [
        { x: 20, y: 20 },
        { x: 20.06, y: 20 },
        { x: 20.06, y: 60 },
        { x: 20, y: 60 },
      ],
    };
    const needleRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      origin: 'center',
      contours: [subTipNeedle],
    });
    expect(needleRes.segments).toHaveLength(0);

    // 3. Low safeZMm (0.3 mm < 0.5 mm rapid-plunge clearance) + duplicate vertices
    const dupRect: Contour2D = {
      id: 'dup-rect',
      closed: true,
      points: [
        { x: 15, y: 15 },
        { x: 15, y: 15 },
        { x: 45, y: 15 },
        { x: 45, y: 35 },
        { x: 45, y: 35 },
        { x: 15, y: 35 },
      ],
    };
    const lowSafeZRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 80,
      stockHeightMm: 60,
      stockThicknessMm: 19,
      safeZMm: 0.3,
      maxCutDepthMm: 2.0,
      tool: vbit60,
      origin: 'center',
      contours: [dupRect],
    });
    expect(lowSafeZRes.segments.length).toBeGreaterThan(0);
    // Must not emit G0 Z0.500 above the configured 0.3 mm safeZ
    expect(lowSafeZRes.gcode).not.toContain('G0 Z0.500');
    assertStrictGrblSafety(lowSafeZRes.gcode, 0.3, 2.0);
  });

  it('handles very long narrow paths (600 mm strip) and dense 240-vertex curves cleanly without crashes', () => {
    const longStrip: Contour2D = {
      id: 'long-banner-strip',
      closed: true,
      points: [
        { x: 10, y: 20 },
        { x: 610, y: 20 },
        { x: 610, y: 23.2 },
        { x: 10, y: 23.2 },
      ],
    };

    const longRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 640,
      stockHeightMm: 60,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      origin: 'center',
      contours: [longStrip],
    });
    expect(longRes.segments.length).toBeGreaterThan(10);
    // Single continuous 600 mm narrow strip should require minimal retracts
    expect(countVerticalRetracts(longRes.segments)).toBeLessThanOrEqual(4);
    assertStrictGrblSafety(longRes.gcode, 5.0, 3.0);

    // Dense 240-vertex wavy ring (120 outer + 120 inner)
    const denseOuter = Array.from({ length: 120 }, (_, i) => {
      const a = (2 * Math.PI * i) / 120;
      const r = 38 + 2.5 * Math.sin(6 * a);
      return { x: 60 + r * Math.cos(a), y: 60 + r * Math.sin(a) };
    });
    const denseInner = Array.from({ length: 120 }, (_, i) => {
      const a = (2 * Math.PI * i) / 120;
      const r = 18 + 1.5 * Math.sin(6 * a);
      return { x: 60 + r * Math.cos(a), y: 60 + r * Math.sin(a) };
    });

    const t0 = performance.now();
    const denseRes = computeJob({
      mode: 'vcarve',
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 4.0,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      cleanupDirection: 'linear_x',
      origin: 'center',
      contours: [
        { id: 'wavy-outer', closed: true, points: denseOuter },
        { id: 'wavy-inner', closed: true, points: denseInner },
      ],
    });
    const denseMs = performance.now() - t0;

    expect(denseRes.stepFiles).toHaveLength(2);
    expect(countVerticalRetracts(denseRes.stepFiles![1].segments)).toBeLessThanOrEqual(24);
    expect(denseMs).toBeLessThan(3000);
    assertStrictGrblSafety(denseRes.gcode, 5.0, 4.0);
  });

  it('maintains fast toolpath generation time on complex multi-letter inverted crosshatch jobs', () => {
    const textContours = textToContours(
      {
        text: 'OPEN CARVE FORGE',
        fontHeightMm: 36,
        charSpacingMm: 1,
        lineSpacingRatio: 1.25,
        align: 'center',
        arcRadiusMm: 0,
        rotationDeg: 0,
        borderShape: 'none',
        borderMarginMm: 5,
      },
      240,
      140
    ).contours;

    const t0 = performance.now();
    const res = computeJob({
      mode: 'vcarve',
      stockWidthMm: 240,
      stockHeightMm: 140,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      clearanceTool: quarterEndmill,
      cleanupDirection: 'crosshatch',
      origin: 'center',
      contours: textContours,
      invertRaised: {
        enabled: true,
        frameShape: 'rounded_box',
        marginMm: 10,
        cornerRadiusMm: 6,
      },
    });
    const elapsedMs = performance.now() - t0;

    expect(res.segments.length).toBeGreaterThan(100);
    // Indexed polygon AABB acceleration keeps full 2-bit inverted crosshatch generation responsive
    expect(elapsedMs).toBeLessThan(4000);
  });

  it('uses depth-first ping-pong multi-pass on fine stepdowns without multiplying retracts per pass (#41)', () => {
    const fineVBit30 = {
      ...DEFAULT_TOOLS.find((t) => t.id === 'vbit-30')!,
      stepdownMm: 0.5, // 5 passes for 2.5 mm max depth
    };

    // 6 disconnected narrow strokes (1.4 mm wide -> full 2.4+ mm V-carve depth, pure medial axis)
    const shapes: Contour2D[] = Array.from({ length: 6 }, (_, i) => {
      const ox = 15 + (i % 3) * 35;
      const oy = 15 + Math.floor(i / 3) * 35;
      return {
        id: `rect-${i}`,
        closed: true,
        points: [
          { x: ox, y: oy },
          { x: ox + 22, y: oy },
          { x: ox + 22, y: oy + 1.4 },
          { x: ox, y: oy + 1.4 },
        ],
      };
    });

    const job: JobConfig = {
      mode: 'vcarve',
      stockWidthMm: 130,
      stockHeightMm: 90,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 2.5,
      tool: fineVBit30,
      origin: 'bottom_left',
      contours: shapes,
    };

    const singlePassRes = computeJob({
      ...job,
      tool: { ...fineVBit30, stepdownMm: 2.5 },
    });
    const fivePassRes = computeJob(job);

    const singleRetracts = countVerticalRetracts(singlePassRes.segments);
    const fivePassRetracts = countVerticalRetracts(fivePassRes.segments);

    // Depth-first ping-pong finishes all 5 passes per trail in place (previously ~5x retracts!)
    expect(fivePassRetracts).toBeLessThanOrEqual(singleRetracts + 2);
    expect(fivePassRetracts).toBeLessThanOrEqual(8);

    const minZ = Math.min(
      ...fivePassRes.segments
        .filter((s) => s.type === MOVE_FEED)
        .map((s) => Math.min(s.z1, s.z2))
    );
    expect(minZ).toBeLessThan(-2.3);
    assertStrictGrblSafety(fivePassRes.gcode, 5.0, 2.5);
  });

  it('iteratively folds multi-level branching trees into continuous stay-down trails (#41)', () => {
    // Y-shaped branch whose upper arms split again into secondary forks (2-level tree, ~2.0 mm strokes)
    const forkedTree: Contour2D = {
      id: 'antler-tree',
      closed: true,
      points: [
        { x: 49, y: 15 },
        { x: 51, y: 15 },
        { x: 51, y: 30 },
        { x: 57, y: 36 },
        { x: 61, y: 34 },
        { x: 62, y: 35.8 },
        { x: 58.2, y: 37.8 },
        { x: 61, y: 42 },
        { x: 59.2, y: 43 },
        { x: 55.5, y: 37.5 },
        { x: 50, y: 32.5 },
        { x: 44.5, y: 37.5 },
        { x: 40.8, y: 43 },
        { x: 39, y: 42 },
        { x: 41.8, y: 37.8 },
        { x: 38, y: 35.8 },
        { x: 39, y: 34 },
        { x: 43, y: 36 },
        { x: 49, y: 30 },
      ],
    };

    const fineVBit60 = {
      ...vbit60,
      stepdownMm: 0.5, // multi-pass medial carving across all forks
    };

    const res = computeJob({
      mode: 'vcarve',
      stockWidthMm: 100,
      stockHeightMm: 60,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 2.5,
      tool: fineVBit60,
      origin: 'bottom_left',
      contours: [forkedTree],
    });

    // Multi-level tree folds into 1 continuous stay-down path across all Z passes
    expect(countVerticalRetracts(res.segments)).toBeLessThanOrEqual(3);
    assertStrictGrblSafety(res.gcode, 5.0, 2.5);
  });

  it('skips pure-air flatCleared hole rings in vbitRestFloor while preserving real island walls and depth-first linear_x clearing (#41)', () => {
    const fineVBit30 = {
      ...DEFAULT_TOOLS.find((t) => t.id === 'vbit-30')!,
      stepdownMm: 0.5,
    };

    // Wide Bold 'O' ring (outer r=32, real inner island r=14) where 1/16" endmill clears a wide channel
    // between the outer wall and inner island — producing BOTH a real island hole and a flatCleared hole.
    const boldO: Contour2D[] = [
      {
        id: 'outer-o',
        closed: true,
        points: Array.from({ length: 48 }, (_, i) => ({
          x: 60 + 32 * Math.cos((2 * Math.PI * i) / 48),
          y: 60 + 32 * Math.sin((2 * Math.PI * i) / 48),
        })),
      },
      {
        id: 'inner-island',
        closed: true,
        points: Array.from({ length: 48 }, (_, i) => ({
          x: 60 + 14 * Math.cos((2 * Math.PI * i) / 48),
          y: 60 + 14 * Math.sin((2 * Math.PI * i) / 48),
        })),
      },
    ];

    const res = computeJob({
      mode: 'vcarve',
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 2.5,
      tool: fineVBit30,
      clearanceTool: sixteenthEndmill,
      cleanupDirection: 'concentric',
      origin: 'bottom_left',
      contours: boldO,
    });

    expect(res.stepFiles).toHaveLength(2);
    const [flatStep, vbitStep] = res.stepFiles!;
    assertStrictGrblSafety(flatStep.gcode, 5.0, 2.5);
    assertStrictGrblSafety(vbitStep.gcode, 5.0, 2.5);

    // 30° V-bit at 2.5 mm depth has rMax = 0.72 mm -> real outer wall at r ≈ 31.28, real inner island wall at r ≈ 14.72.
    // The 1/16" flatCleared boundary sits ~1.5 mm further inward (~29.9 and ~16.1) inside already-cleared air.
    const vbitFeed = vbitStep.segments.filter((s) => s.type === MOVE_FEED && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 1e-4);
    const radii = vbitFeed.map((s) => Math.hypot((s.x1 + s.x2) / 2 - 60, (s.y1 + s.y2) / 2 - 60));

    // Real inner island wall (r ≈ 14.72) AND outer wall (r ≈ 31.28) MUST be carved
    expect(radii.some((r) => Math.abs(r - 14.72) < 0.35)).toBe(true);
    expect(radii.some((r) => Math.abs(r - 31.28) < 0.35)).toBe(true);

    // Pure-air channel center (r in [17.0, 29.0]) must NOT be air-cut by the V-bit
    const midChannelAirCuts = radii.filter((r) => r > 17.0 && r < 29.0);
    expect(midChannelAirCuts).toHaveLength(0);

    // Total retracts across all 5 Z-passes stay minimal (<= 6) — verify BOTH segments AND emitted .nc G-code!
    const segRetracts = countVerticalRetracts(vbitStep.segments);
    expect(segRetracts).toBeLessThanOrEqual(6);
    const gcodeRetracts = vbitStep.gcode
      .split('\n')
      .map((l) => l.split(';')[0].trim())
      .filter((l) => l === 'G0 Z5.000').length;
    // Initial header G0 Z5.000 + actual retracts (must never explode from 0.001 mm rounding drift)
    expect(gcodeRetracts).toBeLessThanOrEqual(segRetracts + 2);

    // Depth-first multi-region linear_x clearing on 4 separate squares across 5 passes
    const fourSquares: Contour2D[] = [0, 1, 2, 3].map((i) => {
      const ox = 10 + (i % 2) * 55;
      const oy = 10 + Math.floor(i / 2) * 55;
      return {
        id: `sq-${i}`,
        closed: true,
        points: [
          { x: ox, y: oy },
          { x: ox + 30, y: oy },
          { x: ox + 30, y: oy + 30 },
          { x: ox, y: oy + 30 },
        ],
      };
    });
    const linearMulti = computeJob({
      mode: 'vcarve',
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 2.5,
      tool: fineVBit30,
      clearanceTool: sixteenthEndmill,
      cleanupDirection: 'linear_x',
      origin: 'bottom_left',
      contours: fourSquares,
    });
    assertStrictGrblSafety(linearMulti.gcode, 5.0, 2.5);
    // Flat clearance step finishes all 4 pockets depth-first (<= 8 retracts across 5 passes instead of 20+)
    expect(countVerticalRetracts(linearMulti.stepFiles![0].segments)).toBeLessThanOrEqual(8);
  });
});
