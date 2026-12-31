import { Contour2D, Point2D } from '../types';

/** Maximum allowed bitmap width or height (pixels) for Marching-Squares contour tracing. */
export const MAX_BITMAP_TRACE_DIMENSION = 4096;

/** Maximum allowed total pixel count (`width * height`) for Marching-Squares contour tracing. */
export const MAX_BITMAP_TRACE_PIXELS = 4096 * 4096;

export interface BitmapInput {
  width: number;
  height: number;
  /** Raw RGBA pixel bytes (length = width * height * 4) or 8-bit grayscale (length = width * height) */
  data: Uint8ClampedArray | Uint8Array;
  /** Pixel format; inferred from `data.length` when omitted */
  format?: 'rgba' | 'gray';
}

export interface BitmapTraceParams {
  /** Luminance threshold in [0, 255] (default 128). Darker pixels become carved foreground unless inverted. */
  threshold: number;
  /** Invert black/white selection (default false: dark artwork = carved foreground) */
  invert: boolean;
  /** Minimum connected component area in pixels to keep (despeckle filter, default 9) */
  despeckleMinAreaPx: number;
  /** Corner-preserving smoothing iterations (0..5, default 2) */
  smoothingIterations: number;
  /** Ramer-Douglas-Peucker simplification tolerance in mm (default 0.15) */
  simplifyToleranceMm: number;
  /** Desired carved artwork width on stock in mm (height preserves image aspect ratio) */
  targetWidthMm: number;
  /** Optional layer ID assigned to traced contours (default 'layer-traced') */
  layerId?: string;
}

export const DEFAULT_BITMAP_TRACE_PARAMS: BitmapTraceParams = {
  threshold: 128,
  invert: false,
  despeckleMinAreaPx: 9,
  smoothingIterations: 2,
  simplifyToleranceMm: 0.15,
  targetWidthMm: 70,
  layerId: 'layer-traced',
};

/**
 * Converts RGBA or grayscale pixel buffer into a 1-pixel zero-padded binary mask
 * of dimensions `(width + 2) x (height + 2)`.
 * Transparent pixels are alpha-blended against white (`255`) before thresholding.
 */
function buildPaddedBinaryMask(
  input: BitmapInput,
  threshold: number,
  invert: boolean
): { mask: Uint8Array; pw: number; ph: number } {
  const { width, height, data } = input;
  const pw = width + 2;
  const ph = height + 2;
  const mask = new Uint8Array(pw * ph);

  const isGray =
    input.format === 'gray' ||
    (input.format !== 'rgba' && data.length === width * height);

  const clampedThreshold = Math.max(0, Math.min(255, threshold));

  for (let y = 0; y < height; y++) {
    const dstRow = (y + 1) * pw + 1;
    const srcRow = y * width;
    for (let x = 0; x < width; x++) {
      let lum: number;
      if (isGray) {
        lum = data[srcRow + x] ?? 255;
      } else {
        const off = (srcRow + x) * 4;
        const r = data[off] ?? 255;
        const g = data[off + 1] ?? 255;
        const b = data[off + 2] ?? 255;
        const a = (data[off + 3] ?? 255) / 255;
        const rawLum = 0.299 * r + 0.587 * g + 0.114 * b;
        // Composite over white background so transparent PNG edges trace cleanly
        lum = rawLum * a + 255 * (1 - a);
      }
      const isFg = invert ? lum >= clampedThreshold : lum < clampedThreshold;
      mask[dstRow + x] = isFg ? 1 : 0;
    }
  }

  return { mask, pw, ph };
}

/**
 * Removes isolated foreground speckles and tiny interior background pinholes
 * smaller than `minAreaPx` pixels via iterative 4-connected flood fill.
 */
