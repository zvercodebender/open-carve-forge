import { describe, expect, it } from 'vitest';
import { fitArcsToSegments, segmentLengthMm, tessellateArcSegment } from '../src/cam/arcs';
import { computeJob } from '../src/cam/engine';
import { parseSvgToContours } from '../src/cam/importers/svg';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { simulateStockCarving } from '../src/cam/simulation';
import { Contour2D, JobConfig, MOVE_ARC, MOVE_FEED, Point2D, ToolpathSegment } from '../src/cam/types';

function makeCircleContour(
  id: string,
  cx: number,
  cy: number,
  r: number,
  segments = 72
): Contour2D {
  const points: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    points.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return { id, closed: true, points };
}

function makeRectContour(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number
): Contour2D {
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

/**
 * Verifies GRBL 1.1+ safety AND strict Error-33 arc validity (`|rStart - rEnd| <= 0.005 mm`)
 * on every emitted `G2`/`G3` arc move in the G-code file.
 */
function assertGrblAndArcsValid(
  gcode: string,
  safeZMm: number,
  maxCutDepthMm: number
): { arcLines: number; helicalArcLines: number; totalLines: number } {
  const lines = gcode.trim().split('\n');
  expect(gcode).toContain('G21');
  expect(gcode).toContain('G90');
  expect(gcode).toContain('G17');
  expect(gcode).toMatch(/M3 S\d+/);
  expect(gcode).toMatch(/^M5\b/m);
  expect(lines[lines.length - 1]).toMatch(/^M2\b/);
  expect(gcode).not.toContain('G64');

  let curX = 0;
  let curY = 0;
  let curZ = safeZMm;
  let minZ = 0;
  let arcLines = 0;
  let helicalArcLines = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('(') || line.startsWith(';')) continue;

    const xM = line.match(/X(-?\d+(?:\.\d+)?)/);
    const yM = line.match(/Y(-?\d+(?:\.\d+)?)/);
    const zM = line.match(/Z(-?\d+(?:\.\d+)?)/);
    const iM = line.match(/I(-?\d+(?:\.\d+)?)/);
    const jM = line.match(/J(-?\d+(?:\.\d+)?)/);

    const nextX = xM ? Number(xM[1]) : curX;
    const nextY = yM ? Number(yM[1]) : curY;
    const nextZ = zM ? Number(zM[1]) : curZ;

    if (line.startsWith('G0 ')) {
      const lateral = Math.hypot(nextX - curX, nextY - curY) > 1e-4;
      if (lateral) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 1e-4);
        expect(nextZ).toBeGreaterThanOrEqual(safeZMm - 1e-4);
      }
    } else if (line.startsWith('G2 ') || line.startsWith('G3 ')) {
      arcLines++;
      expect(iM).not.toBeNull();
      expect(jM).not.toBeNull();
      const iv = Number(iM![1]);
      const jv = Number(jM![1]);
      const cx = curX + iv;
      const cy = curY + jv;
      const rStart = Math.hypot(iv, jv);
      const rEnd = Math.hypot(nextX - cx, nextY - cy);
      // GRBL 1.1+ Error 33 check: arc start & end radii must agree within 0.005 mm
      expect(rStart).toBeGreaterThanOrEqual(0.05);
      expect(Math.abs(rStart - rEnd)).toBeLessThanOrEqual(0.005);

      if (nextZ < curZ - 1e-4) {
        helicalArcLines++;
      }
    }

    if (nextZ < minZ) minZ = nextZ;
    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }

  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.001);
  return { arcLines, helicalArcLines, totalLines: lines.length };
}

describe('G2/G3 Tangent Circular Arc Fitting', () => {
  it('compresses curved SVG rounded-rectangle toolpaths into G2/G3 arcs and shrinks .nc line count', () => {
    const svg = `
      <svg viewBox="0 0 100 100" width="100mm" height="100mm">
        <rect x="20" y="20" width="60" height="60" rx="15" ry="15" />
      </svg>
    `;
    const contours = parseSvgToContours(svg, 0.03);
    expect(contours).toHaveLength(1);

    const baseJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      origin: 'center',
      tool: DEFAULT_TOOLS[2], // 1/4" end mill
      mode: 'profile',
      helicalEntry: false,
      contours,
    };

    const linearOnly = computeJob({ ...baseJob, arcFitting: { enabled: false } });
    const withArcs = computeJob({ ...baseJob, arcFitting: { enabled: true, toleranceMm: 0.03 } });

    const linearStats = assertGrblAndArcsValid(linearOnly.gcode, 5, 4);
    const arcStats = assertGrblAndArcsValid(withArcs.gcode, 5, 4);

    expect(linearStats.arcLines).toBe(0);
    expect(arcStats.arcLines).toBeGreaterThanOrEqual(8); // 4 rounded corners x 2 passes
    // Arc fitting must significantly reduce G-code line count
    expect(arcStats.totalLines).toBeLessThan(linearStats.totalLines * 0.6);
  });

  it('preserves sharp 90° square corners without falsely fitting arcs', () => {
    const square = makeRectContour('sq', 20, 20, 60, 60);
    const pts = square.points;
    const rawFeed: ToolpathSegment[] = pts.map((p, i) => {
      const next = pts[(i + 1) % pts.length];
      return {
        type: MOVE_FEED,
        x1: p.x,
        y1: p.y,
        z1: -2,
        x2: next.x,
        y2: next.y,
        z2: -2,
        feedRate: 1000,
      };
    });

    const fitted = fitArcsToSegments(rawFeed, { enabled: true, toleranceMm: 0.03 });
    expect(fitted.every((s) => s.type === MOVE_FEED)).toBe(true);
    expect(fitted).toHaveLength(4);
  });

  it('accurately computes true arc/helical path length and tessellates MOVE_ARC chords', () => {
    // 180° helical arc of radius 10 mm descending 2 mm -> length = sqrt((pi*10)^2 + 4)
    const arcSeg: ToolpathSegment = {
      type: MOVE_ARC,
      x1: 60,
      y1: 50,
      z1: 0,
      x2: 40,
      y2: 50,
      z2: -2,
      cx: 50,
      cy: 50,
      clockwise: false,
      feedRate: 600,
    };

    const expectedLen = Math.hypot(Math.PI * 10, 2);
    expect(segmentLengthMm(arcSeg)).toBeCloseTo(expectedLen, 4);

    const chords = tessellateArcSegment(arcSeg, 0.05);
    expect(chords.length).toBeGreaterThan(8);
    expect(chords[0].x1).toBeCloseTo(60, 5);
    expect(chords[0].z1).toBeCloseTo(0, 5);
    expect(chords[chords.length - 1].x2).toBeCloseTo(40, 5);
    expect(chords[chords.length - 1].z2).toBeCloseTo(-2, 5);
    // Midpoint of CCW top semicircle sits near (50, 60, -1)
    const mid = chords[Math.floor(chords.length / 2)];
    expect(mid.y1).toBeGreaterThan(58);
  });
});

