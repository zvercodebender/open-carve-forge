/**
 * Pure TypeScript toolpath playback indexing and 3D camera preset geometry helpers.
 * Consumes worker-transferred `Float32Array` vertex buffers and `Uint8Array` move-type flags
 * without any main-thread CAM recalculation. All coordinates and lengths are in millimeters (`mm`).
 */

import { MOVE_ARC, MOVE_FEED, MOVE_RAPID } from '../cam/types';

export type CameraPreset = 'top' | 'front' | 'side' | 'iso' | 'fit';

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
}

export interface PlaybackIndex {
  segmentCount: number;
  totalLengthMm: number;
  /** Cumulative 3D path length in `mm` at the end of segment `i` (length = `segmentCount`). */
  cumulativeLengthMm: Float64Array;
}

export interface PlaybackPose {
  /** Bit tip X position in stock coordinates (`mm`). */
  x: number;
  /** Bit tip Y position in stock coordinates (`mm`). */
  y: number;
  /** Bit tip Z elevation in stock coordinates (`mm`, `Z = 0.0` at top of stock). */
  z: number;
  /** Active move flag (`0 = Rapid G0`, `1 = Feed G1`, `2 = Arc G2/G3`). */
  moveType: typeof MOVE_RAPID | typeof MOVE_FEED | typeof MOVE_ARC;
  /** Zero-based active segment index. */
  segmentIndex: number;
  /** Total segment count in the vertex buffer. */
  segmentCount: number;
  /** Traveled 3D distance in millimeters (`mm`). */
  distanceMm: number;
  /** Total 3D toolpath distance in millimeters (`mm`). */
  totalLengthMm: number;
  /** Normalized progress in `[0, 1]`. */
  progress: number;
}

/** Available toolpath playback speed multipliers. */
export const PLAYBACK_SPEEDS = [0.5, 1, 2, 5, 10] as const;

/**
 * Builds an O(N) cumulative 3D distance index over a worker-transferred toolpath `Float32Array`
 * (`[x1, y1, z1, x2, y2, z2, ...]`) for O(log N) timeline scrubbing.
 * @param vertexBuffer Interleaved segment endpoints in millimeters (`mm`).
 * @returns Precomputed `PlaybackIndex`.
 */
export function buildPlaybackIndex(vertexBuffer: Float32Array | null): PlaybackIndex {
  if (!vertexBuffer || vertexBuffer.length < 6) {
    return {
      segmentCount: 0,
      totalLengthMm: 0,
      cumulativeLengthMm: new Float64Array(0),
    };
  }

  const segmentCount = Math.floor(vertexBuffer.length / 6);
  const cumulativeLengthMm = new Float64Array(segmentCount);
  let total = 0;

  for (let i = 0; i < segmentCount; i++) {
    const off = i * 6;
    const dx = vertexBuffer[off + 3] - vertexBuffer[off];
    const dy = vertexBuffer[off + 4] - vertexBuffer[off + 1];
    const dz = vertexBuffer[off + 5] - vertexBuffer[off + 2];
    const len = Math.hypot(dx, dy, dz);
    total += Number.isFinite(len) ? len : 0;
    cumulativeLengthMm[i] = total;
  }

  return {
    segmentCount,
    totalLengthMm: total,
    cumulativeLengthMm,
  };
}

/**
 * Samples the exact 3D bit tip pose (`mm`) and active move type at normalized `progress` in `[0, 1]`
 * using binary search over `index.cumulativeLengthMm`.
 * @param index Precomputed `PlaybackIndex`.
 * @param vertexBuffer Interleaved segment vertex buffer (`mm`).
 * @param moveTypeBuffer Per-segment move-type flags (`0=Rapid`, `1=Feed`, `2=Arc`).
 * @param progress Normalized timeline position in `[0, 1]`.
 * @returns Interpolated `PlaybackPose`, or `null` when the toolpath is empty.
 */
