import { describe, expect, it } from 'vitest';
import {
  applyInvertRaisedContours,
  buildInvertFrameContour,
  getContourBounds,
  INVERT_FRAME_CONTOUR_ID,
} from '../src/cam/cad';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { parseProjectFromJson, serializeProjectToJson } from '../src/cam/project';
import { Contour2D, JobConfig, MOVE_FEED } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function squareContour(id: string, x1: number, y1: number, x2: number, y2: number): Contour2D {
  return {
    id,
    closed: true,
    points: [
      { x: x1, y: y1 },
      { x: x2, y: y1 },
      { x: x2, y: y2 },
      { x: x1, y: y2 },
    ],
  };
}

describe('One-Click Invert / Raised Text & Artwork Mode', () => {
  // Hollow letter "O" ring: outer square [30..70] with inner hole [40..60]
  const hollowO: Contour2D[] = [
    squareContour('letter-O-outer', 30, 30, 70, 70),
    squareContour('letter-O-inner', 40, 40, 60, 60),
  ];

  it('builds exact box, rounded_box, and circle outer frames with requested margin', () => {
    const box = buildInvertFrameContour(hollowO, {
      enabled: true,
      frameShape: 'box',
      marginMm: 10,
    });
    expect(box).not.toBeNull();
    expect(box!.id).toBe(INVERT_FRAME_CONTOUR_ID);
    const boxBounds = getContourBounds(box!);
    expect(boxBounds!.minX).toBeCloseTo(20, 4);
    expect(boxBounds!.maxX).toBeCloseTo(80, 4);
    expect(boxBounds!.minY).toBeCloseTo(20, 4);
    expect(boxBounds!.maxY).toBeCloseTo(80, 4);

    const rounded = buildInvertFrameContour(hollowO, {
      enabled: true,
      frameShape: 'rounded_box',
      marginMm: 8,
      cornerRadiusMm: 4,
    });
    expect(rounded).not.toBeNull();
    expect(rounded!.points.length).toBeGreaterThan(20);
    const rBounds = getContourBounds(rounded!);
    expect(rBounds!.minX).toBeCloseTo(22, 3);
    expect(rBounds!.maxX).toBeCloseTo(78, 3);

    const circle = buildInvertFrameContour(hollowO, {
      enabled: true,
      frameShape: 'circle',
      marginMm: 6,
    });
    expect(circle).not.toBeNull();
    expect(circle!.points.length).toBe(72);
    // Corner of [30..70] is at distance sqrt(20^2 + 20^2) = 28.284 from (50,50) + 6mm margin = 34.284
    const firstDist = Math.hypot(circle!.points[0].x - 50, circle!.points[0].y - 50);
    expect(firstDist).toBeCloseTo(Math.hypot(20, 20) + 6, 3);

    // Disabled returns contours unchanged
    expect(applyInvertRaisedContours(hollowO, { enabled: false })).toBe(hollowO);
  });

  it('pockets the recessed background and inner letter hole while keeping the solid letter stroke proud in 2D Pocket mode', () => {
    const job: JobConfig = {
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 3,
      origin: 'bottom_left',
      tool: DEFAULT_TOOLS[3], // 1/16" (1.5875 mm) end mill -> fits easily in background and inner hole
      mode: 'pocket',
      invertRaised: {
        enabled: true,
        frameShape: 'box',
        marginMm: 12,
      },
      contours: hollowO,
    };

    const result = computeJob(job);
    const cuttingMoves = result.segments.filter(
      (s) => s.type === MOVE_FEED && s.z2 < -0.1 && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.05
    );
    expect(cuttingMoves.length).toBeGreaterThan(20);

    // Must cut inside outer background region (x < 30 or x > 70, inside frame [18..82])
    const hasOuterBgCut = cuttingMoves.some((s) => {
      const mx = (s.x1 + s.x2) / 2;
      const my = (s.y1 + s.y2) / 2;
      return mx > 18 && mx < 29.5 && my > 18 && my < 82;
    });
    expect(hasOuterBgCut).toBe(true);

    // Must also pocket the inner hole of the hollow "O" (x,y inside [40..60])
    const hasInnerHoleCut = cuttingMoves.some((s) => {
      const mx = (s.x1 + s.x2) / 2;
      const my = (s.y1 + s.y2) / 2;
      return mx > 40.5 && mx < 59.5 && my > 40.5 && my < 59.5;
    });
    expect(hasInnerHoleCut).toBe(true);

    // Must NEVER cut into the proud solid stroke of letter "O" (e.g. mid-ring band [32..38] x [32..68])
    const gougesProudStroke = cuttingMoves.some((s) => {
      const mx = (s.x1 + s.x2) / 2;
      const my = (s.y1 + s.y2) / 2;
      return mx > 31.5 && mx < 38.5 && my > 31.5 && my < 68.5;
    });
    expect(gougesProudStroke).toBe(false);

    // GRBL safety check
    expect(result.gcode).toContain('G21');
    expect(result.gcode).toContain('G90');
    expect(result.gcode).toContain('M5');
    expect(result.gcode.trim().endsWith('M2 ; Program end')).toBe(true);
  });

  it('carves beveled V-bit walls around proud artwork in V-Carve mode with optional flat clearance bit', () => {
    const job: JobConfig = {
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 3,
      origin: 'center',
      tool: DEFAULT_TOOLS[0], // 60° V-Bit
      clearanceTool: DEFAULT_TOOLS[3], // 1/16" flat clearance bit
      mode: 'vcarve',
      cleanupDirection: 'linear_x',
      invertRaised: {
        enabled: true,
        frameShape: 'rounded_box',
        marginMm: 10,
        cornerRadiusMm: 4,
      },
      contours: [squareContour('emblem', 40, 40, 60, 60)],
    };

    const result = computeJob(job);
    expect(result.segments.length).toBeGreaterThan(30);
    expect(result.stepFiles).toHaveLength(2); // Flat clearance roughing + V-bit bevels

    // Cutting segments extend outside the emblem [40..60] into the surrounding recessed frame [30..70]
    const hasRecessedFrameCuts = result.segments.some(
      (s) => s.type === MOVE_FEED && s.z2 < -0.1 && (s.x1 < 39 || s.x1 > 61)
    );
    expect(hasRecessedFrameCuts).toBe(true);

    // Proud emblem center [44..56] stays untouched
    const cutsInsideProudEmblem = result.segments.some((s) => {
      if (s.type !== MOVE_FEED || s.z2 >= -0.1) return false;
      const mx = (s.x1 + s.x2) / 2;
      const my = (s.y1 + s.y2) / 2;
      return mx > 43 && mx < 57 && my > 43 && my < 57;
    });
    expect(cutsInsideProudEmblem).toBe(false);
  });

  it('persists invertRaised cleanly through .ocf JSON serialization', () => {
    useProjectStore.getState().resetProject();
    useProjectStore.getState().setJob((prev) => ({
      ...prev,
      mode: 'vcarve',
      invertRaised: {
        enabled: true,
        frameShape: 'circle',
        marginMm: 9.5,
        cornerRadiusMm: 3,
      },
    }));

    const json = serializeProjectToJson(useProjectStore.getState().getProjectSnapshot());
    const restored = parseProjectFromJson(json);
    expect(restored.job.invertRaised).toEqual({
      enabled: true,
      frameShape: 'circle',
      marginMm: 9.5,
      cornerRadiusMm: 3,
    });

    useProjectStore.getState().resetProject();
  });
});
