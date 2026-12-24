import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { getBuiltinCncFont } from '../src/cam/importers/builtinFont';
import { fontToContours, textToContours } from '../src/cam/importers/text';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { Contour2D, JobConfig, TextEngravingParams } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function contoursBounds(contours: Contour2D[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of contours) {
    for (const p of c.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

describe('TTF Text Engraving Engine (opentype.js)', () => {
  const baseParams: TextEngravingParams = {
    text: 'OPEN',
    fontHeightMm: 20,
    lineSpacingRatio: 1.35,
    charSpacingMm: 0,
    align: 'center',
    arcRadiusMm: 0,
    arcPlacement: 'top',
    rotationDeg: 0,
    borderShape: 'none',
    borderMarginMm: 5,
    curveToleranceMm: 0.05,
  };

  it('parses binary .ttf ArrayBuffer via opentype.js and centers contours onto stock', () => {
    const builtinFont = getBuiltinCncFont();
    const ttfArrayBuffer = builtinFont.toArrayBuffer();
    expect(ttfArrayBuffer.byteLength).toBeGreaterThan(1000);

    const { contours, fontFamily } = textToContours(baseParams, 120, 80, ttfArrayBuffer);
    expect(fontFamily).toBe('OpenCarveForge Block');
    // 'O' and 'P' each have outer + inner hole contours, 'E' and 'N' have 1 each => >= 6 contours
    expect(contours.length).toBeGreaterThanOrEqual(6);

    const b = contoursBounds(contours);
    // Centered on 120x80 stock -> center at (60, 40)
    expect(b.cx).toBeCloseTo(60, 2);
    expect(b.cy).toBeCloseTo(40, 2);
    // Cap height ~20mm (including stroke half-width)
    expect(b.height).toBeGreaterThan(16);
    expect(b.height).toBeLessThan(26);
  });

  it('supports multi-line text, character spacing, and left/center/right alignment', () => {
    const multi = textToContours(
      { ...baseParams, text: 'HI\nWORLD', align: 'center' },
      100,
      100
    );
    const single = textToContours({ ...baseParams, text: 'HI' }, 100, 100);
    expect(contoursBounds(multi.contours).height).toBeGreaterThan(
      contoursBounds(single.contours).height * 1.8
    );

    const tight = textToContours({ ...baseParams, text: 'ABC', charSpacingMm: 0 }, 100, 100);
    const wide = textToContours({ ...baseParams, text: 'ABC', charSpacingMm: 4.0 }, 100, 100);
    expect(contoursBounds(wide.contours).width).toBeCloseTo(
      contoursBounds(tight.contours).width + 8.0,
      1
    );
  });

  it('curves text cleanly along top and bottom circular arcs', () => {
    const topArc = textToContours(
      {
        ...baseParams,
        text: 'VCARVE',
        fontHeightMm: 10,
        arcRadiusMm: 35,
        arcPlacement: 'top',
      },
      100,
      100
    );
    expect(topArc.contours.length).toBeGreaterThanOrEqual(6);

    // On a top arch, center glyphs should reach a higher Y than leftmost/rightmost glyphs
    const bTop = contoursBounds(topArc.contours);
    const middlePts = topArc.contours
      .flatMap((c) => c.points)
      .filter((p) => Math.abs(p.x - bTop.cx) < 5);
    const edgePts = topArc.contours
      .flatMap((c) => c.points)
      .filter((p) => Math.abs(p.x - bTop.cx) > bTop.width * 0.38);
    expect(Math.max(...middlePts.map((p) => p.y))).toBeGreaterThan(
      Math.max(...edgePts.map((p) => p.y)) + 1.0
    );

    const bottomArc = textToContours(
      {
        ...baseParams,
        text: 'VCARVE',
        fontHeightMm: 10,
        arcRadiusMm: 35,
        arcPlacement: 'bottom',
      },
      100,
      100
    );
    const bBot = contoursBounds(bottomArc.contours);
    const botMid = bottomArc.contours
      .flatMap((c) => c.points)
      .filter((p) => Math.abs(p.x - bBot.cx) < 5);
    const botEdge = bottomArc.contours
      .flatMap((c) => c.points)
      .filter((p) => Math.abs(p.x - bBot.cx) > bBot.width * 0.38);
    expect(Math.min(...botMid.map((p) => p.y))).toBeLessThan(
      Math.min(...botEdge.map((p) => p.y)) - 1.0
    );
  });

  it('supports rotation and box/circle bounding borders', () => {
    const unrotated = fontToContours(getBuiltinCncFont(), { ...baseParams, text: 'OPEN' }, 100, 100);
    const rotated = fontToContours(
      getBuiltinCncFont(),
      { ...baseParams, text: 'OPEN', rotationDeg: 90 },
      100,
      100
    );
    const b0 = contoursBounds(unrotated);
    const b90 = contoursBounds(rotated);
    expect(b90.height).toBeCloseTo(b0.width, 1);
    expect(b90.width).toBeCloseTo(b0.height, 1);

    const withBox = textToContours(
      { ...baseParams, text: 'HI', borderShape: 'box', borderMarginMm: 5 },
      100,
      100
    );
    expect(withBox.contours.some((c) => c.id === 'text-border-box')).toBe(true);

    const withCircle = textToContours(
      { ...baseParams, text: 'HI', borderShape: 'circle', borderMarginMm: 5 },
      100,
      100
    );
    expect(withCircle.contours.some((c) => c.id === 'text-border-circle')).toBe(true);
  });

  it('runs end-to-end Text -> V-Carve & Prismatic Inlay -> safe GRBL G-code', () => {
    const { contours } = textToContours(
      { ...baseParams, text: 'OK', fontHeightMm: 18 },
      100,
      100
    );

    const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;

    for (const mode of ['vcarve', 'inlay_female_pocket', 'inlay_male_plug'] as const) {
      const job: JobConfig = {
        stockWidthMm: 100,
        stockHeightMm: 100,
        stockThicknessMm: 19,
        safeZMm: 5.0,
        maxCutDepthMm: 5.0,
        origin: 'center',
        tool: vbit60,
        mode,
        inlay: {
          inlayDepthMm: 3.0,
          glueGapMm: 0.4,
          topAirGapMm: 0.8,
          mirrorAxis: 'x',
          useMedialAxis: true,
        },
        contours,
      };

      const res = computeJob(job);
      expect(res.segments.length).toBeGreaterThan(20);
      expect(res.gcode).toContain('G21 ; Millimeters');
      expect(res.gcode).toContain('Origin: center');
      expect(res.gcode).toContain('M5 ; Spindle stop');
      expect(res.gcode.trim().endsWith('M2 ; Program end')).toBe(true);
    }
  });

  it('defaults projectStore textParams to "OPEN\\nCARVE\\nFORGE" and fits inside default 100x100mm stock', () => {
    const { textParams, job } = useProjectStore.getState();
    expect(textParams.text).toBe('OPEN\nCARVE\nFORGE');
    const { contours } = textToContours(textParams, job.stockWidthMm, job.stockHeightMm);
    expect(contours.length).toBeGreaterThan(10);
    for (const c of contours) {
      for (const p of c.points) {
        expect(p.x).toBeGreaterThan(0);
        expect(p.x).toBeLessThan(job.stockWidthMm);
        expect(p.y).toBeGreaterThan(0);
        expect(p.y).toBeLessThan(job.stockHeightMm);
      }
    }
  });
});