function despeckleMask(mask: Uint8Array, pw: number, ph: number, minAreaPx: number): void {
  if (minAreaPx <= 1) return;
  const total = pw * ph;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  // Only components strictly smaller than minAreaPx are ever inverted, so cap
  // the component scratch buffer at minAreaPx instead of allocating a full-image array.
  const component = new Int32Array(Math.min(total, minAreaPx));

  for (let targetVal = 1; targetVal >= 0; targetVal--) {
    visited.fill(0);

    for (let y = 1; y < ph - 1; y++) {
      for (let x = 1; x < pw - 1; x++) {
        const startIdx = y * pw + x;
        if (visited[startIdx] || mask[startIdx] !== targetVal) continue;

        let qHead = 0;
        let qTail = 0;
        let compLen = 0;
        let touchesBorder = false;

        visited[startIdx] = 1;
        queue[qTail++] = startIdx;

        while (qHead < qTail) {
          const idx = queue[qHead++];
          if (compLen < minAreaPx) {
            component[compLen] = idx;
          }
          compLen++;

          const cx = idx % pw;
          const cy = (idx - cx) / pw;
          if (cx === 0 || cy === 0 || cx === pw - 1 || cy === ph - 1) {
            touchesBorder = true;
          }

          // 4-connected neighbors
          if (cx > 0) {
            const n = idx - 1;
            if (!visited[n] && mask[n] === targetVal) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cx + 1 < pw) {
            const n = idx + 1;
            if (!visited[n] && mask[n] === targetVal) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cy > 0) {
            const n = idx - pw;
            if (!visited[n] && mask[n] === targetVal) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cy + 1 < ph) {
            const n = idx + pw;
            if (!visited[n] && mask[n] === targetVal) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
        }

        // Never invert the outer background component touching the padded frame
        if (compLen < minAreaPx && !(targetVal === 0 && touchesBorder)) {
          const fillVal = targetVal === 1 ? 0 : 1;
          for (let k = 0; k < compLen; k++) {
            mask[component[k]] = fillVal;
          }
        }
      }
    }
  }
}

/**
 * Extracts exact closed iso-contours from a 1-pixel zero-padded binary mask
 * using Marching Squares. Guaranteed consistent winding (CCW outer boundaries,
 * CW interior holes once mapped to CNC `+Y` up) with zero self-intersections.
 */
function extractMarchingSquaresLoops(mask: Uint8Array, pw: number, ph: number): Point2D[][] {
  const halfStride = pw * 2 + 1;
  const encodeKey = (hx: number, hy: number) => hy * halfStride + hx;
  const nextEdge = new Map<number, number>();

  for (let y = 0; y < ph - 1; y++) {
    const row0 = y * pw;
    const row1 = (y + 1) * pw;
    for (let x = 0; x < pw - 1; x++) {
      const tl = mask[row0 + x];
      const tr = mask[row0 + x + 1];
      const br = mask[row1 + x + 1];
      const bl = mask[row1 + x];
      const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (code === 0 || code === 15) continue;

      const T = encodeKey(2 * x + 1, 2 * y);
      const R = encodeKey(2 * x + 2, 2 * y + 1);
      const B = encodeKey(2 * x + 1, 2 * y + 2);
      const L = encodeKey(2 * x, 2 * y + 1);

      switch (code) {
        case 1:
          nextEdge.set(B, L);
          break;
        case 2:
          nextEdge.set(R, B);
          break;
        case 3:
          nextEdge.set(R, L);
          break;
        case 4:
          nextEdge.set(T, R);
          break;
        case 5:
          nextEdge.set(T, R);
          nextEdge.set(B, L);
          break;
        case 6:
          nextEdge.set(T, B);
          break;
        case 7:
          nextEdge.set(T, L);
          break;
        case 8:
          nextEdge.set(L, T);
          break;
        case 9:
          nextEdge.set(B, T);
          break;
        case 10:
          nextEdge.set(L, T);
          nextEdge.set(R, B);
          break;
        case 11:
          nextEdge.set(R, T);
          break;
        case 12:
          nextEdge.set(L, R);
          break;
        case 13:
          nextEdge.set(B, R);
          break;
        case 14:
          nextEdge.set(L, B);
          break;
      }
    }
  }

  const loops: Point2D[][] = [];
  const visited = new Set<number>();

  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;
    const loop: Point2D[] = [];
    let cur: number | undefined = startKey;

    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const hx = cur % halfStride;
      const hy = (cur - hx) / halfStride;
      // Offset by -0.5 to strip the 1-pixel padding so coordinates align with pixel space [0, w] x [0, h]
      loop.push({ x: hx * 0.5 - 0.5, y: hy * 0.5 - 0.5 });
      cur = nextEdge.get(cur);
    }

    if (loop.length >= 3) {
      loops.push(loop);
    }
  }

  return loops;
}

/**
 * Removes strictly collinear intermediate vertices from a closed loop.
 */
