import { Image as ImageIcon, Upload } from 'lucide-react';
import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { BitmapTraceParams, DEFAULT_BITMAP_TRACE_PARAMS } from '../cam/importers/bitmap';
import { pushToast } from '../store/toastStore';
import { DisplayUnit, displayToMm, mmToDisplay, unitLabel } from '../utils/units';

const MAX_TRACE_DIM_PX = 640;

/** Maximum allowed uploaded bitmap file size in bytes (`50 MiB`) before main-thread decoding. */
export const MAX_BITMAP_FILE_BYTES = 50 * 1024 * 1024;

interface DecodedBitmap {
  filename: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface BitmapTracePanelProps {
  displayUnit: DisplayUnit;
  stockWidthMm: number;
  onTrace: (
    width: number,
    height: number,
    rgbaBuffer: ArrayBuffer,
    params: Partial<BitmapTraceParams>,
    filename: string
  ) => void;
}

export function BitmapTracePanel({
  displayUnit,
  stockWidthMm,
  onTrace,
}: BitmapTracePanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [bitmap, setBitmap] = useState<DecodedBitmap | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [params, setParams] = useState<BitmapTraceParams>(() => ({
    ...DEFAULT_BITMAP_TRACE_PARAMS,
    targetWidthMm: Math.round(stockWidthMm * 0.75),
  }));

  const uLabel = unitLabel(displayUnit);
  const lenStep = displayUnit === 'in' ? 0.05 : 1;
  const fineStep = displayUnit === 'in' ? 0.002 : 0.05;
  const toDisp = (mm: number) => mmToDisplay(mm, displayUnit);
  const fromDisp = (val: string, minMm = 0) =>
    Math.max(minMm, displayToMm(Number(val) || 0, displayUnit));

  const triggerTrace = (bmp: DecodedBitmap, nextParams: BitmapTraceParams) => {
    // Copy into a dedicated ArrayBuffer for zero-copy transfer to the Web Worker
    const copy = new Uint8ClampedArray(bmp.rgba.length);
    copy.set(bmp.rgba);
    onTrace(bmp.width, bmp.height, copy.buffer, nextParams, bmp.filename);
  };

  const handleImageFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setDecodeError(null);
    let objectUrl: string | null = null;
    try {
      if (file.size > MAX_BITMAP_FILE_BYTES) {
        throw new Error(
          `Image file (${(file.size / (1024 * 1024)).toFixed(1)} MiB) exceeds maximum allowed size (${Math.round(MAX_BITMAP_FILE_BYTES / (1024 * 1024))} MiB) — resize or compress the image before uploading.`
        );
      }

      objectUrl = URL.createObjectURL(file);
      const srcUrl = objectUrl;
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
        el.src = srcUrl;
      });

      const scale = Math.min(
        1,
        MAX_TRACE_DIM_PX / Math.max(1, img.naturalWidth, img.naturalHeight)
      );
      const width = Math.max(2, Math.round(img.naturalWidth * scale));
      const height = Math.max(2, Math.round(img.naturalHeight * scale));

      const offscreen = document.createElement('canvas');
      offscreen.width = width;
      offscreen.height = height;
      const ctx = offscreen.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const imgData = ctx.getImageData(0, 0, width, height);

