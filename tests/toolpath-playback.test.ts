import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { simulateStockCarving } from '../src/cam/simulation';
import { Contour2D, JobConfig, MOVE_ARC, MOVE_FEED, MOVE_RAPID } from '../src/cam/types';
import { getToolAccentColor } from '../src/utils/theme';
import {
  buildPlaybackIndex,
  CameraPreset,
  compositePerToolSimHeights,
  computeCameraPresetPose,
  samplePlaybackPose,
} from '../src/utils/toolpathPlayback';

describe('Toolpath Playback Indexing & 3D Camera Presets (#6)', () => {
  it('builds cumulative 3D distance index and interpolates exact pose & move type along worker buffers', () => {
    // 3 segments:
    // 0: Rapid G0 from (0, 0, 5) -> (10, 0, 5)       len = 10 mm (cum = 10)
    // 1: Feed  G1 from (10, 0, 5) -> (10, 0, -5)     len = 10 mm (cum = 20)
    // 2: Arc   G2 from (10, 0, -5) -> (30, 0, -5)    len = 20 mm (cum = 40)
    const verts = new Float32Array([
      0, 0, 5, 10, 0, 5,
      10, 0, 5, 10, 0, -5,
      10, 0, -5, 30, 0, -5,
    ]);
    const flags = new Uint8Array([MOVE_RAPID, MOVE_FEED, MOVE_ARC]);

    const idx = buildPlaybackIndex(verts);
    expect(idx.segmentCount).toBe(3);
    expect(idx.totalLengthMm).toBeCloseTo(40, 4);

    // 0% -> start of segment 0 (Rapid)
    const p0 = samplePlaybackPose(idx, verts, flags, 0)!;
    expect(p0.x).toBeCloseTo(0, 4);
    expect(p0.z).toBeCloseTo(5, 4);
    expect(p0.moveType).toBe(MOVE_RAPID);
    expect(p0.segmentIndex).toBe(0);

    // 37.5% -> distance 15 mm -> halfway down plunge segment 1 (Feed, Z = 0.0)
    const pMidPlunge = samplePlaybackPose(idx, verts, flags, 0.375)!;
    expect(pMidPlunge.x).toBeCloseTo(10, 4);
    expect(pMidPlunge.z).toBeCloseTo(0, 4);
    expect(pMidPlunge.moveType).toBe(MOVE_FEED);
    expect(pMidPlunge.segmentIndex).toBe(1);

    // 75% -> distance 30 mm -> halfway through Arc segment 2 (x = 20, z = -5)
    const pArc = samplePlaybackPose(idx, verts, flags, 0.75)!;
    expect(pArc.x).toBeCloseTo(20, 4);
    expect(pArc.z).toBeCloseTo(-5, 4);
    expect(pArc.moveType).toBe(MOVE_ARC);
    expect(pArc.segmentIndex).toBe(2);

    // 100% -> exact endpoint of final segment
    const pEnd = samplePlaybackPose(idx, verts, flags, 1)!;
    expect(pEnd.x).toBeCloseTo(30, 4);
    expect(pEnd.z).toBeCloseTo(-5, 4);
    expect(pEnd.segmentIndex).toBe(2);
  });

  it('handles null, empty, and out-of-range progress inputs safely without NaN', () => {
    const emptyIdx = buildPlaybackIndex(null);
    expect(emptyIdx.segmentCount).toBe(0);
    expect(samplePlaybackPose(emptyIdx, null, null, 0.5)).toBeNull();

    const single = new Float32Array([5, 5, 0, 15, 5, -2]);
    const idx = buildPlaybackIndex(single);
    const under = samplePlaybackPose(idx, single, null, -0.5)!;
    const over = samplePlaybackPose(idx, single, null, 2.5)!;
    const nan = samplePlaybackPose(idx, single, null, Number.NaN)!;
    expect(under.progress).toBe(0);
    expect(under.x).toBeCloseTo(5, 4);
    expect(over.progress).toBe(1);
    expect(over.x).toBeCloseTo(15, 4);
    expect(nan.progress).toBe(0);
  });

  it('computes finite, non-gimbal-locked Z-up camera poses for all 5 presets scaled to stock size', () => {
    const presets: CameraPreset[] = ['top', 'front', 'side', 'iso', 'fit'];
    for (const preset of presets) {
      const pose = computeCameraPresetPose(preset, 200, 120, 19);
      for (const n of [...pose.position, ...pose.target, ...pose.up]) {
        expect(Number.isFinite(n)).toBe(true);
      }
      expect(pose.up).toEqual([0, 0, 1]);
      // Target is centered over stock XY
      expect(pose.target[0]).toBeCloseTo(100, 4);
      expect(pose.target[1]).toBeCloseTo(60, 4);
      // Distance from camera to target must be positive and non-degenerate
      const dist = Math.hypot(
        pose.position[0] - pose.target[0],
        pose.position[1] - pose.target[1],
        pose.position[2] - pose.target[2]
      );
      expect(dist).toBeGreaterThan(100);
    }

    // Top view avoids exact [cx, cy, z] pole to prevent OrbitControls gimbal lock
    const top = computeCameraPresetPose('top', 200, 120, 19);
    expect(top.position[2]).toBeGreaterThan(150);
    expect(Math.abs(top.position[1] - top.target[1])).toBeGreaterThan(0);

    // Side view sits along +X; Front view sits along -Y
    const side = computeCameraPresetPose('side', 200, 120, 19);
    const front = computeCameraPresetPose('front', 200, 120, 19);
    expect(side.position[0]).toBeGreaterThan(200);
    expect(front.position[1]).toBeLessThan(0);
  });

  it('tracks per-segment toolIndexBuffer, toolPalette, and playback tool-change markers for multi-bit jobs (#84)', () => {
    const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
    const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;

    const square: Contour2D = {
      id: 'sq',
      closed: true,
      points: [
        { x: 25, y: 25 },
        { x: 75, y: 25 },
        { x: 75, y: 75 },
        { x: 25, y: 75 },
      ],
    };

    // 1. Two-bit prismatic male inlay (1/4" end mill roughing + 60° V-bit detail)
    const twoBitInlay: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 6,
      origin: 'center',
      tool: vbit60,
      clearanceTool: quarterEndmill,
      mode: 'inlay_male_plug',
      inlay: {
        inlayDepthMm: 4,
        glueGapMm: 0.5,
        topAirGapMm: 1,
        mirrorAxis: 'x',
        plugBorderShape: 'box',
        plugBorderMarginMm: 10,
      },
      contours: [square],
    };

    const res = computeJob(twoBitInlay);
    const segCount = Math.floor(res.vertexBuffer.length / 6);
    expect(res.toolIndexBuffer).toBeInstanceOf(Uint8Array);
    expect(res.toolIndexBuffer.length).toBe(segCount);
    expect(res.toolPalette).toHaveLength(2);
    expect(res.toolPalette[0].toolId).toBe(quarterEndmill.id);
    expect(res.toolPalette[1].toolId).toBe(vbit60.id);
    expect(res.toolPalette[0].segmentCount + res.toolPalette[1].segmentCount).toBe(segCount);

    const pbIdx = buildPlaybackIndex(res.vertexBuffer, res.toolIndexBuffer);
    expect(pbIdx.toolChanges).toHaveLength(1);
    expect(pbIdx.toolChanges[0].fromToolIndex).toBe(0);
    expect(pbIdx.toolChanges[0].toToolIndex).toBe(1);
    expect(pbIdx.toolChanges[0].progress).toBeGreaterThan(0.05);
    expect(pbIdx.toolChanges[0].progress).toBeLessThan(0.95);

    const poseBefore = samplePlaybackPose(
      pbIdx,
      res.vertexBuffer,
      res.moveTypeBuffer,
      Math.max(0, pbIdx.toolChanges[0].progress - 0.05),
      res.toolIndexBuffer
    )!;
    const poseAfter = samplePlaybackPose(
      pbIdx,
      res.vertexBuffer,
      res.moveTypeBuffer,
      Math.min(1, pbIdx.toolChanges[0].progress + 0.05),
      res.toolIndexBuffer
    )!;
    expect(poseBefore.toolIndex).toBe(0);
    expect(poseAfter.toolIndex).toBe(1);

    // 2. Multi-op stack reusing 1/4" end mill in step 1 and step 3 shares toolIndex = 0
    const multiOp: JobConfig = {
      ...twoBitInlay,
      clearanceTool: undefined,
      operations: [
        { id: 'op1', name: 'Pocket', enabled: true, mode: 'pocket', tool: quarterEndmill, maxCutDepthMm: 2 },
        { id: 'op2', name: 'V-Carve', enabled: true, mode: 'vcarve', tool: vbit60, maxCutDepthMm: 3 },
        { id: 'op3', name: 'Profile', enabled: true, mode: 'profile', tool: quarterEndmill, maxCutDepthMm: 4 },
      ],
    };
    const multiRes = computeJob(multiOp);
    expect(multiRes.toolPalette).toHaveLength(2);
    expect(multiRes.toolPalette[0].stepNames).toEqual(['Pocket', 'Profile']);
    expect(multiRes.toolPalette[1].stepNames).toEqual(['V-Carve']);
    const multiPb = buildPlaybackIndex(multiRes.vertexBuffer, multiRes.toolIndexBuffer);
    expect(multiPb.toolChanges).toHaveLength(2);
    expect(multiPb.toolChanges[0]).toMatchObject({ fromToolIndex: 0, toToolIndex: 1 });
    expect(multiPb.toolChanges[1]).toMatchObject({ fromToolIndex: 1, toToolIndex: 0 });
  });

  it('composites per-tool carved heightfields accurately and supplies distinct tool colors (#84)', () => {
    const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
    const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;
    const square: Contour2D = {
      id: 'sq',
      closed: true,
      points: [
        { x: 25, y: 25 },
        { x: 75, y: 25 },
        { x: 75, y: 75 },
        { x: 25, y: 75 },
      ],
    };
    const job: JobConfig = {
      stockWidthMm: 100,
      stockHeightMm: 100,
      stockThicknessMm: 19,
      safeZMm: 5,
      maxCutDepthMm: 6,
      origin: 'center',
      tool: vbit60,
      clearanceTool: quarterEndmill,
      mode: 'inlay_male_plug',
      inlay: { inlayDepthMm: 4, glueGapMm: 0.5, topAirGapMm: 1, mirrorAxis: 'x', plugBorderShape: 'box', plugBorderMarginMm: 10 },
      contours: [square],
    };
    const res = computeJob(job);
    const step0 = res.stepFiles![0];
    const step1 = res.stepFiles![1];
    const sim0 = simulateStockCarving(job, [{ tool: quarterEndmill, segments: step0.segments }], 64);
    const sim1 = simulateStockCarving(job, [{ tool: vbit60, segments: step1.segments }], 64);
    const simAll = simulateStockCarving(
      job,
      [
        { tool: quarterEndmill, segments: step0.segments },
        { tool: vbit60, segments: step1.segments },
      ],
      64
    );

    const perTool = [sim0.heights, sim1.heights];
    const toolIds = [quarterEndmill.id, vbit60.id];

    // No hidden tools -> returns combined buffer zero-copy
    expect(compositePerToolSimHeights(perTool, new Set(), toolIds, simAll.heights)).toBe(simAll.heights);

    // Hide V-bit -> returns exact 1/4" end mill carved stock
    const onlyFlat = compositePerToolSimHeights(perTool, new Set([vbit60.id]), toolIds, simAll.heights)!;
    expect(onlyFlat).toBe(sim0.heights);

    // Hide 1/4" end mill -> returns exact V-bit carved stock
    const onlyVbit = compositePerToolSimHeights(perTool, new Set([quarterEndmill.id]), toolIds, simAll.heights)!;
    expect(onlyVbit).toBe(sim1.heights);

    // Hide all tools -> returns flat uncarved top-of-stock (all 0.0)
    const uncarved = compositePerToolSimHeights(
      perTool,
      new Set([quarterEndmill.id, vbit60.id]),
      toolIds,
      simAll.heights
    )!;
    expect(uncarved.every((z) => z === 0)).toBe(true);

    // Element-wise min across per-tool simulations matches combined simulation bit-for-bit
    for (let i = 0; i < simAll.heights.length; i++) {
      expect(Math.min(sim0.heights[i], sim1.heights[i])).toBeCloseTo(simAll.heights[i], 5);
    }

    // Multi-tool swatches are distinct across tools in both themes
    expect(getToolAccentColor(0, 'dark').hex).not.toBe(getToolAccentColor(1, 'dark').hex);
    expect(getToolAccentColor(0, 'bright').hex).not.toBe(getToolAccentColor(1, 'bright').hex);
  });
});
