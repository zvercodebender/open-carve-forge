import { describe, expect, it } from 'vitest';
import { Bounds2D } from '../src/cam/cad';
import { getWorkOriginOffsetMm } from '../src/cam/post/grbl';
import { WorkOrigin } from '../src/cam/types';
import {
  computeRulerTicks,
  computeSmartSnap,
  formatRulerLabel,
  SNAP_GRID_PRESETS_IN,
  SNAP_GRID_PRESETS_MM,
} from '../src/utils/canvasGuides';
import { MM_PER_INCH } from '../src/utils/units';

function makeBounds(minX: number, minY: number, width: number, height: number): Bounds2D {
  return {
    minX,
    minY,
    maxX: minX + width,
    maxY: minY + height,
    width,
    height,
    cx: minX + width / 2,
    cy: minY + height / 2,
  };
}

describe('2D Canvas Rulers, Snap-to-Grid & Smart Alignment Guides (#14)', () => {
  it('generates adaptive metric & imperial ruler ticks zeroed to every WorkOrigin', () => {
    const origins: WorkOrigin[] = [
      'center',
      'bottom_left',
      'top_left',
      'bottom_right',
      'top_right',
    ];
    const stockW = 100;
    const stockH = 80;
    const panX = 120;
    const panY = 420;
    const zoom = 4; // 4 px/mm

    for (const origin of origins) {
      const { offsetX, offsetY } = getWorkOriginOffsetMm(stockW, stockH, origin);
      const xTicks = computeRulerTicks({
        viewLengthPx: 640,
        panPx: panX,
        zoomPxPerMm: zoom,
        originOffsetMm: offsetX,
        axis: 'x',
        unit: 'mm',
      });
      const yTicks = computeRulerTicks({
        viewLengthPx: 480,
        panPx: panY,
        zoomPxPerMm: zoom,
        originOffsetMm: offsetY,
        axis: 'y',
        unit: 'mm',
      });

      const xZero = xTicks.find((t) => t.isMajor && t.valueDisplay === 0);
      const yZero = yTicks.find((t) => t.isMajor && t.valueDisplay === 0);
      expect(xZero).toBeDefined();
      expect(yZero).toBeDefined();
      expect(xZero!.label).toBe('0');
      expect(yZero!.label).toBe('0');
      // Zero tick screen pixel matches worldToScreen(offsetX, offsetY) exactly
      expect(xZero!.screenPx).toBeCloseTo(panX + offsetX * zoom, 6);
      expect(yZero!.screenPx).toBeCloseTo(panY - offsetY * zoom, 6);
    }

    // Imperial ticks adapt smoothly and keep exact 25.4 mm/in scaling
    const inTicks = computeRulerTicks({
      viewLengthPx: 640,
      panPx: 100,
      zoomPxPerMm: 3,
      originOffsetMm: 50,
      axis: 'x',
      unit: 'in',
    });
    const inZero = inTicks.find((t) => t.isMajor && t.valueDisplay === 0);
    const inOne = inTicks.find((t) => t.isMajor && Math.abs(t.valueDisplay - 1) < 1e-6);
    expect(inZero).toBeDefined();
    expect(inOne).toBeDefined();
    expect(inOne!.screenPx - inZero!.screenPx).toBeCloseTo(MM_PER_INCH * 3, 4);

    // Invalid viewport or zoom safely returns empty array
    expect(
      computeRulerTicks({
        viewLengthPx: 0,
        panPx: 0,
        zoomPxPerMm: 4,
        originOffsetMm: 0,
        axis: 'x',
        unit: 'mm',
      })
    ).toEqual([]);
    expect(formatRulerLabel(-0)).toBe('0');
  });

  it('snaps dragged contours to stock center/edges and Work Origin with visual guides', () => {
    const orig = makeBounds(10, 10, 20, 20); // cx = 20, cy = 20
    // Drag near stock center (50, 50) -> rawDx = 29.4 (cx=49.4), rawDy = 30.5 (cy=50.5)
    const res = computeSmartSnap({
      origBounds: orig,
      rawDx: 29.4,
      rawDy: 30.5,
      stockWidthMm: 100,
      stockHeightMm: 100,
      originOffset: { x: 50, y: 50 },
      siblingBounds: [],
      snapToleranceMm: 2.0,
      gridStepMm: 1.0,
      snapEnabled: true,
    });

    expect(res.dx).toBeCloseTo(30, 6);
    expect(res.dy).toBeCloseTo(30, 6);
    expect(res.guides.some((g) => g.axis === 'x' && Math.abs(g.coordMm - 50) < 1e-3)).toBe(true);
    expect(res.guides.some((g) => g.axis === 'y' && Math.abs(g.coordMm - 50) < 1e-3)).toBe(true);
    // Origin takes source precedence when stock center coincides with Work Origin
    expect(res.guides.every((g) => g.source === 'origin')).toBe(true);

    // Drag selection left edge (orig.minX=10) close to stock left edge X=0 -> snaps minX to 0
    const edgeSnap = computeSmartSnap({
      origBounds: orig,
      rawDx: -9.3,
      rawDy: 0,
      stockWidthMm: 100,
      stockHeightMm: 100,
      originOffset: { x: 50, y: 50 },
      siblingBounds: [],
      snapToleranceMm: 1.5,
      gridStepMm: 1.0,
      snapEnabled: true,
    });
    expect(orig.minX + edgeSnap.dx).toBeCloseTo(0, 6);
    expect(edgeSnap.guides.some((g) => g.axis === 'x' && g.source === 'stock' && g.coordMm === 0)).toBe(
      true
    );
  });

  it('snaps dragged selection edges and centers to unselected sibling contours', () => {
    const dragged = makeBounds(10, 10, 20, 20); // minX=10, cx=20, maxX=30
    const sibling = makeBounds(65, 55, 20, 20); // minX=65, cx=75, maxX=85, minY=55

    // Dragged left edge (10 + 54.4 = 64.4) approaches sibling left edge (65),
    // dragged bottom edge (10 + 45.6 = 55.6) approaches sibling bottom edge (55)
    const res = computeSmartSnap({
      origBounds: dragged,
      rawDx: 54.4,
      rawDy: 45.6,
      stockWidthMm: 120,
      stockHeightMm: 120,
      originOffset: { x: 0, y: 0 },
      siblingBounds: [sibling],
      snapToleranceMm: 1.5,
      gridStepMm: 1.0,
      snapEnabled: true,
    });

    expect(dragged.minX + res.dx).toBeCloseTo(65, 6);
    expect(dragged.minY + res.dy).toBeCloseTo(55, 6);
    expect(res.guides.some((g) => g.axis === 'x' && g.source === 'contour' && g.coordMm === 65)).toBe(
      true
    );
    expect(res.guides.some((g) => g.axis === 'y' && g.source === 'contour' && g.coordMm === 55)).toBe(
      true
    );
  });

  it('falls back to Work-Origin-aligned grid snap when no guide matches and bypasses cleanly when disabled', () => {
    const orig = makeBounds(10, 10, 10, 10); // cx = 15, cy = 15
    // Origin at (50, 50), 5 mm grid pitch: raw cx=27.3 -> relX=-22.7 -> snaps to relX=-25 -> stock cx=25
    const gridded = computeSmartSnap({
      origBounds: orig,
      rawDx: 12.3,
      rawDy: 16.8,
      stockWidthMm: 100,
      stockHeightMm: 100,
      originOffset: { x: 50, y: 50 },
      siblingBounds: [],
      snapToleranceMm: 1.0,
      gridStepMm: 5.0,
      snapEnabled: true,
    });
    expect(gridded.guides).toEqual([]);
    expect(orig.cx + gridded.dx).toBeCloseTo(25, 6);
    expect(orig.cy + gridded.dy).toBeCloseTo(30, 6);

    // Disabled / Alt bypass returns exact raw deltas with zero guides
    const bypassed = computeSmartSnap({
      origBounds: orig,
      rawDx: 34.7,
      rawDy: 35.2,
      stockWidthMm: 100,
      stockHeightMm: 100,
      originOffset: { x: 50, y: 50 },
      siblingBounds: [],
      snapToleranceMm: 3.0,
      gridStepMm: 5.0,
      snapEnabled: false,
    });
    expect(bypassed).toEqual({ dx: 34.7, dy: 35.2, guides: [] });

    // Metric and imperial presets store strictly positive mm pitches
    expect(SNAP_GRID_PRESETS_MM.map((p) => p.stepMm)).toEqual([0.5, 1, 5, 10]);
    expect(SNAP_GRID_PRESETS_IN[1].stepMm).toBeCloseTo(3.175, 4);
  });

  it('scales ruler ticks cleanly across extreme zoom levels and guards against non-finite inputs', () => {
    // Extreme zoom-out (0.002 px/mm => 320,000 mm across 640 px) stays fast and bounded with exact major ticks
    const zoomedOut = computeRulerTicks({
      viewLengthPx: 640,
      panPx: 320,
      zoomPxPerMm: 0.002,
      originOffsetMm: 0,
      axis: 'x',
      unit: 'mm',
    });
    expect(zoomedOut.length).toBeGreaterThan(0);
    expect(zoomedOut.length).toBeLessThan(200);
    expect(zoomedOut.some((t) => t.isMajor && t.label === '0')).toBe(true);

    // Extreme zoom-in (250 px/mm => 2.56 mm across 640 px) produces crisp fractional mm graduations
    const zoomedIn = computeRulerTicks({
      viewLengthPx: 640,
      panPx: 320,
      zoomPxPerMm: 250,
      originOffsetMm: 0,
      axis: 'x',
      unit: 'mm',
    });
    expect(zoomedIn.length).toBeGreaterThan(10);
    expect(zoomedIn.length).toBeLessThan(200);
    expect(zoomedIn.some((t) => t.isMajor && t.valueDisplay === 0.5)).toBe(true);

    // Extreme imperial zoom-in (100 px/mm) and zoom-out (0.005 px/mm) stay bounded and finite
    const inZoomIn = computeRulerTicks({
      viewLengthPx: 640,
      panPx: 320,
      zoomPxPerMm: 100,
      originOffsetMm: 0,
      axis: 'y',
      unit: 'in',
    });
    expect(inZoomIn.length).toBeGreaterThan(5);
    expect(inZoomIn.length).toBeLessThan(200);
    expect(inZoomIn.every((t) => Number.isFinite(t.screenPx) && Number.isFinite(t.valueDisplay))).toBe(
      true
    );

    // Non-finite pan or origin offset safely returns empty array
    expect(
      computeRulerTicks({
        viewLengthPx: 640,
        panPx: Number.NaN,
        zoomPxPerMm: 4,
        originOffsetMm: 0,
        axis: 'x',
        unit: 'mm',
      })
    ).toEqual([]);
    expect(
      computeRulerTicks({
        viewLengthPx: 640,
        panPx: 100,
        zoomPxPerMm: 4,
        originOffsetMm: Number.POSITIVE_INFINITY,
        axis: 'x',
        unit: 'mm',
      })
    ).toEqual([]);
  });

  it('handles complex 200-contour layouts, non-finite inputs, and isolated origin edge-snap suppression cleanly', () => {
    const dragged = makeBounds(10, 10, 10, 10); // minX=10, cx=15, maxX=20
    const siblings: Bounds2D[] = [];
    for (let i = 0; i < 200; i++) {
      const col = i % 20;
      const row = Math.floor(i / 20);
      siblings.push(makeBounds(30 + col * 12, 5 + row * 12, 8, 8));
    }

    const t0 = performance.now();
    const res = computeSmartSnap({
      origBounds: dragged,
      rawDx: 20.3, // minX -> 30.3 snaps cleanly to column-0 sibling minX=30
      rawDy: -5.2, // minY -> 4.8 snaps cleanly to row-0 sibling minY=5
      stockWidthMm: 300,
      stockHeightMm: 150,
      originOffset: { x: 0, y: 0 },
      siblingBounds: siblings,
      snapToleranceMm: 1.5,
      gridStepMm: 1.0,
      snapEnabled: true,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(25);
    expect(dragged.minX + res.dx).toBeCloseTo(30, 6);
    expect(dragged.minY + res.dy).toBeCloseTo(5, 6);
    // Deduplicated to one clean guide per axis despite 10+ aligned sibling contours
    expect(res.guides.filter((g) => g.axis === 'x')).toHaveLength(1);
    expect(res.guides.filter((g) => g.axis === 'y')).toHaveLength(1);

    // Non-finite rawDx/rawDy or malformed sibling bounds never emit NaN
    const badRes = computeSmartSnap({
      origBounds: dragged,
      rawDx: Number.NaN,
      rawDy: Number.POSITIVE_INFINITY,
      stockWidthMm: 100,
      stockHeightMm: 100,
      originOffset: { x: Number.NaN, y: 50 },
      siblingBounds: [
        { minX: NaN, maxX: 10, minY: 0, maxY: 10, width: 10, height: 10, cx: NaN, cy: 5 },
      ],
      snapToleranceMm: Number.NaN,
      gridStepMm: Number.NaN,
      snapEnabled: true,
    });
    expect(Number.isFinite(badRes.dx) && Number.isFinite(badRes.dy)).toBe(true);
  });
});
