import {
  HeightmapGrid,
  JobConfig,
  MOVE_FEED,
  ReliefParams,
  ToolBit,
  ToolpathSegment,
} from '../types';

const COLLINEAR_Z_TOLERANCE_MM = 0.002;

const DEFAULT_RELIEF: ReliefParams = {
  strategy: 'raster_x',
  includeRoughing: false,
  roughingAllowanceMm: 0.5,
};

/**
 * Computes the vertical profile offset Delta_z(d) >= 0 of a cutting tool
 * at radial distance `radialDistMm` from its rotational axis.
 *
 * - For `tapered_ballnose`:
 *   - d <= r_tip: spherical tip drop r_tip - sqrt(r_tip^2 - d^2)
 *   - r_tip < d <= R_shank: conical wall rise r_tip + (d - r_tip) / tan(alpha)
 * - For `endmill` / `surfacing`: flat bottom (0 for d <= R_shank, Infinity outside).
 * - For `vbit`: flat tip (0 for d <= r_tip), conical wall (d - r_tip) / tan(alpha) up to R_shank.
 */
export function computeToolTipOffsetMm(radialDistMm: number, tool: ToolBit): number {
  const d = Math.max(0, radialDistMm);
  const shankRadius = Math.max(0.05, tool.diameterMm / 2);
  if (d > shankRadius + 1e-9) return Infinity;

  if (tool.type === 'endmill' || tool.type === 'surfacing') {
    return 0;
  }

  if (tool.type === 'vbit') {
    const rTip = Math.max(0, (tool.tipDiameterMm ?? 0) / 2);
    if (d <= rTip) return 0;
    const halfAngleRad = ((Math.max(1, tool.angleDeg ?? 60) / 2) * Math.PI) / 180;
    return (d - rTip) / Math.tan(halfAngleRad);
  }

  // tapered_ballnose
  const rTip = Math.min(shankRadius, Math.max(0.01, (tool.tipDiameterMm ?? tool.diameterMm) / 2));
  if (d <= rTip) {
    return rTip - Math.sqrt(Math.max(0, rTip * rTip - d * d));
  }

  const halfAngleRad = ((Math.max(0.5, tool.angleDeg ?? 10) / 2) * Math.PI) / 180;
  const tanAlpha = Math.tan(halfAngleRad);
  return rTip + (d - rTip) / tanAlpha;
}

/**
 * Applies a 2D morphological dilation (collision envelope) to a heightmap using
 * the given tool's spherical/flat tip and conical taper geometry.
 *
 * Returns a `Float32Array` of safe tool-center Z values in millimeters (`width * height`)
 * where `safeZ[y * width + x] = max_(dx,dy)(z_surface(x+dx, y+dy) - Delta_z(hypot(dx, dy)))`.
 */
export function applyToolCollisionEnvelope(grid: HeightmapGrid, tool: ToolBit): Float32Array {
  const { width, height, pixelSizeMm, minZMm, maxZMm, data } = grid;
  const total = width * height;
  const surfaceZ = new Float32Array(total);
  const zSpan = maxZMm - minZMm;

  for (let i = 0; i < total; i++) {
    const h = Math.max(0, Math.min(1, data[i] ?? 0));
    surfaceZ[i] = minZMm + h * zSpan;
  }

  if (width === 0 || height === 0 || pixelSizeMm <= 0) {
    return surfaceZ;
  }

  const reliefRange = Math.max(0, zSpan);
  const shankRadiusMm = Math.max(0.05, tool.diameterMm / 2);
  const maxKernelPixels = Math.ceil(shankRadiusMm / pixelSizeMm);

  // Precompute pruned circular kernel taps
  const dxList: number[] = [];
  const dyList: number[] = [];
  const dzList: number[] = [];

  for (let ky = -maxKernelPixels; ky <= maxKernelPixels; ky++) {
    for (let kx = -maxKernelPixels; kx <= maxKernelPixels; kx++) {
      if (kx === 0 && ky === 0) continue;
      const distMm = Math.hypot(kx, ky) * pixelSizeMm;
      if (distMm > shankRadiusMm + 1e-9) continue;

      const deltaZ = computeToolTipOffsetMm(distMm, tool);
      if (!Number.isFinite(deltaZ)) continue;
      // Prune taps whose vertical tool rise already clears the entire relief height
      if (deltaZ > reliefRange + 1e-4) continue;

      dxList.push(kx);
      dyList.push(ky);
      dzList.push(deltaZ);
    }
  }

  const tapCount = dxList.length;
  if (tapCount === 0) {
    return surfaceZ;
  }

  const kDx = Int32Array.from(dxList);
  const kDy = Int32Array.from(dyList);
  const kDz = Float32Array.from(dzList);
  const safeZ = new Float32Array(total);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      let bestZ = surfaceZ[rowOffset + x];
      for (let t = 0; t < tapCount; t++) {
        const nx = x + kDx[t];
        const ny = y + kDy[t];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const candidate = surfaceZ[ny * width + nx] - kDz[t];
        if (candidate > bestZ) {
          bestZ = candidate;
        }
      }
      safeZ[rowOffset + x] = bestZ;
    }
  }

  return safeZ;
}

