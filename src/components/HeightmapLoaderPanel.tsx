import { Mountain, Upload } from 'lucide-react';
import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { HeightmapLoadOptions } from '../cam/importers/heightmap';
import { HeightmapGrid } from '../cam/types';
import { DisplayUnit, displayToMm, mmToDisplay, unitLabel } from '../utils/units';

export interface HeightmapMetadata {
  filename: string;
  format: 'png' | 'tiff';
  sourceWidth: number;
  sourceHeight: number;
  bitDepth: number;
  channels: number;
  grid: HeightmapGrid;
}

export interface HeightmapLoaderPanelProps {
  displayUnit: DisplayUnit;
  stockWidthMm: number;
  stockHeightMm: number;
  defaultReliefDepthMm: number;
  lastDecoded: HeightmapMetadata | null;
  onImportHeightmap: (
    fileBuffer: ArrayBuffer,
    options: HeightmapLoadOptions,
    filename: string
  ) => void;
}

export function HeightmapLoaderPanel({
  displayUnit,
  stockWidthMm,
  stockHeightMm,
  defaultReliefDepthMm,
  lastDecoded,
  onImportHeightmap,
}: HeightmapLoaderPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [sourceFile, setSourceFile] = useState<{
    filename: string;
    bytes: Uint8Array;
  } | null>(null);
  const [reliefDepthMm, setReliefDepthMm] = useState<number>(defaultReliefDepthMm);
  const [maxResolution, setMaxResolution] = useState<number>(256);
  const [invert, setInvert] = useState<boolean>(false);
  const [normalizeRange, setNormalizeRange] = useState<boolean>(false);
  const [readError, setReadError] = useState<string | null>(null);

  const uLabel = unitLabel(displayUnit);
  const fineStep = displayUnit === 'in' ? 0.01 : 0.25;
  const toDisp = (mm: number) => mmToDisplay(mm, displayUnit);
  const fromDisp = (val: string, minMm = 0.2) =>
    Math.max(minMm, displayToMm(Number(val) || 0, displayUnit));

  const dispatchDecode = (
    file: { filename: string; bytes: Uint8Array },
    depthMm = reliefDepthMm,
    maxRes = maxResolution,
    inv = invert,
    norm = normalizeRange
  ) => {
    // Copy into fresh transferable ArrayBuffer so sourceFile stays reusable for re-decoding
    const copy = new Uint8Array(file.bytes.length);
    copy.set(file.bytes);
    onImportHeightmap(
      copy.buffer,
      {
        targetWidthMm: Math.max(10, stockWidthMm - 10),
        targetHeightMm: Math.max(10, stockHeightMm - 10),
        reliefDepthMm: Math.max(0.2, depthMm),
        maxResolution: maxRes,
        invert: inv,
        normalizeRange: norm,
      },
      file.filename
    );
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setReadError(null);
    try {
      const buf = await file.arrayBuffer();
      const loaded = { filename: file.name, bytes: new Uint8Array(buf) };
      setSourceFile(loaded);
      dispatchDecode(loaded);
    } catch {
      setReadError(`Failed to read ${file.name}`);
    }
  };

  // Render decoded Float32Array HeightmapGrid onto preview canvas (works for TIFFs too!)
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !lastDecoded) return;
    const { width, height, data } = lastDecoded.grid;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imgData = ctx.createImageData(width, height);
    const dst = imgData.data;

    // HeightmapGrid row 0 is bottom (Y=0); canvas row 0 is top -> flip vertically for display
    for (let cy = 0; cy < height; cy++) {
      const srcRow = (height - 1 - cy) * width;
      const dstRow = cy * width * 4;
      for (let cx = 0; cx < width; cx++) {
        const h = Math.max(0, Math.min(1, data[srcRow + cx] ?? 0));
        const v = Math.round(h * 255);
        const off = dstRow + cx * 4;
        dst[off] = v;
        dst[off + 1] = v;
        dst[off + 2] = v;
        dst[off + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }, [lastDecoded]);

  return (
    <div className="space-y-2 rounded border border-amber-900/60 bg-slate-950/80 p-3">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs font-medium text-amber-400">
          <Mountain className="h-3.5 w-3.5" />
          16-Bit Relief Heightmap
        </span>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-0.5 text-[11px] text-slate-200 transition"
        >
          <Upload className="h-3 w-3 text-amber-400" />
          Choose PNG/TIFF
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.tif,.tiff,image/png,image/tiff"
        onChange={handleFileChange}
        className="hidden"
      />

      {readError && <p className="text-[11px] text-rose-400">{readError}</p>}

      {lastDecoded ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span className="truncate">{lastDecoded.filename}</span>
            <span className="font-mono shrink-0 text-amber-300">
              {lastDecoded.bitDepth}-bit {lastDecoded.format.toUpperCase()}
            </span>
          </div>
          <div className="flex justify-center rounded border border-slate-800 bg-slate-900 p-1">
            <canvas
              ref={previewCanvasRef}
              className="max-h-28 max-w-full object-contain rounded"
            />
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
            <span>
              {lastDecoded.sourceWidth}×{lastDecoded.sourceHeight} → {lastDecoded.grid.width}×
              {lastDecoded.grid.height}
            </span>
            <span>{toDisp(lastDecoded.grid.pixelSizeMm)} {uLabel}/px</span>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-slate-400">
          Direct binary 16-bit PNG &amp; 16/32-bit TIFF decoder — preserves all 65,536 Z levels without 8-bit canvas quantization.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="block text-[11px] text-slate-400">
          <span>Relief Depth ({uLabel})</span>
          <input
            type="number"
            step={fineStep}
            value={toDisp(reliefDepthMm)}
            onChange={(e) => setReliefDepthMm(fromDisp(e.target.value, 0.2))}
            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
          />
        </label>
        <label className="block text-[11px] text-slate-400">
          <span>Max Grid (px)</span>
          <select
            value={maxResolution}
            onChange={(e) => setMaxResolution(Number(e.target.value) || 256)}
            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-slate-100"
          >
            <option value={128}>128 (Fast)</option>
            <option value={256}>256 (Balanced)</option>
            <option value={384}>384 (High Detail)</option>
            <option value={512}>512 (Ultra)</option>
          </select>
        </label>
      </div>

      <label className="flex items-center justify-between text-[11px] text-slate-300">
        <span>Invert Z (Black = High)</span>
        <input
          type="checkbox"
          checked={invert}
          onChange={(e) => setInvert(e.target.checked)}
        />
      </label>

      <label className="flex items-center justify-between text-[11px] text-slate-300">
        <span>Auto-Stretch Z Range</span>
        <input
          type="checkbox"
          checked={normalizeRange}
          onChange={(e) => setNormalizeRange(e.target.checked)}
        />
      </label>

      <button
        type="button"
        disabled={!sourceFile}
        onClick={() => sourceFile && dispatchDecode(sourceFile)}
        className="w-full rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 px-2.5 py-1.5 text-xs font-medium text-white transition"
      >
        Apply Heightmap to 3D Relief
      </button>
    </div>
  );
}
