import { emitGrblGcode } from './post/grbl';
import { solvePrismaticInlay } from './solvers/inlay';
import { solvePocket } from './solvers/pocket';
import { solveMedialAxisVCarve } from './solvers/vcarve';
import { JobConfig, ToolpathResult, ToolpathSegment } from './types';

function dispatchSolver(job: JobConfig): ToolpathSegment[] {
  switch (job.mode) {
    case 'inlay_female_pocket':
    case 'inlay_male_plug':
      return solvePrismaticInlay(job);
    case 'vcarve':
      return solveMedialAxisVCarve(job);
    case 'pocket':
    case 'profile':
      return solvePocket(job);
  }
}

/**
 * Main CAM pipeline entry point.
 * Dispatches each OperationMode to its dedicated pure-TypeScript solver,
 * packs transferable TypedArrays for Three.js, and emits deterministic GRBL 1.1+ G-code.
 */
export function computeJob(job: JobConfig): ToolpathResult {
  const segments = dispatchSolver(job);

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
