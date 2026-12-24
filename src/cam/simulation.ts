import { tessellateArcSegment } from './arcs';
import { computeToolTipOffsetMm } from './solvers/relief';
import {
  JobConfig,
  MOVE_ARC,
  MOVE_RAPID,
  SimulationGrid,
  ToolBit,
  ToolpathSegment,
} from './types';

export interface ToolSegmentBatch {
  tool: ToolBit;
  segments: ToolpathSegment[];
}

function getActiveCutRadiusMm(tool: ToolBit, minZ: number): number {
  const shankR = Math.max(0.05, tool.diameterMm / 2);
  const depth = Math.max(0, -minZ);
  if (depth <= 1e-6) return 0;

  if (tool.type === 'endmill' || tool.type === 'surfacing') {
    return shankR;
  }

  if (tool.type === 'vbit') {
    const rTip = Math.max(0, (tool.tipDiameterMm ?? 0) / 2);
    const halfAngleRad = ((Math.max(1, tool.angleDeg ?? 60) / 2) * Math.PI) / 180;
    return Math.min(shankR, rTip + depth * Math.tan(halfAngleRad));
  }

  // tapered_ballnose
  const rTip = Math.min(shankR, Math.max(0.01, (tool.tipDiameterMm ?? tool.diameterMm) / 2));
  if (depth <= rTip) {
    return Math.sqrt(Math.max(0, rTip * rTip - (rTip - depth) * (rTip - depth)));
  }
  const halfAngleRad = ((Math.max(0.5, tool.angleDeg ?? 10) / 2) * Math.PI) / 180;
  return Math.min(shankR, rTip + (depth - rTip) * Math.tan(halfAngleRad));
}

/**
 * Simulates 2.5D/3D material removal across the top surface of the stock board
 * by sweeping each cutting segment's exact tool cross-section (V-bit, flat endmill,
 * surfacing bit, or tapered ball nose) over a heightfield grid.
 *
 * Pure TypeScript — runs inside `cam.worker.ts` and Node/Vitest with zero DOM/Three imports.
 */
export function simulateStockCarving(
  job: JobConfig,
  batches: ToolSegmentBatch[],
  maxResolution = 160
): SimulationGrid {
  const stockW = Math.max(1, job.stockWidthMm);
  const stockH = Math.max(1, job.stockHeightMm);
  const minFloorZ = -Math.abs(job.stockThicknessMm);

  const aspect = stockW / stockH;
  const width = aspect >= 1 ? maxResolution : Math.max(16, Math.round(maxResolution * aspect));
  const height = aspect >= 1 ? Math.max(16, Math.round(maxResolution / aspect)) : maxResolution;

  const heights = new Float32Array(width * height); // Initialized to 0.0 (top of uncarved stock)
  const dxMm = stockW / (width - 1);
  const dyMm = stockH / (height - 1);

  for (const { tool, segments } of batches) {
    for (const rawSeg of segments) {
      if (rawSeg.type === MOVE_RAPID) continue;
      const expanded =
        rawSeg.type === MOVE_ARC && rawSeg.cx !== undefined && rawSeg.cy !== undefined
          ? tessellateArcSegment(rawSeg, 0.15)
          : [rawSeg];

      for (const seg of expanded) {
        const segMinZ = Math.min(seg.z1, seg.z2);
        if (segMinZ >= -1e-4) continue;

        const activeR = getActiveCutRadiusMm(tool, segMinZ);
        if (activeR <= 1e-5) continue;

        const minX = Math.min(seg.x1, seg.x2) - activeR;
        const maxX = Math.max(seg.x1, seg.x2) + activeR;
        const minY = Math.min(seg.y1, seg.y2) - activeR;
        const maxY = Math.max(seg.y1, seg.y2) + activeR;

        const ix0 = Math.max(0, Math.floor(minX / dxMm));
        const ix1 = Math.min(width - 1, Math.ceil(maxX / dxMm));
        const iy0 = Math.max(0, Math.floor(minY / dyMm));
        const iy1 = Math.min(height - 1, Math.ceil(maxY / dyMm));
        if (ix0 > ix1 || iy0 > iy1) continue;

        const vx = seg.x2 - seg.x1;
        const vy = seg.y2 - seg.y1;
        const vz = seg.z2 - seg.z1;
        const lenSq = vx * vx + vy * vy;

        for (let iy = iy0; iy <= iy1; iy++) {
          const py = iy * dyMm;
          const rowOffset = iy * width;

          for (let ix = ix0; ix <= ix1; ix++) {
            const px = ix * dxMm;

            let t = 0;
            if (lenSq > 1e-10) {
              t = ((px - seg.x1) * vx + (py - seg.y1) * vy) / lenSq;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
            }

            const projX = seg.x1 + t * vx;
            const projY = seg.y1 + t * vy;
            const dist = Math.hypot(px - projX, py - projY);
            if (dist > activeR) continue;

            const toolZ = seg.z1 + t * vz;
            const tipOffset = computeToolTipOffsetMm(dist, tool);
            if (!Number.isFinite(tipOffset)) continue;

            const carvedZ = toolZ + tipOffset;
            if (carvedZ < heights[rowOffset + ix]) {
              heights[rowOffset + ix] = carvedZ < minFloorZ ? minFloorZ : carvedZ;
            }
          }
        }
      }
    }
  }

  return { width, height, heights };
}
