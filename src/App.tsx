import { Download, Layers, Play, Upload } from 'lucide-react';
import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { DEFAULT_TOOLS } from './cam/presets';
import { JobConfig, OperationMode } from './cam/types';
import { Viewport3D } from './components/Viewport3D';
import type { WorkerRequest, WorkerResponse } from './workers/cam.worker';

const SAMPLE_JOB: JobConfig = {
  stockWidthMm: 100,
  stockHeightMm: 100,
  stockThicknessMm: 19,
  safeZMm: 5,
  maxCutDepthMm: 6,
  tool: DEFAULT_TOOLS[0],
  mode: 'inlay_female_pocket',
  inlay: {
    inlayDepthMm: 4.0,
    glueGapMm: 0.5,
    topAirGapMm: 1.0,
    mirrorAxis: 'x',
  },
  contours: [
    {
      id: 'star-shield',
      closed: true,
      points: [
        { x: 50, y: 82 },
        { x: 78, y: 65 },
        { x: 70, y: 24 },
        { x: 50, y: 15 },
        { x: 30, y: 24 },
        { x: 22, y: 65 },
      ],
    },
  ],
};

export function App() {
  const [job, setJob] = useState<JobConfig>(SAMPLE_JOB);
  const [vertexBuffer, setVertexBuffer] = useState<Float32Array | null>(null);
  const [gcode, setGcode] = useState<string>('');
  const [estSeconds, setEstSeconds] = useState<number>(0);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const computeReqIdRef = useRef(0);
  const svgReqIdRef = useRef(0);

  useEffect(() => {
    const worker = new Worker(new URL('./workers/cam.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const data = e.data;
      if (data.type === 'svg_imported') {
        if (data.requestId !== svgReqIdRef.current) return;
        if (data.error || data.contours.length === 0) {
          setImportStatus(data.error ?? 'No supported SVG geometry found.');
          return;
        }
        setImportStatus(`Loaded ${data.contours.length} contour(s)`);
        setJob((prev) => ({ ...prev, contours: data.contours }));
        return;
      }

      if (data.requestId === computeReqIdRef.current) {
        setVertexBuffer(data.vertexBuffer);
        setGcode(data.gcode);
        setEstSeconds(data.estimatedSeconds);
      }
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  useEffect(() => {
    if (!workerRef.current) return;
    computeReqIdRef.current += 1;
    const msg: WorkerRequest = {
      type: 'compute',
      requestId: computeReqIdRef.current,
      job,
    };
    workerRef.current.postMessage(msg);
  }, [job]);

  const handleImportSvgClick = () => {
    fileInputRef.current?.click();
  };

  const handleSvgFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !workerRef.current) return;

    try {
      const svgText = await file.text();
      svgReqIdRef.current += 1;
      setImportStatus(`Importing ${file.name}...`);
      const msg: WorkerRequest = {
        type: 'import_svg',
        requestId: svgReqIdRef.current,
        svgText,
        stockWidthMm: job.stockWidthMm,
        stockHeightMm: job.stockHeightMm,
        marginMm: 10,
        curveToleranceMm: 0.05,
      };
      workerRef.current.postMessage(msg);
    } catch {
      setImportStatus(`Failed to read ${file.name}`);
    }
  };

  const handleDownloadNc = () => {
    const blob = new Blob([gcode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `open-vcarve-${job.mode}.nc`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full w-full">
      {/* Left Sidebar Controls */}
      <aside className="w-80 border-r border-slate-800 bg-slate-900 p-4 flex flex-col gap-4 overflow-y-auto">
        <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
          <Layers className="h-5 w-5 text-sky-400" />
          <h1 className="font-semibold text-base tracking-tight">Open-VCarve TS</h1>
        </div>

        <div className="space-y-2">
          <label className="block text-xs uppercase tracking-wider text-slate-400">
            Vector Geometry
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept=".svg,image/svg+xml"
            onChange={handleSvgFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleImportSvgClick}
            className="w-full flex items-center justify-center gap-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-2 text-sm font-medium text-slate-100 transition"
          >
            <Upload className="h-4 w-4 text-sky-400" />
            Import SVG
          </button>
          {importStatus && <p className="text-xs text-slate-400 truncate">{importStatus}</p>}
        </div>

        <div className="space-y-2">
          <label className="block text-xs uppercase tracking-wider text-slate-400">
            Operation Mode
          </label>
          <select
            value={job.mode}
            onChange={(e) => setJob({ ...job, mode: e.target.value as OperationMode })}
            className="w-full rounded bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-sm"
          >
            <option value="vcarve">V-Carve</option>
            <option value="inlay_female_pocket">V-Carve Inlay (Female Pocket)</option>
            <option value="inlay_male_plug">V-Carve Inlay (Mirrored Male Plug)</option>
            <option value="pocket">2D Pocket</option>
            <option value="profile">2D Profile Cutout</option>
          </select>
        </div>

        <div className="space-y-2">
          <label className="block text-xs uppercase tracking-wider text-slate-400">
            Tool Preset
          </label>
          <select
            value={job.tool.id}
            onChange={(e) => {
              const selected = DEFAULT_TOOLS.find((t) => t.id === e.target.value);
              if (selected) setJob({ ...job, tool: selected });
            }}
            className="w-full rounded bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-sm"
          >
            {DEFAULT_TOOLS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        {job.mode.startsWith('inlay_') && job.inlay && (
          <div className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-3">
            <div className="text-xs font-medium text-sky-400">Prismatic Inlay Allowances</div>
            <label className="flex justify-between text-xs text-slate-300">
              <span>Inlay Depth (mm)</span>
              <input
                type="number"
                step="0.2"
                value={job.inlay.inlayDepthMm}
                onChange={(e) =>
                  setJob({
                    ...job,
                    inlay: { ...job.inlay!, inlayDepthMm: Number(e.target.value) },
                  })
                }
                className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
              />
            </label>
            <label className="flex justify-between text-xs text-slate-300">
              <span>Glue Gap (mm)</span>
              <input
                type="number"
                step="0.1"
                value={job.inlay.glueGapMm}
                onChange={(e) =>
                  setJob({
                    ...job,
                    inlay: { ...job.inlay!, glueGapMm: Number(e.target.value) },
                  })
                }
                className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
              />
            </label>
            <label className="flex justify-between text-xs text-slate-300">
              <span>Top Air Gap (mm)</span>
              <input
                type="number"
                step="0.1"
                value={job.inlay.topAirGapMm}
                onChange={(e) =>
                  setJob({
                    ...job,
                    inlay: { ...job.inlay!, topAirGapMm: Number(e.target.value) },
                  })
                }
                className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
              />
            </label>
            <label className="flex justify-between items-center text-xs text-slate-300">
              <span>Mirror Axis</span>
              <select
                value={job.inlay.mirrorAxis}
                onChange={(e) =>
                  setJob({
                    ...job,
                    inlay: { ...job.inlay!, mirrorAxis: e.target.value as 'x' | 'y' },
                  })
                }
                className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
              >
                <option value="x">X</option>
                <option value="y">Y</option>
              </select>
            </label>
          </div>
        )}

        <div className="mt-auto space-y-2 border-t border-slate-800 pt-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1">
              <Play className="h-3.5 w-3.5 text-emerald-400" /> Est. Runtime
            </span>
            <span className="font-mono text-slate-200">{estSeconds.toFixed(1)}s</span>
          </div>
          <button
            onClick={handleDownloadNc}
            className="w-full flex items-center justify-center gap-2 rounded bg-sky-600 hover:bg-sky-500 px-3 py-2 text-sm font-medium text-white transition"
          >
            <Download className="h-4 w-4" />
            Export GRBL (.nc)
          </button>
        </div>
      </aside>

      {/* Main 3D Viewport */}
      <main className="flex-1 relative">
        <Viewport3D
          stockWidthMm={job.stockWidthMm}
          stockHeightMm={job.stockHeightMm}
          stockThicknessMm={job.stockThicknessMm}
          vertexBuffer={vertexBuffer}
        />
      </main>
    </div>
  );
}
