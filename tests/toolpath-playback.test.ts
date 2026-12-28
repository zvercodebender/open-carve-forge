import { describe, expect, it } from 'vitest';
import { MOVE_ARC, MOVE_FEED, MOVE_RAPID } from '../src/cam/types';
import {
  buildPlaybackIndex,
  CameraPreset,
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
});
