import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import {
  cxfFontToContours,
  getBuiltinStickFont,
  parseCxfFont,
} from '../src/cam/importers/cxf';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { JobConfig, MOVE_FEED, TextEngravingParams } from '../src/cam/types';

const BASE_TEXT: TextEngravingParams = {
  text: 'OPEN\nCARVE',
  fontHeightMm: 14,
  lineSpacingRatio: 1.35,
  charSpacingMm: 0.5,
  align: 'center',
  arcRadiusMm: 0,
  arcPlacement: 'top',
  rotationDeg: 0,
  borderShape: 'none',
  borderMarginMm: 5,
  curveToleranceMm: 0.05,
};

describe('Single-Line Stick Font (.cxf / Hershey) Importer', () => {
  it('parses QCAD / F-Engrave .cxf metadata, char/hex glyph headers, L/A/AR strokes, and chains connected segments', () => {
    const sampleCxf = `
# Format: CXF
# Name: Roman Stick Test
# LetterSpacing: 2.5
# WordSpacing: 7.0
# LineSpacingFactor: 1.1

[0041] A
L 0,0,3,9
L 3,9,6,0
L 1.2,3,4.8,3

[#0043]
A 4,4.5,4.5,40,320

[S]
A 3,6.75,2.25,20,270
AR 3,2.25,2.25,90,-160
`;

    const font = parseCxfFont(sampleCxf);
    expect(font.name).toBe('Roman Stick Test');
    expect(font.letterSpacing).toBe(2.5);
    expect(font.wordSpacing).toBe(7.0);
    expect(font.lineSpacingFactor).toBe(1.1);
    expect(font.capHeight).toBeCloseTo(9.0, 5);

    // Glyph A: two connected diagonal lines chained into 1 continuous stroke + 1 crossbar = 2 strokes
    const glyphA = font.glyphs.get('A');
    expect(glyphA).toBeDefined();
    expect(glyphA!.strokes).toHaveLength(2);
    expect(glyphA!.strokes[0]).toHaveLength(3); // (0,0) -> (3,9) -> (6,0)
    expect(glyphA!.width).toBeCloseTo(6.0, 5);

    // Glyph C (from [#0043] hex header): CCW arc flattened into smooth open polyline
    const glyphC = font.glyphs.get('C');
    expect(glyphC).toBeDefined();
    expect(glyphC!.strokes).toHaveLength(1);
    expect(glyphC!.strokes[0].length).toBeGreaterThan(8);

    // Glyph S: A + AR clockwise arc chained smoothly where they meet at (3, 4.5)
    const glyphS = font.glyphs.get('S');
    expect(glyphS).toBeDefined();
    expect(glyphS!.strokes).toHaveLength(1);
    expect(glyphS!.strokes[0].length).toBeGreaterThan(12);
  });

  it('lays out built-in Hershey Simplex text as open centerline strokes with arc, rotation, and closed border support', () => {
    const stick = getBuiltinStickFont();
    expect(stick.name).toContain('Hershey');
    expect(stick.glyphs.size).toBeGreaterThan(60);

    // Straight multi-line text emits only open (closed: false) strokes centered on stock
    const straight = cxfFontToContours(stick, BASE_TEXT, 100, 100);
    expect(straight.length).toBeGreaterThan(10);
    expect(straight.every((c) => c.closed === false)).toBe(true);

    // Verify centering on 100x100 stock
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of straight) {
      for (const p of c.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    expect((minX + maxX) / 2).toBeCloseTo(50, 3);
    expect((minY + maxY) / 2).toBeCloseTo(50, 3);

    // Circular arc + box border produces open strokes plus 1 open closed-loop border contour
    const curvedWithBorder = cxfFontToContours(
      stick,
      {
        ...BASE_TEXT,
        text: 'CNC 2026!',
        arcRadiusMm: 40,
        arcPlacement: 'top',
        rotationDeg: 10,
        borderShape: 'box',
        borderMarginMm: 5,
      },
      120,
      120
    );
    const borders = curvedWithBorder.filter((c) => c.layerId === 'layer-border');
    const letterStrokes = curvedWithBorder.filter((c) => c.layerId !== 'layer-border');
    expect(borders).toHaveLength(1);
    expect(borders[0].id).toBe('text-border-box');
    expect(borders[0].closed).toBe(false);
    expect(borders[0].points).toHaveLength(5);
    expect(borders[0].points[0]).not.toBe(borders[0].points[4]);
    expect(borders[0].points[4].x).toBeCloseTo(borders[0].points[0].x, 9);
    expect(borders[0].points[4].y).toBeCloseTo(borders[0].points[0].y, 9);
    expect(curvedWithBorder.every((c) => c.closed === false)).toBe(true);
    expect(letterStrokes.length).toBeGreaterThan(8);
  });

  it('scores single-line .cxf strokes directly along centerlines without double walls in V-Carve mode', () => {
    // Simple 2-stroke single-line "T" at exact known coordinates
    const simpleCxf = `
# Name: Single Stroke T
[T]
L 0,10,10,10
L 5,10,5,0
`;
    const font = parseCxfFont(simpleCxf);
    const contours = cxfFontToContours(
      font,
      { ...BASE_TEXT, text: 'T', fontHeightMm: 10 },
      100,
      100
    );
    expect(contours).toHaveLength(2);
    expect(contours.every((c) => c.closed === false)).toBe(true);

    const job: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 1.5,
      origin: 'bottom_left',
      tool: { ...DEFAULT_TOOLS[0], stepdownMm: 1.0 }, // 2 passes: -1.0 mm, then -1.5 mm
      mode: 'vcarve',
      contours,
    };

    const result = computeJob(job);
    const cuttingFeedSegs = result.segments.filter(
      (s) => s.type === MOVE_FEED && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.1
    );

    // 2 strokes × 2 Z passes = exactly 4 lateral scoring segments (zero double-wall outlines!)
    expect(cuttingFeedSegs).toHaveLength(4);

    // Verify exact Z depths (-1.0 and -1.5) and exact centerline X/Y coordinates (centered at 50,50)
    const zSet = new Set(cuttingFeedSegs.map((s) => Number(s.z2.toFixed(3))));
    expect(Array.from(zSet).sort((a, b) => a - b)).toEqual([-1.5, -1]);

    // Horizontal top bar of T sits strictly at Y = 55.0 (50 + 5), X from 45 to 55
    const topBarSegs = cuttingFeedSegs.filter(
      (s) => Math.abs(s.y1 - 55) < 1e-4 && Math.abs(s.y2 - 55) < 1e-4
    );
    expect(topBarSegs).toHaveLength(2);
    for (const s of topBarSegs) {
      expect(Math.min(s.x1, s.x2)).toBeCloseTo(45, 4);
      expect(Math.max(s.x1, s.x2)).toBeCloseTo(55, 4);
    }

    // Vertical stem of T sits strictly at X = 50.0, Y from 45 to 55
    const stemSegs = cuttingFeedSegs.filter(
      (s) => Math.abs(s.x1 - 50) < 1e-4 && Math.abs(s.x2 - 50) < 1e-4
    );
    expect(stemSegs).toHaveLength(2);
    for (const s of stemSegs) {
      expect(Math.min(s.y1, s.y2)).toBeCloseTo(45, 4);
      expect(Math.max(s.y1, s.y2)).toBeCloseTo(55, 4);
    }

    // GRBL safety verification
    expect(result.gcode).toContain('G21');
    expect(result.gcode).toContain('G90');
    expect(result.gcode).toContain('G17');
    expect(result.gcode).toContain('M5');
    expect(result.gcode.trim().endsWith('M2 ; Program end')).toBe(true);
  });

  it('scores single-line open strokes cleanly on centerline in Profile mode as well', () => {
    const stick = getBuiltinStickFont();
    const contours = cxfFontToContours(
      stick,
      { ...BASE_TEXT, text: 'HI', fontHeightMm: 12 },
      100,
      100
    );

    const job: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 0.8,
      origin: 'center',
      tool: { ...DEFAULT_TOOLS[0], stepdownMm: 1.0 },
      mode: 'profile',
      contours,
    };

    const result = computeJob(job);
    const lateralCuts = result.segments.filter(
      (s) => s.type === MOVE_FEED && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.05
    );
    expect(lateralCuts.length).toBeGreaterThanOrEqual(4);
    for (const seg of lateralCuts) {
      expect(seg.z1).toBeCloseTo(-0.8, 4);
      expect(seg.z2).toBeCloseTo(-0.8, 4);
    }
    expect(result.gcode).toContain('G21');
    expect(result.gcode).toContain('M5');
  });

  it('scores Single-Line box and circle borders strictly along their perimeter without pocketing the interior in V-Carve mode', () => {
    const stick = getBuiltinStickFont();
    const simpleCxf = `
# Name: Single Stroke I
[I]
L 0,0,0,10
`;
    const simpleFont = parseCxfFont(simpleCxf);

    // 1. Box border around a single vertical stroke "I":
    // Expect exactly 1 letter stroke + 4 box perimeter edges = 5 lateral segments per pass (zero interior pocketing!).
    const boxContours = cxfFontToContours(
      simpleFont,
      { ...BASE_TEXT, text: 'I', fontHeightMm: 10, borderShape: 'box', borderMarginMm: 6 },
      100,
      100
    );
    const boxJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 1.5,
      origin: 'bottom_left',
      tool: { ...DEFAULT_TOOLS[0], stepdownMm: 2.0 },
      mode: 'vcarve',
      contours: boxContours,
    };
    const boxResult = computeJob(boxJob);
    const boxLateral = boxResult.segments.filter(
      (s) => s.type === MOVE_FEED && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.1
    );
    // 1 vertical stroke for "I" + 4 perimeter sides of the box = exactly 5 feed segments
    expect(boxLateral).toHaveLength(5);

    // 2. Circle border around Hershey text: no closed polygons, every cut stays on centerline depth
    const circleContours = cxfFontToContours(
      stick,
      { ...BASE_TEXT, text: 'OK', fontHeightMm: 12, borderShape: 'circle', borderMarginMm: 6 },
      100,
      100
    );
    const circleBorder = circleContours.find((c) => c.id === 'text-border-circle');
    expect(circleBorder).toBeDefined();
    expect(circleBorder!.closed).toBe(false);
    expect(circleBorder!.points[0]).not.toBe(
      circleBorder!.points[circleBorder!.points.length - 1]
    );
    expect(circleBorder!.points[circleBorder!.points.length - 1].x).toBeCloseTo(
      circleBorder!.points[0].x,
      9
    );
    expect(circleBorder!.points[circleBorder!.points.length - 1].y).toBeCloseTo(
      circleBorder!.points[0].y,
      9
    );

    const circleResult = computeJob({
      ...boxJob,
      contours: circleContours,
    });
    expect(circleResult.gcode).toContain('G21');
    expect(circleResult.gcode).toContain('M5');
    // Every cutting segment must stay at the centerline scoring depth (-1.5 mm), with zero flat-floor clearing rings
    const circleCuts = circleResult.segments.filter(
      (s) => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.1 && s.z2 < 0
    );
    expect(circleCuts.length).toBeGreaterThan(5);
    for (const seg of circleCuts) {
      expect(seg.z1).toBeCloseTo(-1.5, 4);
      expect(seg.z2).toBeCloseTo(-1.5, 4);
    }
  });
});
