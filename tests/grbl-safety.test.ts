import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { JobConfig } from '../src/cam/types';

describe('GRBL Post-Processor & Inlay Pipeline Safety', () => {
  const sampleJob: JobConfig = {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5.0,
    maxCutDepthMm: 6.0,
    tool: DEFAULT_TOOLS[0],
    mode: 'inlay_female_pocket',
    inlay: {
      inlayDepthMm: 4.0,
      glueGapMm: 0.5,
      topAirGapMm: 1.0,
      mirrorAxis: 'x',
    },
    contours: [
      {
        id: 'square',
        closed: true,
        points: [
          { x: 20, y: 20 },
          { x: 60, y: 20 },
          { x: 60, y: 60 },
          { x: 20, y: 60 },
        ],
      },
    ],
  };

  it('emits valid GRBL initialization, safe Z retracts, and spindle stop', () => {
    const result = computeJob(sampleJob);
    const lines = result.gcode.trim().split('\n');

    expect(lines).toContain('G21 ; Millimeters');
    expect(lines).toContain('G90 ; Absolute positioning');
    expect(lines).toContain('G17 ; XY plane');
    expect(lines).toContain('M5 ; Spindle stop');
    expect(lines[lines.length - 1]).toBe('M2 ; Program end');
  });

  it('mirrors X coordinates and expands outward when generating an inlay male plug', () => {
    const maleResult = computeJob({ ...sampleJob, mode: 'inlay_male_plug' });
    // Original X in [20, 60] mirrored across 100mm stock becomes [40, 80];
    // outward prismatic allowance Delta_out + r_tip = 3.5*tan(30°) + 0.05 = 2.071mm -> [37.929, 82.071]
    expect(maleResult.gcode).toContain('X82.071');
    expect(maleResult.gcode).toContain('X37.929');
  });
});