function pruneCollinear(pts: Point2D[], eps = 1e-6): Point2D[] {
  if (pts.length < 4) return pts;
  const out: Point2D[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const cross =
      (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
    if (Math.abs(cross) > eps) {
      out.push(cur);
    }
  }
  return out.length >= 3 ? out : pts;
}

/**
 * Corner-aware Laplacian smoothing on a closed loop: smooths staircase edges while
 * pinning sharp corners where the turn angle exceeds ~65°.
 */
function smoothClosedLoop(pts: Point2D[], iterations: number): Point2D[] {
  if (iterations <= 0 || pts.length < 4) return pts;
  let cur = pts;
  const sharpCosThreshold = Math.cos((65 * Math.PI) / 180);

  for (let iter = 0; iter < iterations; iter++) {
    const n = cur.length;
    const next: Point2D[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const pPrev = cur[(i - 1 + n) % n];
      const pCur = cur[i];
      const pNext = cur[(i + 1) % n];

      const v1x = pCur.x - pPrev.x;
      const v1y = pCur.y - pPrev.y;
      const v2x = pNext.x - pCur.x;
      const v2y = pNext.y - pCur.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);

      if (l1 > 1e-9 && l2 > 1e-9) {
        const cosTurn = (v1x * v2x + v1y * v2y) / (l1 * l2);
        // Preserve crisp right-angle / acute corners
        if (cosTurn < sharpCosThreshold && l1 > 1.5 && l2 > 1.5) {
          next[i] = pCur;
          continue;
        }
      }

      next[i] = {
        x: 0.25 * pPrev.x + 0.5 * pCur.x + 0.25 * pNext.x,
        y: 0.25 * pPrev.y + 0.5 * pCur.y + 0.25 * pNext.y,
      };
    }
    cur = next;
  }

  return cur;
}

function pointSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function rdpOpen(pts: Point2D[], tol: number): Point2D[] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  let maxDist = -1;
  let splitIdx = 0;

  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointSegmentDist(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }

  if (maxDist > tol) {
    const left = rdpOpen(pts.slice(0, splitIdx + 1), tol);
    const right = rdpOpen(pts.slice(splitIdx), tol);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/**
 * Seam-free Ramer-Douglas-Peucker simplification on a closed polygon loop.
 */
function simplifyClosedLoop(pts: Point2D[], tol: number): Point2D[] {
  if (tol <= 1e-6 || pts.length <= 4) return pts;

  // Find two maximally distant vertices to split the loop cleanly
  let idxA = 0;
  let maxDistSq = -1;
  const p0 = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const dSq = (pts[i].x - p0.x) ** 2 + (pts[i].y - p0.y) ** 2;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      idxA = i;
    }
  }

  let idxB = 0;
  maxDistSq = -1;
  const pA = pts[idxA];
  for (let i = 0; i < pts.length; i++) {
    const dSq = (pts[i].x - pA.x) ** 2 + (pts[i].y - pA.y) ** 2;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      idxB = i;
    }
  }

  if (idxA === idxB) return pts;
  const start = Math.min(idxA, idxB);
  const end = Math.max(idxA, idxB);

  const half1 = pts.slice(start, end + 1);
  const half2 = [...pts.slice(end), ...pts.slice(0, start + 1)];

  const simp1 = rdpOpen(half1, tol);
  const simp2 = rdpOpen(half2, tol);
  const merged = [...simp1.slice(0, -1), ...simp2.slice(0, -1)];
  return merged.length >= 3 ? merged : pts;
}

function polygonAbsArea(pts: Point2D[]): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area2) * 0.5;
}

/**
 * Traces a black-and-white / grayscale / RGBA bitmap into closed CNC Cartesian (`+Y` up, mm)
 * `Contour2D[]` polygons, centered on the stock at the requested physical width.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies (runs in Web Workers & Node).
 */