describe('Helical Ramp Entries for Circular Pockets & Tight Plunge Zones', () => {
  it('emits 3D helical G2/G3 entries on circular pockets and carves full bore depth in simulation', () => {
    const bore = makeCircleContour('bore-30mm', 50, 50, 15, 72);
    const job: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 6,
      origin: 'center',
      tool: DEFAULT_TOOLS[2], // 6.35mm end mill
      mode: 'pocket',
      helicalEntry: true,
      arcFitting: { enabled: true },
      contours: [bore],
    };

    const result = computeJob(job);
    const stats = assertGrblAndArcsValid(result.gcode, 5, 6);

    expect(stats.arcLines).toBeGreaterThan(6);
    expect(stats.helicalArcLines).toBeGreaterThan(2);
    expect(result.moveTypeBuffer.some((f) => f === MOVE_ARC)).toBe(true);

    // Verify 3D stock carving simulation sweeps tessellated helical/arc moves cleanly
    const sim = simulateStockCarving(
      job,
      [{ tool: job.tool, segments: result.segments }],
      80
    );
    const centerIdx = Math.floor(sim.height / 2) * sim.width + Math.floor(sim.width / 2);
    const cornerIdx = 2 * sim.width + 2;
    expect(sim.heights[centerIdx]).toBeCloseTo(-6.0, 1);
    expect(sim.heights[cornerIdx]).toBeCloseTo(0.0, 4);
  });

  it('uses safe inscribed helical entry in tight plunge zones without gouging walls or islands', () => {
    // Tight 12x12mm square pocket with 6.35mm end mill -> tool-center square is 5.65x5.65mm (perimeter ~22.6mm < 5° ramp)
    const tightPocket = makeRectContour('tight-sq', 44, 44, 12, 12);
    const tightJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 6,
      origin: 'bottom_left',
      tool: DEFAULT_TOOLS[2], // 6.35mm end mill (R = 3.175mm)
      mode: 'pocket',
      helicalEntry: true,
      contours: [tightPocket],
    };

    const tightRes = computeJob(tightJob);
    const tightStats = assertGrblAndArcsValid(tightRes.gcode, 5, 6);
    expect(tightStats.helicalArcLines).toBeGreaterThan(0);

    // Every cutting/arc coordinate must stay strictly inside legal tool-center domain [47.175, 52.825]
    for (const seg of tightRes.segments) {
      if (seg.type === MOVE_ARC) {
        const chords = tessellateArcSegment(seg, 0.05);
        for (const ch of chords) {
          expect(ch.x1).toBeGreaterThanOrEqual(47.1);
          expect(ch.x1).toBeLessThanOrEqual(52.9);
          expect(ch.y1).toBeGreaterThanOrEqual(47.1);
          expect(ch.y1).toBeLessThanOrEqual(52.9);
        }
      }
    }

    // Annular pocket WITH central island must never gouge the island
    const outerCircle = makeCircleContour('outer', 50, 50, 25, 72);
    const innerIsland = makeCircleContour('island', 50, 50, 12, 72);
    const islandJob: JobConfig = {
      ...tightJob,
      contours: [outerCircle, innerIsland],
    };
    const islandRes = computeJob(islandJob);
    assertGrblAndArcsValid(islandRes.gcode, 5, 6);

    const toolRadius = islandJob.tool.diameterMm / 2;
    for (const seg of islandRes.segments) {
      if (seg.type === MOVE_ARC || seg.type === MOVE_FEED) {
        if (Math.min(seg.z1, seg.z2) >= -0.01) continue;
        const expanded = seg.type === MOVE_ARC ? tessellateArcSegment(seg, 0.1) : [seg];
        for (const ch of expanded) {
          const rCenter = Math.hypot(ch.x2 - 50, ch.y2 - 50);
          // Tool center must stay outside island radius + toolRadius (12 + 3.175 = 15.175mm)
          expect(rCenter).toBeGreaterThanOrEqual(12 + toolRadius - 0.15);
          // And inside outer radius - toolRadius (25 - 3.175 = 21.825mm)
          expect(rCenter).toBeLessThanOrEqual(25 - toolRadius + 0.15);
        }
      }
    }
  });
});
