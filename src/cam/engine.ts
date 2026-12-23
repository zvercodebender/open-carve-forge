import { emitGrblGcode } from './post/grbl';
import { solvePrismaticInlay } from './solvers/inlay';
import {
  JobConfig,
  MOVE_FEED,
  ToolpathResult,
  ToolpathSegment,
} from './types';

function computeBasicContourPasses(job: JobConfig): ToolpathSegment[] {
  const segments: ToolpathSegment[] = [];
  const targetDepth = -Math.min(
    Math.abs(job.inlay?.inlayDepthMm ?? 2.0),
    Math.abs(job.maxCutDepthMm)
  );
  const stepdown = Math.max(0.2, job.tool.stepdownMm);
  const passes = Math.max(1, Math.ceil(Math.abs(targetDepth) / stepdown));

  for (let pass = 1; pass <= passes; pass++) {
    const z = Math.max(targetDepth, -pass * stepdown);

    for (const contour of job.contours) {
      if (contour.points.length < 2) continue;
      const pts = contour.points;

      for (let i = 0; i < pts.length - 1; i++) {
        segments.push({
          type: MOVE_FEED,
          x1: pts[i].x,
          y1: pts[i].y,
          z1: z,
          x2: pts[i + 1].x,
          y2: pts[i + 1].y,
          z2: z,
          feedRate: job.tool.feedRateMmMin,
        });
      }

      if (contour.closed && pts.length > 2) {
        const last = pts[pts.length - 1];
        const first = pts[0];
        segments.push({
          type: MOVE_FEED,
          x1: last.x,
          y1: last.y,
          z1: z,
          x2: first.x,
          y2: first.y,
          z2: z,
          feedRate: job.tool.feedRateMmMin,
        });
      }
    }
  }

  return segments;
}

/**
 * Main CAM pipeline entry point.
 * Delegates prismatic inlay modes (`inlay_female_pocket` / `inlay_male_plug`)
 * to `solvePrismaticInlay`, packs transferable TypedArrays for Three.js,
 * and emits deterministic GRBL 1.1+ G-code.
 */
export function computeJob(job: JobConfig): ToolpathResult {
  const segments: ToolpathSegment[] =
    job.mode === 'inlay_female_pocket' || job.mode === 'inlay_male_plug'
      ? solvePrismaticInlay(job)
      : computeBasicContourPasses(job);

  const vertexBuffer = new Float32Array(segments.length * 6);
  const moveTypeBuffer = new Uint8Array(segments.length);
  let totalSeconds = 0;

  segments.forEach((seg, idx) => {
    const offset = idx * 6;
    vertexBuffer[offset] = seg.x1;
    vertexBuffer[offset + 1] = seg.y1;
    vertexBuffer[offset + 2] = seg.z1;
    vertexBuffer[offset + 3] = seg.x2;
    vertexBuffer[offset + 4] = seg.y2;
    vertexBuffer[offset + 5] = seg.z2;
    moveTypeBuffer[idx] = seg.type;

    const dist = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1, seg.z2 - seg.z1);
    totalSeconds += (dist / Math.max(1, seg.feedRate)) * 60;
  });

  const gcode = emitGrblGcode(job, segments);

  return {
    segments,
    vertexBuffer,
    moveTypeBuffer,
    gcode,
    estimatedSeconds: totalSeconds,
  };
}
