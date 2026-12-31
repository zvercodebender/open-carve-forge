import { describe, expect, it } from 'vitest';
import { getContourBounds } from '../src/cam/cad';
import { computeJob } from '../src/cam/engine';
import {
  MAX_BITMAP_TRACE_DIMENSION,
  traceBitmapToContours,
} from '../src/cam/importers/bitmap';
import {
  MAX_DXF_CONTOURS,
  MAX_DXF_INSERT_ARRAY_AXIS,
  parseDxf,
  parseDxfToContours,
} from '../src/cam/importers/dxf';
import { fitContoursToStock } from '../src/cam/importers/svg';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { JobConfig, Point2D } from '../src/cam/types';

function signedArea(pts: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    a += p1.x * p2.y - p2.x * p1.y;
  }
  return a * 0.5;
}

function assertGrblSafe(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode.trim().split('\n');
  expect(gcode).toContain('G21');
  expect(gcode).toContain('G90');
  expect(gcode).toContain('G17');
  expect(gcode).toMatch(/M3 S\d+/);
  expect(gcode).toMatch(/^M5\b/m);
  expect(lines[lines.length - 1]).toMatch(/^M2\b/);
  expect(gcode).not.toContain('G64');

  let curZ = safeZMm;
  let curX = 0;
  let curY = 0;
  let minZ = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('(') || line.startsWith(';')) continue;
    const xM = line.match(/X(-?\d+(?:\.\d+)?)/);
    const yM = line.match(/Y(-?\d+(?:\.\d+)?)/);
    const zM = line.match(/Z(-?\d+(?:\.\d+)?)/);
    const nextX = xM ? Number(xM[1]) : curX;
    const nextY = yM ? Number(yM[1]) : curY;
    const nextZ = zM ? Number(zM[1]) : curZ;

    if (line.startsWith('G0 ')) {
      const lateral = Math.hypot(nextX - curX, nextY - curY) > 1e-4;
      if (lateral) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 1e-4);
        expect(nextZ).toBeGreaterThanOrEqual(safeZMm - 1e-4);
      }
    }
    if (nextZ < minZ) minZ = nextZ;
    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }

  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.001);
}