export function traceBitmapToContours(
  input: BitmapInput,
  params: Partial<BitmapTraceParams> = {},
  stockWidthMm = 100,
  stockHeightMm = 100
): Contour2D[] {
  if (
    !Number.isInteger(input.width) ||
    !Number.isInteger(input.height) ||
    input.width < 2 ||
    input.height < 2 ||
    input.data.length === 0
  ) {
    return [];
  }
  const pixelCount = input.width * input.height;
  if (
    input.width > MAX_BITMAP_TRACE_DIMENSION ||
    input.height > MAX_BITMAP_TRACE_DIMENSION
  ) {
    const exceededAxes: string[] = [];
    if (input.width > MAX_BITMAP_TRACE_DIMENSION) {
      exceededAxes.push(`width ${input.width.toLocaleString()}px`);
    }
    if (input.height > MAX_BITMAP_TRACE_DIMENSION) {
      exceededAxes.push(`height ${input.height.toLocaleString()}px`);
    }
    throw new Error(
      `Bitmap dimensions (${input.width}×${input.height}, ${pixelCount.toLocaleString()} pixels; ${exceededAxes.join(' and ')}) exceed maximum allowed ${MAX_BITMAP_TRACE_DIMENSION.toLocaleString()}px per axis — resize or downscale the image before tracing.`
    );
  }
  if (pixelCount > MAX_BITMAP_TRACE_PIXELS) {
    throw new Error(
      `Bitmap size (${input.width}×${input.height} = ${pixelCount.toLocaleString()} pixels) exceeds maximum allowed limit (${MAX_BITMAP_TRACE_PIXELS.toLocaleString()} pixels) — downscale the image before tracing.`
    );
  }
  if (input.format === 'rgba' && input.data.length < pixelCount * 4) {
    throw new Error(
      `Invalid RGBA bitmap buffer length for ${input.width}×${input.height} image: expected at least ${(pixelCount * 4).toLocaleString()} bytes, got ${input.data.length.toLocaleString()} bytes.`
    );
  }
  if (input.format === 'gray' && input.data.length < pixelCount) {
    throw new Error(
      `Invalid grayscale bitmap buffer length for ${input.width}×${input.height} image: expected at least ${pixelCount.toLocaleString()} bytes, got ${input.data.length.toLocaleString()} bytes.`
    );
  }
  if (
    !input.format &&
    input.data.length !== pixelCount &&
    input.data.length < pixelCount * 4
  ) {
    throw new Error(
      `Invalid bitmap buffer length (${input.data.length.toLocaleString()} bytes) for ${input.width}×${input.height} image: expected ${pixelCount.toLocaleString()} bytes (grayscale) or ${(pixelCount * 4).toLocaleString()} bytes (RGBA).`
    );
  }

  const cfg: BitmapTraceParams = {
    ...DEFAULT_BITMAP_TRACE_PARAMS,
    ...params,
  };

  // 1. Binarize with alpha-over-white compositing
  const { mask, pw, ph } = buildPaddedBinaryMask(input, cfg.threshold, cfg.invert);

  // 2. Despeckle small noise islands & pinholes
  despeckleMask(mask, pw, ph, Math.max(1, Math.round(cfg.despeckleMinAreaPx)));

  // 3. Extract closed Marching-Squares iso-contours
  const rawLoops = extractMarchingSquaresLoops(mask, pw, ph);
  if (rawLoops.length === 0) return [];

  // 4. Scale to physical mm and flip image Y-down to CNC Cartesian +Y up
  const aspect = input.height / input.width;
  let physicalWidthMm = Math.max(2, cfg.targetWidthMm);
  let physicalHeightMm = physicalWidthMm * aspect;
  const maxStockH = Math.max(2, stockHeightMm - 4);
  if (physicalHeightMm > maxStockH) {
    physicalHeightMm = maxStockH;
    physicalWidthMm = physicalHeightMm / aspect;
  }
  const mmPerPx = physicalWidthMm / input.width;

  const smoothIter = Math.max(0, Math.min(6, Math.round(cfg.smoothingIterations)));
  const simplifyTol = Math.max(0, cfg.simplifyToleranceMm);
  const layerId = cfg.layerId ?? 'layer-traced';

  const scaledLoops: Point2D[][] = [];
  for (const loop of rawLoops) {
    // Convert pixel space -> mm space (+Y up)
    const mmLoop = loop.map((p) => ({
      x: p.x * mmPerPx,
      y: (input.height - p.y) * mmPerPx,
    }));

    const pruned = pruneCollinear(mmLoop);
    const smoothed = smoothClosedLoop(pruned, smoothIter);
    const simplified = simplifyClosedLoop(smoothed, simplifyTol);

    if (simplified.length >= 3 && polygonAbsArea(simplified) >= 0.05) {
      scaledLoops.push(simplified);
    }
  }

  if (scaledLoops.length === 0) return [];

  // 5. Center traced artwork on the stock
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of scaledLoops) {
    for (const p of loop) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  const shiftX = stockWidthMm / 2 - (minX + maxX) / 2;
  const shiftY = stockHeightMm / 2 - (minY + maxY) / 2;

  return scaledLoops.map((loop, idx) => ({
    id: `trace-${idx + 1}`,
    layerId,
    closed: true,
    points: loop.map((p) => ({
      x: p.x + shiftX,
      y: p.y + shiftY,
    })),
  }));
}