/**
 * Bilinearly samples a physical Z field (width x height) at world coordinates (xMm, yMm).
 */
function sampleFieldBilinear(
  field: Float32Array,
  width: number,
  height: number,
  pixelSizeMm: number,
  xMm: number,
  yMm: number
): number {
  const gx = Math.max(0, Math.min(width - 1, xMm / pixelSizeMm));
  const gy = Math.max(0, Math.min(height - 1, yMm / pixelSizeMm));

  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;

  const z00 = field[y0 * width + x0];
  const z10 = field[y0 * width + x1];
  const z01 = field[y1 * width + x0];
  const z11 = field[y1 * width + x1];

  const top = z00 + (z10 - z00) * fx;
  const bot = z01 + (z11 - z01) * fx;
  return top + (bot - top) * fy;
}

/**
 * Emits simplified linear segments along a single raster line using an O(N) streaming
 * slope-corridor filter, skipping redundant collinear intermediate vertices where Z
 * deviates by less than `toleranceMm` (default 0.002 mm).
 */
function emitSimplifiedRasterRun(
  xs: number[],
  ys: number[],
  zs: number[],
  feedRate: number,
  out: ToolpathSegment[],
  toleranceMm = COLLINEAR_Z_TOLERANCE_MM
): void {
  const n = xs.length;
  if (n < 2) return;

  let anchorIdx = 0;
  let anchorS = 0;
  let curS = 0;
  let minSlope = -Infinity;
  let maxSlope = Infinity;

  const cumS = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    curS += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
    cumS[i] = curS;
  }

  for (let i = 1; i < n; i++) {
    const ds = cumS[i] - anchorS;
    if (ds < 1e-9) continue;

    const dz = zs[i] - zs[anchorIdx];
    const lo = (dz - toleranceMm) / ds;
    const hi = (dz + toleranceMm) / ds;
    const nextMin = Math.max(minSlope, lo);
    const nextMax = Math.min(maxSlope, hi);

    if (nextMin <= nextMax) {
      minSlope = nextMin;
      maxSlope = nextMax;
    } else {
      const endIdx = i - 1;
      if (endIdx > anchorIdx) {
        out.push({
          type: MOVE_FEED,
          x1: xs[anchorIdx],
          y1: ys[anchorIdx],
          z1: zs[anchorIdx],
          x2: xs[endIdx],
          y2: ys[endIdx],
          z2: zs[endIdx],
          feedRate,
        });
      }
      anchorIdx = endIdx;
      anchorS = cumS[anchorIdx];
      const newDs = cumS[i] - anchorS;
      const newDz = zs[i] - zs[anchorIdx];
      minSlope = newDs > 1e-9 ? (newDz - toleranceMm) / newDs : -Infinity;
      maxSlope = newDs > 1e-9 ? (newDz + toleranceMm) / newDs : Infinity;
    }
  }

  // Flush final segment to end of run
  const lastIdx = n - 1;
  if (lastIdx > anchorIdx) {
    out.push({
      type: MOVE_FEED,
      x1: xs[anchorIdx],
      y1: ys[anchorIdx],
      z1: zs[anchorIdx],
      x2: xs[lastIdx],
      y2: ys[lastIdx],
      z2: zs[lastIdx],
      feedRate,
    });
  }
}