describe('Pure TypeScript DXF Vector Importer', () => {
  it('converts $INSUNITS (inches -> mm) and stitches LINE + ARC entities into a closed slot', () => {
    // 2" wide total x 1" tall stadium slot built from 2 LINEs + 2 semicircular ARCs
    // Left arc center (0.5, 0.5) r=0.5 from 90° to 270°, right arc center (1.5, 0.5) r=0.5 from 270° to 90°
    const dxf = [
      '0', 'SECTION',
      '2', 'HEADER',
      '9', '$INSUNITS',
      '70', '1',
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'LINE',
      '8', 'Cutout',
      '10', '0.5', '20', '0.0',
      '11', '1.5', '21', '0.0',
      '0', 'ARC',
      '8', 'Cutout',
      '10', '1.5', '20', '0.5',
      '40', '0.5',
      '50', '270', '51', '90',
      '0', 'LINE',
      '8', 'Cutout',
      '10', '1.5', '20', '1.0',
      '11', '0.5', '21', '1.0',
      '0', 'ARC',
      '8', 'Cutout',
      '10', '0.5', '20', '0.5',
      '40', '0.5',
      '50', '90', '51', '270',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');

    const res = parseDxf(dxf, { curveToleranceMm: 0.05 });
    expect(res.unitScaleMm).toBeCloseTo(25.4, 5);
    expect(res.unitName).toBe('inches');
    expect(res.layers).toEqual(['Cutout']);
    expect(res.contours).toHaveLength(1);
    expect(res.contours[0].closed).toBe(true);
    expect(res.contours[0].layerId).toBe('Cutout');

    const bounds = getContourBounds(res.contours[0])!;
    // 2.0 in = 50.8 mm wide, 1.0 in = 25.4 mm tall
    expect(bounds.width).toBeCloseTo(50.8, 1);
    expect(bounds.height).toBeCloseTo(25.4, 1);
  });

  it('parses LWPOLYLINE with bulge arcs, classic POLYLINE, CIRCLE, ELLIPSE, and NURBS SPLINE', () => {
    const dxf = [
      '0', 'SECTION',
      '2', 'HEADER',
      '9', '$INSUNITS',
      '70', '4',
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'ENTITIES',
      // Closed LWPOLYLINE D-shape with bulge=1.0 semicircle on right side
      '0', 'LWPOLYLINE',
      '8', 'Shapes',
      '70', '1',
      '10', '0', '20', '0',
      '10', '10', '20', '0', '42', '1.0',
      '10', '10', '20', '20',
      '10', '0', '20', '20',
      // Classic R12 POLYLINE triangle
      '0', 'POLYLINE',
      '8', 'Legacy',
      '70', '1',
      '0', 'VERTEX', '10', '30', '20', '0',
      '0', 'VERTEX', '10', '45', '20', '0',
      '0', 'VERTEX', '10', '37.5', '20', '15',
      '0', 'SEQEND',
      // CIRCLE radius 8
      '0', 'CIRCLE',
      '8', 'Holes',
      '10', '60', '20', '10', '40', '8',
      // ELLIPSE major=10, ratio=0.5 (minor=5)
      '0', 'ELLIPSE',
      '8', 'Holes',
      '10', '80', '20', '10',
      '11', '10', '21', '0',
      '40', '0.5',
      '41', '0', '42', String(Math.PI * 2),
      // Cubic B-spline (open curve)
      '0', 'SPLINE',
      '8', 'Curves',
      '70', '0',
      '71', '3',
      '40', '0', '40', '0', '40', '0', '40', '0',
      '40', '1', '40', '1', '40', '1', '40', '1',
      '10', '0', '20', '30',
      '10', '10', '20', '50',
      '10', '20', '20', '10',
      '10', '30', '20', '30',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');

    const contours = parseDxfToContours(dxf, { curveToleranceMm: 0.05 });
    expect(contours).toHaveLength(5);

    // 1. D-shape LWPOLYLINE: semicircle bulge=1 extends X to 10 + 10 = 20mm
    const dShape = contours.find((c) => c.layerId === 'Shapes')!;
    expect(dShape.closed).toBe(true);
    expect(dShape.points.length).toBeGreaterThan(10);
    const dBounds = getContourBounds(dShape)!;
    expect(dBounds.minX).toBeCloseTo(0, 2);
    expect(dBounds.maxX).toBeCloseTo(20, 1);
    expect(dBounds.height).toBeCloseTo(20, 2);

    // 2. Classic POLYLINE triangle
    const tri = contours.find((c) => c.layerId === 'Legacy')!;
    expect(tri.closed).toBe(true);
    expect(tri.points).toHaveLength(3);

    // 3. CIRCLE & ELLIPSE on layer 'Holes'
    const holes = contours.filter((c) => c.layerId === 'Holes');
    expect(holes).toHaveLength(2);
    const circleBounds = getContourBounds(holes[0])!;
    expect(circleBounds.width).toBeCloseTo(16, 1);
    expect(circleBounds.height).toBeCloseTo(16, 1);

    const ellipseBounds = getContourBounds(holes[1])!;
    expect(ellipseBounds.width).toBeCloseTo(20, 1);
    expect(ellipseBounds.height).toBeCloseTo(10, 1);

    // 4. Cubic SPLINE starts at (0,30) and ends at (30,30)
    const spline = contours.find((c) => c.layerId === 'Curves')!;
    expect(spline.points.length).toBeGreaterThan(8);
    expect(spline.points[0].x).toBeCloseTo(0, 3);
    expect(spline.points[0].y).toBeCloseTo(30, 3);
    expect(spline.points[spline.points.length - 1].x).toBeCloseTo(30, 3);
    expect(spline.points[spline.points.length - 1].y).toBeCloseTo(30, 3);
  });

  it('expands BLOCKS via INSERT with translation, rotation, scaling, and layer inheritance', () => {
    const dxf = [
      '0', 'SECTION',
      '2', 'BLOCKS',
      '0', 'BLOCK',
      '2', 'TAB_RECT',
      '10', '0', '20', '0',
      '0', 'LWPOLYLINE',
      '8', '0',
      '70', '1',
      '10', '0', '20', '0',
      '10', '10', '20', '0',
      '10', '10', '20', '4',
      '10', '0', '20', '4',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'INSERT',
      '8', 'Engrave',
      '2', 'TAB_RECT',
      '10', '50', '20', '50',
      '41', '2', '42', '2',
      '50', '90',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');

    const contours = parseDxfToContours(dxf);
    expect(contours).toHaveLength(1);
    // Block entity on layer '0' inherits INSERT layer 'Engrave'
    expect(contours[0].layerId).toBe('Engrave');

    // Original 10x4 scaled 2x -> 20x8, rotated +90° CCW -> width 8, height 20
    const b = getContourBounds(contours[0])!;
    expect(b.width).toBeCloseTo(8, 3);
    expect(b.height).toBeCloseTo(20, 3);
    expect(b.minX).toBeCloseTo(42, 3);
    expect(b.minY).toBeCloseTo(50, 3);

    // Verify DXF contour runs cleanly through computeJob with valid GRBL output
    const fitted = fitContoursToStock(contours, 100, 100, 10);
    const job: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      origin: 'center',
      tool: DEFAULT_TOOLS[0],
      mode: 'vcarve',
      contours: fitted,
    };
    const result = computeJob(job);
    expect(result.segments.length).toBeGreaterThan(0);
    assertGrblSafe(result.gcode, job.safeZMm, job.maxCutDepthMm);
  });

  it('guards against cyclic BLOCK/INSERT graphs, oversized INSERT arrays, and exponential block bombs', () => {
    // 1. Cyclic blocks A -> B -> A must short-circuit cleanly while preserving valid sibling reuse
    const cyclicDxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'BLK_A', '10', '0', '20', '0',
      '0', 'CIRCLE', '8', 'A', '10', '0', '20', '0', '40', '5',
      '0', 'INSERT', '8', 'A', '2', 'BLK_B', '10', '10', '20', '0',
      '0', 'ENDBLK',
      '0', 'BLOCK', '2', 'BLK_B', '10', '0', '20', '0',
      '0', 'CIRCLE', '8', 'B', '10', '0', '20', '0', '40', '3',
      '0', 'INSERT', '8', 'B', '2', 'BLK_A', '10', '10', '20', '0',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Two sibling INSERTs of BLK_A -> each emits A + B = 4 circles total (cycle back to A skipped)
      '0', 'INSERT', '8', '0', '2', 'BLK_A', '10', '0', '20', '0',
      '0', 'INSERT', '8', '0', '2', 'BLK_A', '10', '50', '20', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const cyclicContours = parseDxfToContours(cyclicDxf);
    expect(cyclicContours).toHaveLength(4);

    // 2. Oversized INSERT cols/rows array must throw cleanly
    const hugeGridDxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'DOT', '10', '0', '20', '0',
      '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '40', '1',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'DOT',
      '10', '0', '20', '0',
      '70', String(MAX_DXF_INSERT_ARRAY_AXIS + 10),
      '71', '2',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    expect(() => parseDxfToContours(hugeGridDxf)).toThrow(/INSERT "DOT" array.*explode/i);

    // 3. Exponential nested block amplification bomb (16^4 = 65,536 squares > MAX_DXF_CONTOURS)
    const bombLines: string[] = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'LEAF', '10', '0', '20', '0',
      '0', 'LWPOLYLINE', '8', '0', '70', '1',
      '10', '0', '20', '0',
      '10', '1', '20', '0',
      '10', '1', '20', '1',
      '10', '0', '20', '1',
      '0', 'ENDBLK',
    ];
    const levels = ['L1', 'L2', 'L3', 'L4'];
    let prev = 'LEAF';
    for (const lvl of levels) {
      bombLines.push('0', 'BLOCK', '2', lvl, '10', '0', '20', '0');
      bombLines.push('0', 'INSERT', '8', '0', '2', prev, '10', '0', '20', '0', '70', '4', '71', '4');
      bombLines.push('0', 'ENDBLK');
      prev = lvl;
    }
    bombLines.push(
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'L4', '10', '0', '20', '0',
      '0', 'ENDSEC', '0', 'EOF'
    );
    expect(65536).toBeGreaterThan(MAX_DXF_CONTOURS);
    expect(() => parseDxfToContours(bombLines.join('\n'))).toThrow(/contour count exceeds/i);
  });
});

describe('Pure TypeScript Bitmap / Image Contour Tracer', () => {
  it('traces a filled dark square on white background into a centered closed CCW contour', () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(255); // solid white

    // Draw dark square [16, 48) x [16, 48)
    for (let y = 16; y < 48; y++) {
      for (let x = 16; x < 48; x++) {
        const off = (y * w + x) * 4;
        rgba[off] = 10;
        rgba[off + 1] = 10;
        rgba[off + 2] = 10;
        rgba[off + 3] = 255;
      }
    }

    const contours = traceBitmapToContours(
      { width: w, height: h, data: rgba, format: 'rgba' },
      {
        threshold: 128,
        invert: false,
        despeckleMinAreaPx: 4,
        smoothingIterations: 0,
        simplifyToleranceMm: 0.1,
        targetWidthMm: 64,
      },
      100,
      100
    );

    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
    expect(contours[0].layerId).toBe('layer-traced');
    // Outer contour must be counter-clockwise (+area in CNC +Y up)
    expect(signedArea(contours[0].points)).toBeGreaterThan(0);

    const b = getContourBounds(contours[0])!;
    expect(b.width).toBeCloseTo(32, 0);
    expect(b.height).toBeCloseTo(32, 0);
    expect(b.cx).toBeCloseTo(50, 1);
    expect(b.cy).toBeCloseTo(50, 1);
  });

  it('traces ring/donut artwork into an outer CCW boundary and inner CW hole, and despeckles noise', () => {
    const w = 100;
    const h = 100;
    const gray = new Uint8Array(w * h).fill(255);

    // Draw black donut centered at (50, 50): outer radius 36, inner hole radius 16
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const r = Math.hypot(x - 50, y - 50);
        if (r <= 36 && r >= 16) {
          gray[y * w + x] = 0;
        }
      }
    }

    // Inject 2-pixel noise speckle in corner (should be removed by despeckleMinAreaPx: 9)
    gray[5 * w + 5] = 0;
    gray[5 * w + 6] = 0;

    const contours = traceBitmapToContours(
      { width: w, height: h, data: gray, format: 'gray' },
      {
        threshold: 128,
        invert: false,
        despeckleMinAreaPx: 9,
        smoothingIterations: 2,
        simplifyToleranceMm: 0.15,
        targetWidthMm: 80,
      },
      100,
      100
    );

    expect(contours).toHaveLength(2);
    const areas = contours.map((c) => signedArea(c.points)).sort((a, b) => b - a);
    // Largest magnitude positive area = CCW outer circle; negative area = CW inner hole
    expect(areas[0]).toBeGreaterThan(1000);
    expect(areas[1]).toBeLessThan(-100);
  });

  it('handles transparent PNG alpha compositing, invert mode, and emits safe V-carve & inlay G-code', () => {
    const w = 60;
    const h = 60;
    const rgba = new Uint8ClampedArray(w * h * 4); // starts all transparent (RGBA = 0,0,0,0)

    // Draw opaque black rectangle [15, 45) x [20, 40) on transparent background
    for (let y = 20; y < 40; y++) {
      for (let x = 15; x < 45; x++) {
        const off = (y * w + x) * 4;
        rgba[off] = 0;
        rgba[off + 1] = 0;
        rgba[off + 2] = 0;
        rgba[off + 3] = 255;
      }
    }

    const normal = traceBitmapToContours(
      { width: w, height: h, data: rgba, format: 'rgba' },
      {
        threshold: 128,
        invert: false,
        despeckleMinAreaPx: 4,
        smoothingIterations: 1,
        simplifyToleranceMm: 0.15,
        targetWidthMm: 60,
      },
      100,
      100
    );
    expect(normal).toHaveLength(1);
    const nb = getContourBounds(normal[0])!;
    expect(nb.width).toBeGreaterThan(nb.height * 1.3);

    // Inverted mode treats transparent (composited white) background as foreground with the black rect as a hole
    const inverted = traceBitmapToContours(
      { width: w, height: h, data: rgba, format: 'rgba' },
      {
        threshold: 128,
        invert: true,
        despeckleMinAreaPx: 4,
        smoothingIterations: 0,
        simplifyToleranceMm: 0.15,
        targetWidthMm: 60,
      },
      100,
      100
    );
    expect(inverted).toHaveLength(2);

    // End-to-end V-carve & prismatic male inlay GRBL safety check on traced contours
    const baseJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 6,
      origin: 'center',
      tool: DEFAULT_TOOLS[0],
      mode: 'vcarve',
      inlay: {
        inlayDepthMm: 4.0,
        glueGapMm: 0.5,
        topAirGapMm: 1.0,
        mirrorAxis: 'x',
      },
      contours: normal,
    };

    const vcarveRes = computeJob(baseJob);
    expect(vcarveRes.segments.length).toBeGreaterThan(0);
    assertGrblSafe(vcarveRes.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);

    const maleInlayRes = computeJob({ ...baseJob, mode: 'inlay_male_plug' });
    expect(maleInlayRes.segments.length).toBeGreaterThan(0);
    assertGrblSafe(maleInlayRes.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);
  });

  it('rejects oversized bitmap dimensions and truncated pixel buffers cleanly', () => {
    expect(() =>
      traceBitmapToContours({
        width: MAX_BITMAP_TRACE_DIMENSION + 1,
        height: 16,
        data: new Uint8Array(64),
        format: 'gray',
      })
    ).toThrow(/width 4,097px.*exceed maximum allowed 4,096px per axis/i);

    expect(() =>
      traceBitmapToContours({
        width: 32,
        height: 32,
        data: new Uint8Array(100),
        format: 'rgba',
      })
    ).toThrow(/Invalid RGBA bitmap buffer length for 32×32 image: expected at least 4,096 bytes, got 100 bytes/i);

    expect(() =>
      traceBitmapToContours({
        width: 32,
        height: 32,
        data: new Uint8Array(100),
        format: 'gray',
      })
    ).toThrow(/Invalid grayscale bitmap buffer length for 32×32 image: expected at least 1,024 bytes, got 100 bytes/i);

    expect(() =>
      traceBitmapToContours({
        width: 32,
        height: 32,
        data: new Uint8Array(100),
      })
    ).toThrow(/expected 1,024 bytes \(grayscale\) or 4,096 bytes \(RGBA\)/i);
  });
});