      const decoded: DecodedBitmap = {
        filename: file.name,
        width,
        height,
        rgba: imgData.data,
      };
      setBitmap(decoded);
      triggerTrace(decoded, params);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to decode image.';
      setDecodeError(message);
      pushToast({
        id: 'import-bitmap',
        severity: 'error',
        title: message,
        description: file.name,
      });
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    }
  };

  // Render live binarized threshold preview whenever bitmap or threshold/invert changes
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !bitmap) return;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const out = ctx.createImageData(bitmap.width, bitmap.height);
    const src = bitmap.rgba;
    const dst = out.data;
    const thresh = params.threshold;
    const invert = params.invert;

    for (let i = 0; i < src.length; i += 4) {
      const a = src[i + 3] / 255;
      const rawLum = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
      const lum = rawLum * a + 255 * (1 - a);
      const isFg = invert ? lum >= thresh : lum < thresh;
      if (isFg) {
        // Sky-blue highlight for carved regions
        dst[i] = 56;
        dst[i + 1] = 189;
        dst[i + 2] = 248;
        dst[i + 3] = 255;
      } else {
        dst[i] = 15;
        dst[i + 1] = 23;
        dst[i + 2] = 42;
        dst[i + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
  }, [bitmap, params.threshold, params.invert]);

  return (
    <div className="space-y-2 rounded border border-emerald-900/60 bg-slate-950/80 p-3">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-400">
          <ImageIcon className="h-3.5 w-3.5" />
          Bitmap / Image Trace
        </span>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-0.5 text-[11px] text-slate-200 transition"
        >
          <Upload className="h-3 w-3 text-emerald-400" />
          Choose PNG/JPG
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/bmp,.png,.jpg,.jpeg,.webp,.bmp"
        onChange={handleImageFileChange}
        className="hidden"
      />

      {decodeError && <p className="text-[11px] text-rose-400">{decodeError}</p>}

      {bitmap ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span className="truncate">{bitmap.filename}</span>
            <span className="font-mono shrink-0">
              {bitmap.width}×{bitmap.height}px
            </span>
          </div>
          <div className="flex justify-center rounded border border-slate-800 bg-slate-900 p-1">
            <canvas
              ref={previewCanvasRef}
              className="max-h-28 max-w-full object-contain rounded"
            />
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-slate-400">
          Load a black-and-white logo or line art PNG/JPG to trace into closed CNC contours.
        </p>
      )}

      <div className="space-y-1.5">
        <label className="block text-[11px] text-slate-300">
          <div className="flex justify-between">
            <span>Threshold (B&amp;W Cutoff)</span>
            <span className="font-mono text-sky-300">{params.threshold}</span>
          </div>
          <input
            type="range"
            min="1"
            max="254"
            value={params.threshold}
            onChange={(e) =>
              setParams((p) => ({ ...p, threshold: Number(e.target.value) || 128 }))
            }
            className="w-full accent-emerald-500"
          />
        </label>

        <label className="flex items-center justify-between text-[11px] text-slate-300">
          <span>Invert Dark / Light</span>
          <input
            type="checkbox"
            checked={params.invert}
            onChange={(e) => setParams((p) => ({ ...p, invert: e.target.checked }))}
          />
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block text-[11px] text-slate-400">
            <span>Width ({uLabel})</span>
            <input
              type="number"
              step={lenStep}
              value={toDisp(params.targetWidthMm)}
              onChange={(e) =>
                setParams((p) => ({ ...p, targetWidthMm: fromDisp(e.target.value, 5) }))
              }
              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
            />
          </label>
          <label className="block text-[11px] text-slate-400">
            <span>Despeckle (px)</span>
            <input
              type="number"
              min="1"
              max="500"
              value={params.despeckleMinAreaPx}
              onChange={(e) =>
                setParams((p) => ({
                  ...p,
                  despeckleMinAreaPx: Math.max(1, Number(e.target.value) || 1),
                }))
              }
              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="block text-[11px] text-slate-400">
            <span>Smooth (0–5)</span>
            <input
              type="number"
              min="0"
              max="5"
              value={params.smoothingIterations}
              onChange={(e) =>
                setParams((p) => ({
                  ...p,
                  smoothingIterations: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                }))
              }
              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
            />
          </label>
          <label className="block text-[11px] text-slate-400">
            <span>Simplify ({uLabel})</span>
            <input
              type="number"
              step={fineStep}
              value={toDisp(params.simplifyToleranceMm)}
              onChange={(e) =>
                setParams((p) => ({
                  ...p,
                  simplifyToleranceMm: fromDisp(e.target.value, 0.01),
                }))
              }
              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
            />
          </label>
        </div>
      </div>

      <button
        type="button"
        disabled={!bitmap}
        onClick={() => bitmap && triggerTrace(bitmap, params)}
        className="w-full rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-2.5 py-1.5 text-xs font-medium text-white transition"
      >
        Trace Image to Contours
      </button>
    </div>
  );
}
