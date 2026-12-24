import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { getWorkOriginOffsetMm } from '../src/cam/post/grbl';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { simulateStockCarving } from '../src/cam/simulation';
import { JobConfig, MOVE_FEED, MOVE_RAPID } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';
import { displayToMm, mmToDisplay } from '../src/utils/units';

describe('Work Origin, Safe Rapid Buffers, Stock Simulation & Display Units', () => {
  const squareJob: JobConfig = {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5.0,
    maxCutDepthMm: 4.0,
    origin: 'bottom_left',
    tool: DEFAULT_TOOLS[2], // 1/4" end mill
    mode: 'pocket',
    contours: [
      {
        id: 'center-square',
        closed: true,
        points: [
          { x: 30, y: 30 },
          { x: 70, y: 30 },
          { x: 70, y: 70 },
          { x: 30, y: 70 },
        ],
      },
    ],
  };

  it('shifts emitted GRBL coordinates according to selected WorkOrigin', () => {
    expect(getWorkOriginOffsetMm(100, 80, 'bottom_left')).toEqual({ offsetX: 0, offsetY: 0 });
    expect(getWorkOriginOffsetMm(100, 80, 'center')).toEqual({ offsetX: 50, offsetY: 40 });
    expect(getWorkOriginOffsetMm(100, 80, 'top_left')).toEqual({ offsetX: 0, offsetY: 80 });
    expect(getWorkOriginOffsetMm(100, 80, 'bottom_right')).toEqual({ offsetX: 100, offsetY: 0 });
    expect(getWorkOriginOffsetMm(100, 80, 'top_right')).toEqual({ offsetX: 100, offsetY: 80 });

    const centerResult = computeJob({ ...squareJob, origin: 'center' });
    // Square centered at (50, 50) in 100x100 stock spans negative & positive X/Y around (0, 0)
    expect(centerResult.gcode).toContain('Origin: center');
    expect(centerResult.gcode).toMatch(/X-\d+\.\d{3}/);
    expect(centerResult.gcode).toMatch(/Y-\d+\.\d{3}/);
  });

  it('emits explicit safe-Z MOVE_RAPID segments in vertexBuffer & moveTypeBuffer', () => {
    const result = computeJob(squareJob);
    let rapidCount = 0;
    let feedCount = 0;

    expect(result.vertexBuffer.length).toBe(result.moveTypeBuffer.length * 6);
    expect(result.moveTypeBuffer.length).toBeGreaterThanOrEqual(result.segments.length);

    for (let i = 0; i < result.moveTypeBuffer.length; i++) {
      const flag = result.moveTypeBuffer[i];
      const off = i * 6;
      const x1 = result.vertexBuffer[off];
      const y1 = result.vertexBuffer[off + 1];
      const z1 = result.vertexBuffer[off + 2];
      const x2 = result.vertexBuffer[off + 3];
      const y2 = result.vertexBuffer[off + 4];
      const z2 = result.vertexBuffer[off + 5];

      if (flag === MOVE_RAPID) {
        rapidCount++;
        const isLateral = Math.hypot(x2 - x1, y2 - y1) > 1e-4;
        if (isLateral) {
          expect(z1).toBeGreaterThanOrEqual(squareJob.safeZMm - 1e-4);
          expect(z2).toBeGreaterThanOrEqual(squareJob.safeZMm - 1e-4);
        }
      } else if (flag === MOVE_FEED) {
        feedCount++;
      }
    }

    expect(rapidCount).toBeGreaterThan(0);
    expect(feedCount).toBeGreaterThan(0);
  });

  it('simulates 3D carved wood material removal for both end mills and V-bits', () => {
    // 1. Flat-bottom 4mm pocket in center [30, 70] x [30, 70]
    const pocketResult = computeJob(squareJob);
    const pocketSim = simulateStockCarving(
      squareJob,
      [{ tool: squareJob.tool, segments: pocketResult.segments }],
      80
    );

    const centerIdx = Math.floor(pocketSim.height / 2) * pocketSim.width + Math.floor(pocketSim.width / 2);
    const cornerIdx = 2 * pocketSim.width + 2; // (2.5mm, 2.5mm) outside pocket

    expect(pocketSim.heights[centerIdx]).toBeCloseTo(-4.0, 1);
    expect(pocketSim.heights[cornerIdx]).toBeCloseTo(0.0, 4);

    // 2. 60° V-bit groove down stock center should carve V-shaped valley
    const vbitJob: JobConfig = {
      ...squareJob,
      tool: DEFAULT_TOOLS[0], // 60° V-Bit
      mode: 'vcarve',
      maxCutDepthMm: 5.0,
    };
    const vResult = computeJob(vbitJob);
    const vSim = simulateStockCarving(
      vbitJob,
      [{ tool: vbitJob.tool, segments: vResult.segments }],
      80
    );

    let minSimulatedZ = 0;
    for (let i = 0; i < vSim.heights.length; i++) {
      if (vSim.heights[i] < minSimulatedZ) minSimulatedZ = vSim.heights[i];
    }
    expect(minSimulatedZ).toBeLessThan(-2.0);
    expect(minSimulatedZ).toBeGreaterThanOrEqual(-5.001);
    expect(vSim.heights[cornerIdx]).toBeCloseTo(0.0, 4);
  });

  it('defaults Work Origin to center in projectStore', () => {
    expect(useProjectStore.getState().job.origin).toBe('center');
  });

  it('converts mm <-> in display units accurately without drifting internal mm values', () => {
    expect(mmToDisplay(25.4, 'in')).toBeCloseTo(1.0, 4);
    expect(mmToDisplay(6.35, 'in')).toBeCloseTo(0.25, 4);
    expect(displayToMm(0.25, 'in')).toBeCloseTo(6.35, 4);
    expect(displayToMm(100, 'mm')).toBe(100);
  });
});