function generateRoughingPasses(
  grid: HeightmapGrid,
  roughTool: ToolBit,
  allowanceMm: number,
  maxCutDepthMm: number,
  out: ToolpathSegment[]
): void {
  const envelope = applyToolCollisionEnvelope(grid, roughTool);
  const minAllowedZ = -Math.abs(maxCutDepthMm);
  const allowance = Math.max(0, allowanceMm);

  let minRoughZ = grid.maxZMm;
  for (let i = 0; i < envelope.length; i++) {
    const lifted = Math.min(grid.maxZMm, envelope[i] + allowance);
    const clamped = Math.max(minAllowedZ, lifted);
    envelope[i] = clamped;
    if (clamped < minRoughZ) minRoughZ = clamped;
  }

  if (minRoughZ >= grid.maxZMm - 1e-4) return;

  const stepdown = Math.max(0.2, roughTool.stepdownMm);
  const stepover = Math.max(
    grid.pixelSizeMm,
    roughTool.diameterMm * Math.max(0.1, roughTool.stepoverRatio)
  );
  const maxX = (grid.width - 1) * grid.pixelSizeMm;
  const maxY = (grid.height - 1) * grid.pixelSizeMm;
  const sampleStepX = Math.max(grid.pixelSizeMm, 0.2);

  const depthToCut = grid.maxZMm - minRoughZ;
  const passes = Math.max(1, Math.ceil(depthToCut / stepdown));

  for (let pass = 1; pass <= passes; pass++) {
    const prevZLevel = pass === 1 ? grid.maxZMm : Math.max(minRoughZ, grid.maxZMm - (pass - 1) * stepdown);
    const zLevel = Math.max(minRoughZ, grid.maxZMm - pass * stepdown);

    const rowCount = Math.max(1, Math.floor(maxY / stepover) + 1);
    for (let r = 0; r < rowCount; r++) {
      const y = Math.min(maxY, r * stepover);
      const reverse = r % 2 === 1;
      const stepsX = Math.max(1, Math.ceil(maxX / sampleStepX));

      let runXs: number[] = [];
      let runYs: number[] = [];
      let runZs: number[] = [];

      const flushRun = () => {
        if (runXs.length >= 2) {
          emitSimplifiedRasterRun(runXs, runYs, runZs, roughTool.feedRateMmMin, out);
        }
        runXs = [];
        runYs = [];
        runZs = [];
      };

      for (let s = 0; s <= stepsX; s++) {
        const idx = reverse ? stepsX - s : s;
        const x = Math.min(maxX, idx * sampleStepX);
        const surfZ = sampleFieldBilinear(envelope, grid.width, grid.height, grid.pixelSizeMm, x, y);

        if (surfZ < prevZLevel - 1e-4) {
          runXs.push(x);
          runYs.push(y);
          runZs.push(Math.max(zLevel, surfZ));
        } else {
          flushRun();
        }
      }
      flushRun();
    }
  }
}