export function samplePlaybackPose(
  index: PlaybackIndex,
  vertexBuffer: Float32Array | null,
  moveTypeBuffer: Uint8Array | null,
  progress: number
): PlaybackPose | null {
  if (!vertexBuffer || index.segmentCount === 0) return null;

  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const targetDist = clamped * index.totalLengthMm;

  // Binary search for first segment whose cumulative end >= targetDist
  let lo = 0;
  let hi = index.segmentCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (index.cumulativeLengthMm[mid] < targetDist) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const segIdx = lo;
  const segStartDist = segIdx > 0 ? index.cumulativeLengthMm[segIdx - 1] : 0;
  const segEndDist = index.cumulativeLengthMm[segIdx];
  const segLen = segEndDist - segStartDist;
  const t = segLen > 1e-9 ? Math.max(0, Math.min(1, (targetDist - segStartDist) / segLen)) : 0;

  const off = segIdx * 6;
  const x = vertexBuffer[off] + (vertexBuffer[off + 3] - vertexBuffer[off]) * t;
  const y = vertexBuffer[off + 1] + (vertexBuffer[off + 4] - vertexBuffer[off + 1]) * t;
  const z = vertexBuffer[off + 2] + (vertexBuffer[off + 5] - vertexBuffer[off + 2]) * t;

  const rawFlag = moveTypeBuffer ? moveTypeBuffer[segIdx] : MOVE_FEED;
  const moveType: typeof MOVE_RAPID | typeof MOVE_FEED | typeof MOVE_ARC =
    rawFlag === MOVE_RAPID ? MOVE_RAPID : rawFlag === MOVE_ARC ? MOVE_ARC : MOVE_FEED;

  return {
    x,
    y,
    z,
    moveType,
    segmentIndex: segIdx,
    segmentCount: index.segmentCount,
    distanceMm: targetDist,
    totalLengthMm: index.totalLengthMm,
    progress: clamped,
  };
}

/**
 * Computes deterministic Z-up 3D camera coordinates (`mm`) for quick viewport camera presets
 * (`Top`, `Front`, `Side`, `Iso`, and `Fit Stock`) scaled to stock dimensions.
 * @param preset Target camera preset.
 * @param stockWidthMm Stock width along X (`mm`).
 * @param stockHeightMm Stock height along Y (`mm`).
 * @param stockThicknessMm Stock thickness along Z (`mm`).
 * @returns Z-up `CameraPose` (`position`, `target`, `up`).
 */
export function computeCameraPresetPose(
  preset: CameraPreset,
  stockWidthMm: number,
  stockHeightMm: number,
  stockThicknessMm: number
): CameraPose {
  const w = Math.max(10, stockWidthMm);
  const h = Math.max(10, stockHeightMm);
  const t = Math.max(2, stockThicknessMm);
  const cx = w / 2;
  const cy = h / 2;
  const cz = -t * 0.25;
  const maxSpan = Math.max(w, h, t * 2);
  const dist = maxSpan * 1.45;

  switch (preset) {
    case 'top':
      // Tiny -0.01 mm Y offset avoids exact pole gimbal lock in Z-up OrbitControls
      return {
        position: [cx, cy - 0.01, Math.max(w, h) * 1.45],
        target: [cx, cy, 0],
        up: [0, 0, 1],
      };
    case 'front':
      return {
        position: [cx, cy - dist, t * 0.35],
        target: [cx, cy, cz],
        up: [0, 0, 1],
      };
    case 'side':
      return {
        position: [cx + dist, cy, t * 0.35],
        target: [cx, cy, cz],
        up: [0, 0, 1],
      };
    case 'iso':
      return {
        position: [cx + maxSpan * 0.85, cy - maxSpan * 0.95, maxSpan * 0.95],
        target: [cx, cy, cz],
        up: [0, 0, 1],
      };
    case 'fit':
    default:
      return {
        position: [cx, -h * 0.9, Math.max(w, h) * 1.15],
        target: [cx, cy, 0],
        up: [0, 0, 1],
      };
  }
}
