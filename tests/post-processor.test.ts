import { describe, expect, it } from 'vitest';
import {
  computeJob,
  estimateSegmentSeconds,
  estimateToolpathSeconds,
} from '../src/cam/engine';
import {
  countCustomPostGcodeLines,
  DEFAULT_POST_PROCESSOR,
  resolvePostProcessorConfig,
  sanitizeGrblComment,
} from '../src/cam/post/grbl';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { parseProjectFromJson, serializeProjectToJson } from '../src/cam/project';
import { JobConfig, MOVE_FEED, MOVE_RAPID, ToolpathSegment } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function makeBaseJob(overrides?: Partial<JobConfig>): JobConfig {
  return {
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    safeZMm: 5,
    maxCutDepthMm: 4,
    origin: 'center',
    tool: DEFAULT_TOOLS[2], // 1/4" end mill
    mode: 'pocket',
    contours: [
      {
        id: 'rect-1',
        closed: true,
        points: [
          { x: 25, y: 25 },
          { x: 75, y: 25 },
          { x: 75, y: 75 },
          { x: 25, y: 75 },
        ],
      },
    ],
    ...overrides,
  };
}

describe('GRBL Post-Processor Customization', () => {
  it('emits default GRBL output without dwell or coolant commands when unconfigured', () => {
    const res = computeJob(makeBaseJob());
    const lines = res.gcode.trim().split('\n');

    expect(lines).toContain('G21 ; Millimeters');
    expect(lines).toContain('G90 ; Absolute positioning');
    expect(lines).toContain('G17 ; XY plane');
    expect(lines.some((l) => l.startsWith('G4 '))).toBe(false);
    expect(lines.some((l) => /^M[789]\b/.test(l))).toBe(false);
    expect(lines[lines.length - 1]).toBe('M2 ; Program end');
  });

  it('emits custom preamble, G4 spin-up dwell, M7/M8/M9 coolant relays, and custom postamble in safe GRBL order', () => {
    const res = computeJob(
      makeBaseJob({
        postProcessor: {
          preamble: '\n  G54 ; Fixture 1 \n (MSG, Dust shoe on) \n\n',
          postamble: 'G53 G0 Z-2 ; Park spindle\n(MSG, Job complete)',
          spindleDwellSec: 3.5,
          coolantMode: 'both',
        },
      })
    );
    const lines = res.gcode.trim().split('\n');

    const safeZIdx = lines.indexOf('G0 Z5.000');
    const pre1Idx = lines.indexOf('G54 ; Fixture 1');
    const pre2Idx = lines.indexOf('(MSG, Dust shoe on)');
    const m3Idx = lines.findIndex((l) => l.startsWith('M3 S'));
    const dwellIdx = lines.findIndex((l) => l.startsWith('G4 P3.5'));
    const m7Idx = lines.findIndex((l) => l.startsWith('M7 '));
    const m8Idx = lines.findIndex((l) => l.startsWith('M8 '));
    const m5Idx = lines.findIndex((l) => l.startsWith('M5 '));
    const m9Idx = lines.findIndex((l) => l.startsWith('M9 '));
    const homeIdx = lines.lastIndexOf('G0 X0.000 Y0.000');
    const post1Idx = lines.indexOf('G53 G0 Z-2 ; Park spindle');
    const post2Idx = lines.indexOf('(MSG, Job complete)');
    const m2Idx = lines.indexOf('M2 ; Program end');

    expect(safeZIdx).toBeGreaterThan(-1);
    expect(pre1Idx).toBeGreaterThan(safeZIdx);
    expect(pre2Idx).toBe(pre1Idx + 1);
    expect(m3Idx).toBeGreaterThan(pre2Idx);
    expect(dwellIdx).toBe(m3Idx + 1);
    expect(m7Idx).toBe(dwellIdx + 1);
    expect(m8Idx).toBe(m7Idx + 1);

    expect(m5Idx).toBeGreaterThan(m8Idx);
    expect(m9Idx).toBe(m5Idx + 1);
    expect(homeIdx).toBe(m9Idx + 1);
    expect(post1Idx).toBe(homeIdx + 1);
    expect(post2Idx).toBe(post1Idx + 1);
    expect(m2Idx).toBe(lines.length - 1);
    expect(m2Idx).toBe(post2Idx + 1);
  });

  it('handles M7-only and M8-only coolant modes cleanly', () => {
    const m7Code = computeJob(makeBaseJob({ postProcessor: { coolantMode: 'm7' } })).gcode;
    expect(m7Code).toContain('M7 ; Mist coolant / aux relay on');
    expect(m7Code).not.toContain('M8 ;');
    expect(m7Code).toContain('M9 ; Coolant / vacuum relay off');

    const m8Code = computeJob(makeBaseJob({ postProcessor: { coolantMode: 'm8' } })).gcode;
    expect(m8Code).toContain('M8 ; Flood coolant / vacuum relay on');
    expect(m8Code).not.toContain('M7 ;');
    expect(m8Code).toContain('M9 ; Coolant / vacuum relay off');
  });

  it('stops coolant on tool changes and restarts dwell + coolant after M0 in multi-op combined G-code', () => {
    const job = makeBaseJob({
      multiToolOutputMode: 'combined',
      postProcessor: {
        preamble: 'G54',
        postamble: 'G53 G0 Z-1',
        spindleDwellSec: 2,
        coolantMode: 'm8',
      },
      operations: [
        {
          id: 'op-1',
          name: 'Rough Pocket',
          enabled: true,
          mode: 'pocket',
          tool: DEFAULT_TOOLS[2], // 1/4" end mill
          maxCutDepthMm: 3,
        },
        {
          id: 'op-2',
          name: 'V-Carve Detail',
          enabled: true,
          mode: 'vcarve',
          tool: DEFAULT_TOOLS[0], // 60 deg V-bit
          maxCutDepthMm: 3,
        },
        {
          id: 'op-3',
          name: 'Second V-Carve (Same Tool)',
          enabled: true,
          mode: 'vcarve',
          tool: DEFAULT_TOOLS[0], // Same V-bit -> no tool change!
          maxCutDepthMm: 2,
        },
      ],
    });

    const res = computeJob(job);
    const lines = res.gcode.trim().split('\n');

    // Preamble and postamble emitted once each
    expect(lines.filter((l) => l === 'G54')).toHaveLength(1);
    expect(lines.filter((l) => l === 'G53 G0 Z-1')).toHaveLength(1);

    // Exactly 2 spindle starts (initial + 1 tool change; op-3 shares tool with op-2)
    expect(lines.filter((l) => l.startsWith('M3 S'))).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('G4 P2'))).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('M8 '))).toHaveLength(2);

    // Exactly 2 M5 + M9 pairs (1 before M0 tool change + 1 at program end)
    expect(lines.filter((l) => l.startsWith('M5 '))).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('M9 '))).toHaveLength(2);

    const m0Idx = lines.findIndex((l) => l.startsWith('M0 '));
    const firstM9Idx = lines.findIndex((l) => l.startsWith('M9 '));
    const secondM8Idx = lines.lastIndexOf('M8 ; Flood coolant / vacuum relay on');
    expect(firstM9Idx).toBeLessThan(m0Idx);
    expect(secondM8Idx).toBeGreaterThan(m0Idx);
  });

  it('computes GRBL axis-synchronized per-axis rapid speed estimation and dwell timing', () => {
    const post = resolvePostProcessorConfig({
      rapidRateXMmMin: 6000, // 100 mm/s
      rapidRateYMmMin: 3000, // 50 mm/s
      rapidRateZMmMin: 600,  // 10 mm/s
      spindleDwellSec: 4,
    });

    // Pure X rapid: 200 mm at 6000 mm/min = 2.0 s
    const rapidX: ToolpathSegment = {
      type: MOVE_RAPID,
      x1: 0,
      y1: 0,
      z1: 5,
      x2: 200,
      y2: 0,
      z2: 5,
      feedRate: 3000,
    };
    expect(estimateSegmentSeconds(rapidX, post)).toBeCloseTo(2.0, 6);

    // Diagonal XY rapid: dx=100mm (1s), dy=100mm (2s) -> Y limits total time to 2.0 s
    const rapidXY: ToolpathSegment = {
      type: MOVE_RAPID,
      x1: 0,
      y1: 0,
      z1: 5,
      x2: 100,
      y2: 100,
      z2: 5,
      feedRate: 3000,
    };
    expect(estimateSegmentSeconds(rapidXY, post)).toBeCloseTo(2.0, 6);

    // Vertical Z rapid: dz=20mm at 600 mm/min = 2.0 s
    const rapidZ: ToolpathSegment = {
      type: MOVE_RAPID,
      x1: 0,
      y1: 0,
      z1: -15,
      x2: 0,
      y2: 0,
      z2: 5,
      feedRate: 3000,
    };
    expect(estimateSegmentSeconds(rapidZ, post)).toBeCloseTo(2.0, 6);

    // Cutting feed move ignores rapid speeds: 60mm at 1200 mm/min = 3.0 s
    const feedSeg: ToolpathSegment = {
      type: MOVE_FEED,
      x1: 0,
      y1: 0,
      z1: -2,
      x2: 60,
      y2: 0,
      z2: -2,
      feedRate: 1200,
    };
    expect(estimateSegmentSeconds(feedSeg, post)).toBeCloseTo(3.0, 6);

    // Total with 1 spindle start adds 4.0 s dwell -> 2 + 2 + 2 + 3 + 4 = 13.0 s
    expect(estimateToolpathSeconds([rapidX, rapidXY, rapidZ, feedSeg], post, 1)).toBeCloseTo(
      13.0,
      6
    );

    // End-to-end computeJob reflects slower rapids + spindle dwell in estimatedSeconds
    const fastRes = computeJob(
      makeBaseJob({
        postProcessor: {
          rapidRateXMmMin: 6000,
          rapidRateYMmMin: 6000,
          rapidRateZMmMin: 3000,
          spindleDwellSec: 0,
        },
      })
    );
    const slowRes = computeJob(
      makeBaseJob({
        postProcessor: {
          rapidRateXMmMin: 600,
          rapidRateYMmMin: 600,
          rapidRateZMmMin: 300,
          spindleDwellSec: 5,
        },
      })
    );
    expect(slowRes.estimatedSeconds).toBeGreaterThan(fastRes.estimatedSeconds + 5);
  });

  it('persists PostProcessorConfig through Zustand store and .ocf JSON round-trips', () => {
    useProjectStore.getState().resetProject();
    useProjectStore.getState().updatePostProcessor({
      preamble: 'G54',
      postamble: 'G53 G0 Z-2',
      spindleDwellSec: 2.5,
      coolantMode: 'm8',
      rapidRateXMmMin: 4500,
      rapidRateYMmMin: 4000,
      rapidRateZMmMin: 900,
    });

    const json = serializeProjectToJson(useProjectStore.getState().getProjectSnapshot());
    const restored = parseProjectFromJson(json);

    expect(restored.job.postProcessor).toEqual({
      preamble: 'G54',
      postamble: 'G53 G0 Z-2',
      spindleDwellSec: 2.5,
      coolantMode: 'm8',
      rapidRateXMmMin: 4500,
      rapidRateYMmMin: 4000,
      rapidRateZMmMin: 900,
    });

    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().job.postProcessor).toEqual(DEFAULT_POST_PROCESSOR);
  });

  it('sanitizes tool names and step names to prevent GRBL G-code comment breakout injection', () => {
    // Direct helper verification: strips CR/LF, tabs, control chars, (, ), ; and caps length
    expect(sanitizeGrblComment('60V)\nG0 Z-50\r\nM3 S24000;(pwn', 'Tool')).toBe(
      '60V G0 Z-50 M3 S24000 pwn'
    );
    expect(sanitizeGrblComment('   \n\r();;\x00\x1f\x7f  ', 'Tool')).toBe('Tool');
    expect(sanitizeGrblComment(null, 'Fallback')).toBe('Fallback');
    expect(sanitizeGrblComment('A'.repeat(200), 'Tool', 40)).toHaveLength(40);

    // Single-op injection payload in tool.name must never emit raw G0/M3/M5 lines
    const maliciousTool = {
      ...DEFAULT_TOOLS[2],
      name: '1/4" End Mill)\nG0 Z-99\r\nM3 S30000 ; injected',
    };
    const singleRes = computeJob(makeBaseJob({ tool: maliciousTool }));
    const singleLines = singleRes.gcode.trim().split('\n');
    expect(singleLines.some((l) => l.startsWith('G0 Z-99'))).toBe(false);
    expect(singleLines.some((l) => l.startsWith('M3 S30000'))).toBe(false);
    const modeLine = singleLines.find((l) => l.startsWith('; Mode:'));
    expect(modeLine).toBeDefined();
    expect(modeLine).not.toContain('(');
    expect(modeLine).not.toContain(')');
    expect(modeLine!.slice(1)).not.toContain(';');

    // Multi-op injection payloads in both tool.name and step.name must stay confined inside comments
    const multiRes = computeJob(
      makeBaseJob({
        multiToolOutputMode: 'combined',
        operations: [
          {
            id: 'op-1',
            name: 'Rough\nG0 Z-80\n; evil',
            enabled: true,
            mode: 'pocket',
            tool: DEFAULT_TOOLS[2],
            maxCutDepthMm: 3,
          },
          {
            id: 'op-2',
            name: 'Detail (foo)\r\nG1 X999 F9999',
            enabled: true,
            mode: 'vcarve',
            tool: {
              ...DEFAULT_TOOLS[0],
              name: '60V)\nG0 Z-75\n(breakout',
            },
            maxCutDepthMm: 2,
          },
        ],
      })
    );
    const multiLines = multiRes.gcode.trim().split('\n');
    expect(multiLines.some((l) => l.startsWith('G0 Z-80'))).toBe(false);
    expect(multiLines.some((l) => l.startsWith('G0 Z-75'))).toBe(false);
    expect(multiLines.some((l) => l.startsWith('G1 X999'))).toBe(false);

    const msgLine = multiLines.find((l) => l.startsWith('(MSG, Change tool to '));
    expect(msgLine).toBeDefined();
    expect(msgLine!.startsWith('(MSG, Change tool to ')).toBe(true);
    expect(msgLine!.endsWith(')')).toBe(true);
    // Exactly one '(' at index 0 and one ')' at the end — zero nested/broken parens
    expect(msgLine!.indexOf('(', 1)).toBe(-1);
    expect(msgLine!.indexOf(')')).toBe(msgLine!.length - 1);
  });

  it('counts non-empty custom preamble and postamble lines deterministically', () => {
    expect(countCustomPostGcodeLines(undefined)).toEqual({
      preambleLines: 0,
      postambleLines: 0,
      totalLines: 0,
    });
    expect(countCustomPostGcodeLines({ preamble: '  \n\r\n  ', postamble: '' })).toEqual({
      preambleLines: 0,
      postambleLines: 0,
      totalLines: 0,
    });
    expect(
      countCustomPostGcodeLines({
        preamble: 'G54 ; Work offset\n\n(MSG, Ready)',
        postamble: '  G53 G0 Z-2  ',
      })
    ).toEqual({
      preambleLines: 2,
      postambleLines: 1,
      totalLines: 3,
    });
  });
});