function generateFinishingRaster(
  grid: HeightmapGrid,
  tool: ToolBit,
  strategy: ReliefParams['strategy'],
  maxCutDepthMm: number,
  out: ToolpathSegment[]
): void {
  const envelope = applyToolCollisionEnvelope(grid, tool);
  const minAllowedZ = -Math.abs(maxCutDepthMm);
  for (let i = 0; i < envelope.length; i++) {
    if (envelope[i] < minAllowedZ) envelope[i] = minAllowedZ;
  }

  const maxX = (grid.width - 1) * grid.pixelSizeMm;
  const maxY = (grid.height - 1) * grid.pixelSizeMm;
  const effectiveTipDia = tool.tipDiameterMm ?? tool.diameterMm;
  const stepover = Math.max(0.05, effectiveTipDia * Math.max(0.05, tool.stepoverRatio));
  const sampleStep = Math.max(grid.pixelSizeMm, 0.05);

  let prevEndX: number | null = null;
  let prevEndY: number | null = null;
  let prevEndZ: number | null = null;

  const emitLine = (xs: number[], ys: number[], zs: number[]) => {
    if (xs.length < 2) return;
    // Connect adjacent serpentine lines smoothly across the surface without retracting
    if (prevEndX !== null && prevEndY !== null && prevEndZ !== null) {
      if (Math.hypot(xs[0] - prevEndX, ys[0] - prevEndY) > 1e-5) {
        out.push({
          type: MOVE_FEED,
          x1: prevEndX,
          y1: prevEndY,
          z1: prevEndZ,
          x2: xs[0],
          y2: ys[0],
          z2: zs[0],
          feedRate: tool.feedRateMmMin,
        });
      }
    }
    emitSimplifiedRasterRun(xs, ys, zs, tool.feedRateMmMin, out);
    prevEndX = xs[xs.length - 1];
    prevEndY = ys[ys.length - 1];
    prevEndZ = zs[zs.length - 1];
  };

  if (strategy === 'raster_x') {
    const rowCount = Math.max(1, Math.floor(maxY / stepover) + 1);
    const stepsX = Math.max(1, Math.ceil(maxX / sampleStep));

    for (let r = 0; r < rowCount; r++) {
      const y = Math.min(maxY, r * stepover);
      const reverse = r % 2 === 1;
      const xs: number[] = [];
      const ys: number[] = [];
      const zs: number[] = [];

      for (let s = 0; s <= stepsX; s++) {
        const idx = reverse ? stepsX - s : s;
        const x = Math.min(maxX, idx * sampleStep);
        xs.push(x);
        ys.push(y);
        zs.push(sampleFieldBilinear(envelope, grid.width, grid.height, grid.pixelSizeMm, x, y));
      }
      emitLine(xs, ys, zs);
    }
    return;
  }

  if (strategy === 'raster_y') {
    const colCount = Math.max(1, Math.floor(maxX / stepover) + 1);
    const stepsY = Math.max(1, Math.ceil(maxY / sampleStep));

    for (let c = 0; c < colCount; c++) {
      const x = Math.min(maxX, c * stepover);
      const reverse = c % 2 === 1;
      const xs: number[] = [];
      const ys: number[] = [];
      const zs: number[] = [];

      for (let s = 0; s <= stepsY; s++) {
        const idx = reverse ? stepsY - s : s;
        const y = Math.min(maxY, idx * sampleStep);
        xs.push(x);
        ys.push(y);
        zs.push(sampleFieldBilinear(envelope, grid.width, grid.height, grid.pixelSizeMm, x, y));
      }
      emitLine(xs, ys, zs);
    }
    return;
  }

  // strategy === 'raster_45': scan diagonals x + y = d
  const diagStep = stepover * Math.SQRT2;
  const maxDiag = maxX + maxY;
  const diagCount = Math.max(1, Math.floor(maxDiag / diagStep) + 1);

  for (let i = 0; i < diagCount; i++) {
    const d = Math.min(maxDiag, i * diagStep);
    const xStart = Math.max(0, d - maxY);
    const xEnd = Math.min(maxX, d);
    if (xEnd - xStart < 1e-4) continue;

    const diagLen = (xEnd - xStart) * Math.SQRT2;
    const steps = Math.max(1, Math.ceil(diagLen / sampleStep));
    const reverse = i % 2 === 1;

    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];

    for (let s = 0; s <= steps; s++) {
      const t = reverse ? 1 - s / steps : s / steps;
      const x = xStart + (xEnd - xStart) * t;
      const y = d - x;
      xs.push(x);
      ys.push(y);
      zs.push(sampleFieldBilinear(envelope, grid.width, grid.height, grid.pixelSizeMm, x, y));
    }
    emitLine(xs, ys, zs);
  }
}

/**
 * Solves 3D relief carving from a `HeightmapGrid` with tapered ball-nose / endmill
 * collision dilation, optional Z-level roughing passes, and serpentine finishing
 * rasters (`raster_x`, `raster_y`, `raster_45`) with 0.002 mm collinear simplification.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function solveRelief(job: JobConfig): ToolpathSegment[] {
  const grid = job.heightmap;
  if (!grid || grid.width < 2 || grid.height < 2 || grid.data.length < grid.width * grid.height) {
    return [];
  }

  const relief = job.relief ?? DEFAULT_RELIEF;
  const segments: ToolpathSegment[] = [];

  if (relief.includeRoughing) {
    const roughTool = relief.roughingTool ?? job.clearanceTool ?? job.tool;
    generateRoughingPasses(
      grid,
      roughTool,
      relief.roughingAllowanceMm,
      job.maxCutDepthMm,
      segments
    );
  }

  generateFinishingRaster(grid, job.tool, relief.strategy, job.maxCutDepthMm, segments);

  return segments;
}
