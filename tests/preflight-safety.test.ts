import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { computePreFlightSummary } from '../src/cam/preflight';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { Contour2D, JobConfig } from '../src/cam/types';

function makeRect(id: string, x: number, y: number, w: number, h: number): Contour2D {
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

describe('Pre-Flight CNC Safety Checklist & Job Summary (src/cam/preflight.ts)', () => {
  const endmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
  const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;

  it('reports clean Safe status with accurate bounds, depth, and rapid metrics for a normal pocket', () => {
    const job: JobConfig = {
      mode: 'pocket',
      stockWidthMm: 120,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 3,
      tool: endmill,
      contours: [makeRect('box', 20, 20, 60, 40)],
      origin: 'center',
    };

    const result = computeJob(job);
    expect(result.preflight).toBeDefined();
    const pf = result.preflight!;
    expect(pf.hasCuttingMoves).toBe(true);
    expect(pf.deepestZMm).toBeCloseTo(-3, 2);
    expect(pf.maxCutDepthActualMm).toBeCloseTo(3, 2);
    expect(pf.isThroughCut).toBe(false);
    expect(pf.stockOverhangMm).toBe(0);
    expect(pf.cutBoundsMm).not.toBeNull();
    expect(pf.cutBoundsMm!.width).toBeGreaterThan(40);
    expect(pf.cutBoundsMm!.width).toBeLessThanOrEqual(60);
    expect(pf.toolChangeCount).toBe(0);
    expect(pf.warnings).toHaveLength(0);
  });

  it('flags exceeds_stock_thickness and through_cut_no_tabs hazards on an untabbed through-profile', () => {
    const job: JobConfig = {
      mode: 'profile',
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 12,
      safeZMm: 5,
      maxCutDepthMm: 13.5,
      tool: endmill,
      contours: [makeRect('part', 30, 30, 50, 50)],
      origin: 'bottom_left',
    };

    const result = computeJob(job);
    const codes = result.preflight!.warnings.map((w) => w.code);
    expect(codes).toContain('exceeds_stock_thickness');
    expect(codes).toContain('through_cut_no_tabs');

    // Adding holding tabs clears through_cut_no_tabs
    const tabbedResult = computeJob({
      ...job,
      maxCutDepthMm: 12,
      profileTabs: { tabWidthMm: 8, tabHeightMm: 2, tabCount: 4 },
    });
    const tabbedCodes = tabbedResult.preflight!.warnings.map((w) => w.code);
    expect(tabbedCodes).not.toContain('through_cut_no_tabs');
    expect(tabbedCodes).not.toContain('exceeds_stock_thickness');
  });

  it('flags out_of_stock_bounds when toolpath overhangs stock edges', () => {
    const job: JobConfig = {
      mode: 'profile',
      stockWidthMm: 80,
      stockHeightMm: 80,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 3,
      tool: endmill,
      contours: [makeRect('oversized', 65, 20, 40, 30)],
      origin: 'bottom_left',
    };

    const result = computeJob(job);
    expect(result.preflight!.stockOverhangMm).toBeGreaterThan(20);
    const overhangWarn = result.preflight!.warnings.find((w) => w.code === 'out_of_stock_bounds');
    expect(overhangWarn).toBeDefined();
    expect(overhangWarn!.severity).toBe('danger');
  });

  it('flags bit_clamped_depth when inlay depth exceeds maxCutDepthMm and flags multi-bit tool changes', () => {
    const job: JobConfig = {
      mode: 'inlay_female_pocket',
      stockWidthMm: 120,
      stockHeightMm: 120,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 3.0,
      tool: vbit60,
      clearanceTool: endmill,
      inlay: {
        inlayDepthMm: 5.0,
        glueGapMm: 1.0,
        topAirGapMm: 1.0,
        mirrorAxis: 'x',
      },
      contours: [makeRect('inlay', 20, 20, 80, 80)],
      origin: 'center',
      multiToolOutputMode: 'separate',
    };

    const result = computeJob(job);
    const pf = result.preflight!;
    const codes = pf.warnings.map((w) => w.code);
    expect(codes).toContain('bit_clamped_depth');
    expect(codes).toContain('multi_bit_tool_change');
    expect(pf.toolChangeCount).toBe(1);
    expect(pf.perTool).toHaveLength(2);
  });

  it('flags low_safe_z and empty_toolpath when Safe Z < 2 mm or no cutting moves exist', () => {
    const emptyJob: JobConfig = {
      mode: 'pocket',
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 1.0,
      maxCutDepthMm: 3,
      tool: endmill,
      contours: [],
    };

    const pf = computePreFlightSummary(emptyJob, [], 0);
    const codes = pf.warnings.map((w) => w.code);
    expect(pf.hasCuttingMoves).toBe(false);
    expect(codes).toContain('empty_toolpath');
    expect(codes).toContain('low_safe_z');
  });

  it('flags custom_post_gcode when custom preamble or postamble lines are configured', () => {
    const baseJob: JobConfig = {
      mode: 'pocket',
      stockWidthMm: 120,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 3,
      tool: endmill,
      contours: [makeRect('box', 20, 20, 60, 40)],
      origin: 'center',
    };

    // Whitespace-only preamble/postamble does not trigger warning
    const clean = computeJob({
      ...baseJob,
      postProcessor: { preamble: '  \n  ', postamble: '\r\n' },
    });
    expect(clean.preflight!.warnings.some((w) => w.code === 'custom_post_gcode')).toBe(false);

    // Non-empty preamble and postamble triggers actionable warning pointing to Export -> Post-Processor
    const custom = computeJob({
      ...baseJob,
      postProcessor: {
        preamble: 'G54\n(MSG, Check clamps)',
        postamble: 'G53 G0 Z-2',
      },
    });
    const warn = custom.preflight!.warnings.find((w) => w.code === 'custom_post_gcode');
    expect(warn).toBeDefined();
    expect(warn!.severity).toBe('warning');
    expect(warn!.targetTab).toBe('export');
    expect(warn!.targetSection).toBe('post');
    expect(warn!.detail).toContain('2 preamble lines');
    expect(warn!.detail).toContain('1 postamble line');
  });
});
