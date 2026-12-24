import { describe, expect, it } from 'vitest';
import {
  alignContours,
  distributeContours,
  generateAutoTabsForContours,
  getContourBounds,
  mirrorContours,
  projectPointOntoContour,
  rotateContours,
  scaleContours,
  syncLayersWithContours,
  translateContours,
} from '../src/cam/cad';
import { computeJob } from '../src/cam/engine';
import { parseSvgToContours } from '../src/cam/importers/svg';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { Contour2D, JobConfig, MOVE_FEED, MOVE_RAPID } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function makeRect(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  layerId = 'layer-default'
): Contour2D {
  return {
    id,
    closed: true,
    layerId,
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

function assertGrblSafe(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode.trim().split('\n');
  expect(gcode).toContain('G21');
  expect(gcode).toContain('G90');
  expect(gcode).toContain('G17');
  expect(gcode).toMatch(/M3 S\d+/);
  expect(lines[lines.length - 1]).toMatch(/^M2\b/);
  expect(gcode).toMatch(/^M5\b/m);
  expect(gcode).not.toContain('G64');

  let curZ = safeZMm;
  let curX = 0;
  let curY = 0;
  let minZ = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('(')) continue;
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

describe('Interactive 2D CAD Transforms, Align & Distribute', () => {
  it('translates, scales, rotates, and mirrors selected contours accurately', () => {
    const c1 = makeRect('r1', 10, 20, 20, 10);
    const c2 = makeRect('r2', 60, 60, 10, 10);

    // Translate only r1
    const moved = translateContours([c1, c2], ['r1'], 15, -5);
    expect(getContourBounds(moved[0])).toMatchObject({ minX: 25, minY: 15, maxX: 45, maxY: 25 });
    expect(getContourBounds(moved[1])).toMatchObject({ minX: 60, minY: 60, maxX: 70, maxY: 70 });

    // Scale r1 by (2, 3) around its center (20, 25)
    const scaled = scaleContours([c1, c2], ['r1'], 2, 3);
    const sb = getContourBounds(scaled[0])!;
    expect(sb.width).toBeCloseTo(40, 6);
    expect(sb.height).toBeCloseTo(30, 6);
    expect(sb.cx).toBeCloseTo(20, 6);
    expect(sb.cy).toBeCloseTo(25, 6);

    // Rotate r1 by +90° CCW -> width (20) and height (10) swap
    const rotated = rotateContours([c1], ['r1'], 90);
    const rb = getContourBounds(rotated[0])!;
    expect(rb.width).toBeCloseTo(10, 6);
    expect(rb.height).toBeCloseTo(20, 6);
    expect(rb.cx).toBeCloseTo(20, 6);
    expect(rb.cy).toBeCloseTo(25, 6);

    // Mirror an asymmetric triangle horizontally ('x') and vertically ('y')
    const tri: Contour2D = {
      id: 'tri',
      closed: true,
      points: [
        { x: 10, y: 10 },
        { x: 30, y: 10 },
        { x: 12, y: 20 },
      ],
    };
    const mirroredX = mirrorContours([tri], ['tri'], 'x');
    // Bounds cx = 20 -> apex x=12 flips to 28
    expect(mirroredX[0].points[2].x).toBeCloseTo(28, 6);
    expect(mirroredX[0].points[2].y).toBeCloseTo(20, 6);

    const mirroredY = mirrorContours([tri], ['tri'], 'y');
    // Bounds cy = 15 -> y=20 flips to 10, y=10 flips to 20
    expect(mirroredY[0].points[2].y).toBeCloseTo(10, 6);
    expect(mirroredY[0].points[0].y).toBeCloseTo(20, 6);
  });

  it('aligns contours relative to stock and relative to selection', () => {
    const a = makeRect('a', 10, 10, 10, 10);
    const b = makeRect('b', 40, 30, 20, 20);

    // Center single contour on 100x80 stock
    const { contours: centered } = alignContours([a], ['a'], 'center_stock', 100, 80);
    expect(getContourBounds(centered[0])!.cx).toBeCloseTo(50, 6);
    expect(getContourBounds(centered[0])!.cy).toBeCloseTo(40, 6);

    // Align 2 contours to right edge of selection (maxX = 60)
    const { contours: alignedRight } = alignContours(
      [a, b],
      ['a', 'b'],
      'right',
      100,
      80,
      'selection'
    );
    expect(getContourBounds(alignedRight[0])!.maxX).toBeCloseTo(60, 6);
    expect(getContourBounds(alignedRight[1])!.maxX).toBeCloseTo(60, 6);

    // Align 2 contours to top of stock (maxY = 80)
    const { contours: alignedTopStock } = alignContours(
      [a, b],
      ['a', 'b'],
      'top',
      100,
      80,
      'stock'
    );
    expect(getContourBounds(alignedTopStock[0])!.maxY).toBeCloseTo(80, 6);
    expect(getContourBounds(alignedTopStock[1])!.maxY).toBeCloseTo(80, 6);
  });

  it('distributes 3+ contours evenly horizontally and vertically', () => {
    const c1 = makeRect('c1', 0, 0, 10, 10);
    const c2 = makeRect('c2', 12, 5, 20, 10);
    const c3 = makeRect('c3', 80, 60, 10, 20);

    // Horizontal span [0, 90], sum widths = 40 -> equal gap = 25 -> c2 starts at 10 + 25 = 35
    const { contours: distH } = distributeContours([c1, c2, c3], ['c1', 'c2', 'c3'], 'horizontal');
    const b1 = getContourBounds(distH[0])!;
    const b2 = getContourBounds(distH[1])!;
    const b3 = getContourBounds(distH[2])!;
    expect(b2.minX - b1.maxX).toBeCloseTo(25, 6);
    expect(b3.minX - b2.maxX).toBeCloseTo(25, 6);

    // Vertical span [0, 80], sum heights = 40 -> equal gap = 20 -> c2 starts at 10 + 20 = 30
    const { contours: distV } = distributeContours([c1, c2, c3], ['c1', 'c2', 'c3'], 'vertical');
    const vb1 = getContourBounds(distV[0])!;
    const vb2 = getContourBounds(distV[1])!;
    const vb3 = getContourBounds(distV[2])!;
    expect(vb2.minY - vb1.maxY).toBeCloseTo(20, 6);
    expect(vb3.minY - vb2.maxY).toBeCloseTo(20, 6);
  });
});

describe('SVG Layers, Layer Visibility & Per-Operation Contour Subsets', () => {
  it('tags contours with SVG <g> layer labels and syncs VectorLayers', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="100mm" height="100mm" viewBox="0 0 100 100">
        <g id="g1" inkscape:label="Engrave Text">
          <rect id="letter" x="20" y="20" width="20" height="20" />
        </g>
        <g id="cutout-layer">
          <rect id="frame" x="5" y="5" width="90" height="90" />
        </g>
      </svg>
    `;
    const contours = parseSvgToContours(svg);
    expect(contours).toHaveLength(2);
    expect(contours[0].layerId).toBe('Engrave Text');
    expect(contours[1].layerId).toBe('cutout-layer');

    const layers = syncLayersWithContours(undefined, contours);
    expect(layers.some((l) => l.id === 'Engrave Text')).toBe(true);
    expect(layers.some((l) => l.id === 'cutout-layer')).toBe(true);
  });

  it('excludes hidden layers and restricts operations to assigned contour subsets', () => {
    const leftPocket = makeRect('left-pocket', 10, 30, 25, 40, 'layer-pockets');
    const rightFrame = makeRect('right-frame', 55, 15, 35, 70, 'layer-cutout');

    const baseJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 4,
      origin: 'bottom_left',
      tool: DEFAULT_TOOLS[2], // 1/4" end mill
      mode: 'pocket',
      layers: [
        { id: 'layer-pockets', name: 'Pockets', visible: true, color: '#facc15' },
        { id: 'layer-cutout', name: 'Cutout', visible: true, color: '#34d399' },
      ],
      contours: [leftPocket, rightFrame],
    };

    // 1. Multi-op stack assigning pocket strictly to leftPocket and profile strictly to rightFrame
    const multiOpResult = computeJob({
      ...baseJob,
      operations: [
        {
          id: 'op-pocket',
          name: 'Left Pocket Only',
          mode: 'pocket',
          tool: DEFAULT_TOOLS[2],
          maxCutDepthMm: 3,
          contourIds: ['left-pocket'],
        },
        {
          id: 'op-profile',
          name: 'Right Cutout Only',
          mode: 'profile',
          tool: DEFAULT_TOOLS[2],
          maxCutDepthMm: 4,
          layerIds: ['layer-cutout'],
        },
      ],
    });

    expect(multiOpResult.stepFiles).toHaveLength(2);
    const pocketFeeds = multiOpResult.stepFiles![0].segments.filter(
      (s) => s.type === MOVE_FEED && (s.z1 < -0.01 || s.z2 < -0.01)
    );
    const profileFeeds = multiOpResult.stepFiles![1].segments.filter(
      (s) => s.type === MOVE_FEED && (s.z1 < -0.01 || s.z2 < -0.01)
    );

    expect(pocketFeeds.length).toBeGreaterThan(0);
    expect(profileFeeds.length).toBeGreaterThan(0);

    // Pocket cuts must stay on the left half (X <= 36)
    for (const s of pocketFeeds) {
      expect(s.x1).toBeLessThan(36);
      expect(s.x2).toBeLessThan(36);
    }
    // Profile cuts must stay on the right half (X >= 50)
    for (const s of profileFeeds) {
      expect(s.x1).toBeGreaterThan(50);
      expect(s.x2).toBeGreaterThan(50);
    }
    assertGrblSafe(multiOpResult.gcode, baseJob.safeZMm, 4);

    // 2. Hiding 'layer-pockets' removes all pocket segments while keeping cutout active
    const hiddenLayerResult = computeJob({
      ...baseJob,
      layers: [
        { id: 'layer-pockets', name: 'Pockets', visible: false, color: '#facc15' },
        { id: 'layer-cutout', name: 'Cutout', visible: true, color: '#34d399' },
      ],
      operations: [
        {
          id: 'op-pocket',
          name: 'Left Pocket Only',
          mode: 'pocket',
          tool: DEFAULT_TOOLS[2],
          maxCutDepthMm: 3,
          contourIds: ['left-pocket'],
        },
        {
          id: 'op-profile',
          name: 'Right Cutout Only',
          mode: 'profile',
          tool: DEFAULT_TOOLS[2],
          maxCutDepthMm: 4,
          layerIds: ['layer-cutout'],
        },
      ],
    });

    expect(hiddenLayerResult.stepFiles![0].segments).toHaveLength(0);
    expect(hiddenLayerResult.stepFiles![1].segments.length).toBeGreaterThan(0);

    // 3. Single-op targetContourIds filters cutting strictly to selected subset
    const singleSubsetResult = computeJob({
      ...baseJob,
      targetContourIds: ['left-pocket'],
    });
    const singleFeeds = singleSubsetResult.segments.filter(
      (s) => s.type === MOVE_FEED && (s.z1 < -0.01 || s.z2 < -0.01)
    );
    expect(singleFeeds.length).toBeGreaterThan(0);
    for (const s of singleFeeds) {
      expect(s.x1).toBeLessThan(36);
      expect(s.x2).toBeLessThan(36);
    }
  });
});

describe('Interactive Manual Holding Tabs Along Profile Paths', () => {
  it('lifts Z precisely at user-placed manual tab locations and shifts when dragged', () => {
    const box = makeRect('cutout-box', 20, 20, 60, 60);
    const baseJob: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 6.0,
      origin: 'bottom_left',
      tool: DEFAULT_TOOLS[2], // 6.35mm end mill (R = 3.175mm)
      mode: 'profile',
      contours: [box],
    };

    // Place a single manual tab at the bottom edge midpoint (50, 20)
    const bottomTabResult = computeJob({
      ...baseJob,
      profileTabs: {
        tabWidthMm: 10.0,
        tabHeightMm: 2.5,
        tabCount: 1,
        manualTabs: [{ id: 'tab-bottom', contourId: 'cutout-box', x: 50, y: 20 }],
      },
    });

    assertGrblSafe(bottomTabResult.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);

    // On final pass (zTarget = -6.0, tabTopZ = -3.5), segments near bottom edge (Y ≈ 16.825, X ≈ 50)
    // must lift to Z = -3.5, while top edge (Y ≈ 83.175, X ≈ 50) must stay at full depth Z = -6.0!
    const bottomTabSegments = bottomTabResult.segments.filter(
      (s) =>
        s.type === MOVE_FEED &&
        Math.abs((s.x1 + s.x2) / 2 - 50) < 3 &&
        (s.y1 + s.y2) / 2 < 20 &&
        s.z1 < -3.0 &&
        s.z2 < -3.0
    );
    const hasBottomLift = bottomTabSegments.some(
      (s) => Math.abs(s.z1 - -3.5) < 0.05 || Math.abs(s.z2 - -3.5) < 0.05
    );
    expect(hasBottomLift).toBe(true);

    const topEdgeDeepSegments = bottomTabResult.segments.filter(
      (s) =>
        s.type === MOVE_FEED &&
        Math.abs((s.x1 + s.x2) / 2 - 50) < 3 &&
        (s.y1 + s.y2) / 2 > 80 &&
        Math.abs(s.z1 - -6.0) < 0.05 &&
        Math.abs(s.z2 - -6.0) < 0.05
    );
    expect(topEdgeDeepSegments.length).toBeGreaterThan(0);

    // Now drag the tab to the top edge (50, 80) — Z-lift should move to top edge!
    const topTabResult = computeJob({
      ...baseJob,
      profileTabs: {
        tabWidthMm: 10.0,
        tabHeightMm: 2.5,
        tabCount: 1,
        manualTabs: [{ id: 'tab-bottom', contourId: 'cutout-box', x: 50, y: 80 }],
      },
    });

    assertGrblSafe(topTabResult.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);

    const topTabLifts = topTabResult.segments.filter(
      (s) =>
        s.type === MOVE_FEED &&
        Math.abs((s.x1 + s.x2) / 2 - 50) < 3 &&
        (s.y1 + s.y2) / 2 > 80 &&
        (Math.abs(s.z1 - -3.5) < 0.05 || Math.abs(s.z2 - -3.5) < 0.05)
    );
    expect(topTabLifts.length).toBeGreaterThan(0);

    // Also verify wrap-around corner tab at (20, 20) never cuts deeper than tabTopZ (-4.0)
    // right at the corner (even during sloped ramp entry) and preserves rapid safety
    const cornerTabResult = computeJob({
      ...baseJob,
      profileTabs: {
        tabWidthMm: 12.0,
        tabHeightMm: 2.0,
        tabCount: 1,
        manualTabs: [{ id: 'tab-corner', contourId: 'cutout-box', x: 20, y: 20 }],
      },
    });
    assertGrblSafe(cornerTabResult.gcode, baseJob.safeZMm, baseJob.maxCutDepthMm);
    const cornerFeeds = cornerTabResult.segments.filter(
      (s) =>
        s.type === MOVE_FEED &&
        Math.hypot((s.x1 + s.x2) / 2 - 17.75, (s.y1 + s.y2) / 2 - 17.75) < 3.0
    );
    expect(cornerFeeds.length).toBeGreaterThan(0);
    for (const s of cornerFeeds) {
      expect(s.z1).toBeGreaterThanOrEqual(-4.01);
      expect(s.z2).toBeGreaterThanOrEqual(-4.01);
    }
    const rapidSafe = cornerTabResult.segments.every((s) => {
      if (s.type !== MOVE_RAPID) return true;
      const lat = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 1e-4;
      return !lat || (s.z1 >= baseJob.safeZMm - 1e-4 && s.z2 >= baseJob.safeZMm - 1e-4);
    });
    expect(rapidSafe).toBe(true);
  });

  it('snaps dragged tabs to contour paths and transforms attached tabs in projectStore', () => {
    const box = makeRect('panel', 20, 20, 40, 40);
    const proj = projectPointOntoContour({ x: 40, y: 23 }, box)!;
    expect(proj.point.x).toBeCloseTo(40, 6);
    expect(proj.point.y).toBeCloseTo(20, 6);
    expect(proj.distanceMm).toBeCloseTo(3, 6);

    const autoTabs = generateAutoTabsForContours([box], 4, 8, 2);
    expect(autoTabs).toHaveLength(4);

    // Verify store keeps manual tabs synchronized when contour is translated & mirrored
    const store = useProjectStore.getState();
    const prevJob = store.job;
    try {
      store.setContours([box]);
      store.setSelectedContourIds(['panel']);
      store.addManualTab({ contourId: 'panel', x: 40, y: 20 });

      store.translateSelected(10, 5);
      const afterMove = useProjectStore.getState().job.profileTabs?.manualTabs?.[0];
      expect(afterMove?.x).toBeCloseTo(50, 6);
      expect(afterMove?.y).toBeCloseTo(25, 6);

      // Mirror vertically around center (50, 45) -> y=25 flips to y=65
      store.mirrorSelected('y');
      const afterMirror = useProjectStore.getState().job.profileTabs?.manualTabs?.[0];
      expect(afterMirror?.x).toBeCloseTo(50, 6);
      expect(afterMirror?.y).toBeCloseTo(65, 6);
    } finally {
      store.setJob(prevJob);
    }
  });
});
