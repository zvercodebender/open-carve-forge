import {
  AlertTriangle,
  BookOpen,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { getDocsUrl } from '../utils/docsUrl';
import {
  BUILTIN_EXAMPLES,
  ExampleProjectId,
  ExampleProjectMeta,
} from '../utils/exampleProjects';
import { DisplayUnit, mmToDisplay, unitLabel } from '../utils/units';

export interface ExampleProjectsModalProps {
  displayUnit: DisplayUnit;
  hasUnsavedChanges: boolean;
  onLoadExample: (example: ExampleProjectMeta) => Promise<void>;
  onDownloadExample: (example: ExampleProjectMeta) => Promise<void>;
  onSaveCurrentProject: () => Promise<void>;
  onClose: () => void;
}

function ExamplePreviewThumb({ id }: { id: ExampleProjectId }) {
  switch (id) {
    case 'prismatic-inlay':
      return (
        <svg viewBox="0 0 180 84" className="w-full h-[80px] rounded border border-slate-800 bg-slate-950 ocf-blueprint-surface" aria-hidden="true">
          <rect x="48" y="8" width="84" height="68" rx="2" fill="#4e331f" stroke="#94a3b8" strokeWidth="1" />
          <polygon points="90,14 114,24 111,48 101,62 90,71 79,62 69,48 66,24" fill="#2b190d" stroke="#38bdf8" strokeWidth="1.4" />
          <polygon points="90,22 106,30 104,47 90,62 76,47 74,30" fill="none" stroke="#38bdf8" strokeWidth="0.8" strokeOpacity="0.55" />
          <polygon points="90,29 101,43 90,57 79,43" fill="#4e331f" stroke="#38bdf8" strokeWidth="1.3" />
          <text x="142" y="70" fill="#94a3b8" fontSize="8" fontFamily="monospace">60° V</text>
        </svg>
      );

    case 'raised-text-plaque':
      return (
        <svg viewBox="0 0 180 84" className="w-full h-[80px] rounded border border-slate-800 bg-slate-950 ocf-blueprint-surface" aria-hidden="true">
          <rect x="14" y="12" width="152" height="60" rx="2" fill="#4e331f" stroke="#94a3b8" strokeWidth="1" />
          <rect x="24" y="21" width="132" height="42" rx="6" fill="#2b190d" stroke="#38bdf8" strokeWidth="1.4" />
          <line x1="28" y1="29" x2="152" y2="29" stroke="#38bdf8" strokeWidth="0.6" strokeOpacity="0.35" />
          <line x1="28" y1="42" x2="152" y2="42" stroke="#38bdf8" strokeWidth="0.6" strokeOpacity="0.35" />
          <line x1="28" y1="55" x2="152" y2="55" stroke="#38bdf8" strokeWidth="0.6" strokeOpacity="0.35" />
          <text x="90" y="48" textAnchor="middle" fill="#d9b27c" stroke="#38bdf8" strokeWidth="0.9" fontSize="22" fontWeight="900" fontFamily="sans-serif">
            FORGE
          </text>
        </svg>
      );

    case 'profile-with-tabs':
      return (
        <svg viewBox="0 0 180 84" className="w-full h-[80px] rounded border border-slate-800 bg-slate-950 ocf-blueprint-surface" aria-hidden="true">
          <rect x="48" y="8" width="84" height="68" rx="2" fill="#4e331f" stroke="#94a3b8" strokeWidth="1" />
          <rect x="59" y="15" width="62" height="54" rx="9" fill="none" stroke="#38bdf8" strokeWidth="1.8" />
          <circle cx="90" cy="42" r="13" fill="#0f172a" stroke="#34d399" strokeWidth="1.5" />
          <line x1="103" y1="42" x2="121" y2="42" stroke="#f97316" strokeWidth="1" strokeDasharray="3 2" />
          <rect x="85" y="12" width="10" height="5" rx="1" fill="#10b981" stroke="#ffffff" strokeWidth="0.8" />
          <rect x="85" y="67" width="10" height="5" rx="1" fill="#10b981" stroke="#ffffff" strokeWidth="0.8" />
          <rect x="56" y="37" width="5" height="10" rx="1" fill="#10b981" stroke="#ffffff" strokeWidth="0.8" />
          <rect x="119" y="37" width="5" height="10" rx="1" fill="#10b981" stroke="#ffffff" strokeWidth="0.8" />
        </svg>
      );

    case 'cxf-stick-engraving':
      return (
        <svg viewBox="0 0 180 84" className="w-full h-[80px] rounded border border-slate-800 bg-slate-950 ocf-blueprint-surface" aria-hidden="true">
          <rect x="18" y="12" width="144" height="60" rx="2" fill="#4e331f" stroke="#94a3b8" strokeWidth="1" />
          <polygon points="32,18 148,18 156,26 156,58 148,66 32,66 24,58 24,26" fill="none" stroke="#38bdf8" strokeWidth="1.2" />
          <text x="90" y="38" textAnchor="middle" fill="none" stroke="#38bdf8" strokeWidth="0.9" fontSize="12" fontFamily="monospace">
            WORKSHOP
          </text>
          <text x="90" y="55" textAnchor="middle" fill="none" stroke="#38bdf8" strokeWidth="0.9" fontSize="11" fontFamily="monospace">
            CNC 01
          </text>
          <line x1="126" y1="36" x2="64" y2="52" stroke="#f97316" strokeWidth="0.9" strokeDasharray="3 2" />
        </svg>
      );

    case 'relief-medallion':
      return (
        <svg viewBox="0 0 180 84" className="w-full h-[80px] rounded border border-slate-800 bg-slate-950 ocf-blueprint-surface" aria-hidden="true">
          <defs>
            <radialGradient id="ocf-relief-grad" cx="42%" cy="38%" r="60%">
              <stop offset="0%" stopColor="#d9a66c" />
              <stop offset="45%" stopColor="#8a5a32" />
              <stop offset="78%" stopColor="#3c2312" />
              <stop offset="92%" stopColor="#b57d4a" />
              <stop offset="100%" stopColor="#5d3b22" />
            </radialGradient>
          </defs>
          <rect x="48" y="8" width="84" height="68" rx="2" fill="#5d3b22" stroke="#94a3b8" strokeWidth="1" />
          <circle cx="90" cy="42" r="29" fill="url(#ocf-relief-grad)" stroke="#38bdf8" strokeWidth="0.8" strokeOpacity="0.65" />
          <polygon
            points="90,22 95,34 108,32 100,42 108,52 95,50 90,62 85,50 72,52 80,42 72,32 85,34"
            fill="#e2b47c"
            fillOpacity="0.75"
            stroke="#fde68a"
            strokeWidth="0.7"
          />
          <line x1="56" y1="22" x2="124" y2="22" stroke="#38bdf8" strokeWidth="0.6" strokeOpacity="0.35" />
          <line x1="56" y1="42" x2="124" y2="42" stroke="#38bdf8" strokeWidth="0.6" strokeOpacity="0.35" />
          <line x1="56" y1="62" x2="124" y2="62" stroke="#38bdf8" strokeWidth="0.6" strokeOpacity="0.35" />
        </svg>
      );
  }
}

/**
 * Quick-Start Example Projects Picker modal presenting the 5 built-in `.ocf` starter projects
 * with 1-click lazy loading, direct `.ocf` download, VitePress guide links, and non-blocking
 * replacement confirmation when unsaved user work is present.
 */
export function ExampleProjectsModal({
  displayUnit,
  hasUnsavedChanges,
  onLoadExample,
  onDownloadExample,
  onSaveCurrentProject,
  onClose,
}: ExampleProjectsModalProps) {
  const [pendingConfirm, setPendingConfirm] = useState<ExampleProjectMeta | null>(null);
  const [loadingId, setLoadingId] = useState<ExampleProjectId | null>(null);
  const [downloadingId, setDownloadingId] = useState<ExampleProjectId | null>(null);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (pendingConfirm) {
          setPendingConfirm(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, pendingConfirm]);

  const uLabel = unitLabel(displayUnit);
  const fmtDim = (mm: number) =>
    displayUnit === 'in' ? mmToDisplay(mm, 'in').toFixed(2) : String(mm);

  const runLoad = async (example: ExampleProjectMeta) => {
    setLoadingId(example.id);
    try {
      await onLoadExample(example);
      onClose();
    } finally {
      setLoadingId(null);
      setPendingConfirm(null);
    }
  };

  const handleLoadClick = (example: ExampleProjectMeta) => {
    if (hasUnsavedChanges) {
      setPendingConfirm(example);
      return;
    }
    void runLoad(example);
  };

  const handleDownloadClick = async (example: ExampleProjectMeta) => {
    setDownloadingId(example.id);
    try {
      await onDownloadExample(example);
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Built-In Example Projects & Quick-Start Picker"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/80 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-100 truncate">
                Quick-Start Example Projects
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Explore every OpenCarveForge mode in one click — or download any{' '}
                <code className="font-mono text-slate-300">.ocf</code> file to customize locally.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close example projects picker"
            title="Close (Esc)"
            className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 p-1.5 text-slate-300 hover:text-white transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Non-blocking Replacement Confirmation Banner */}
        {pendingConfirm && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/50 bg-amber-950/50 px-4 py-2.5 text-xs"
          >
            <div className="flex items-center gap-2 text-amber-200 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Replace your current workspace with <strong>{pendingConfirm.title}</strong>?
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  await onSaveCurrentProject();
                }}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-100 transition"
              >
                <Save className="h-3 w-3 text-sky-400" />
                Save .ocf First
              </button>
              <button
                type="button"
                disabled={loadingId !== null}
                onClick={() => void runLoad(pendingConfirm)}
                className="inline-flex items-center gap-1 rounded bg-amber-600 hover:bg-amber-500 px-2.5 py-1 text-[11px] font-medium text-white transition disabled:opacity-50"
              >
                {loadingId === pendingConfirm.id ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                Replace &amp; Load
              </button>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-300 transition"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Responsive Card Grid */}
        <div className="flex-1 overflow-y-auto p-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {BUILTIN_EXAMPLES.map((ex) => {
              const isLoading = loadingId === ex.id;
              const isDownloading = downloadingId === ex.id;
              return (
                <div
                  key={ex.id}
                  className="flex flex-col justify-between gap-2.5 rounded-lg border border-slate-800 bg-slate-950/70 p-3 hover:border-sky-500/60 transition"
                >
                  <div className="space-y-2">
                    <ExamplePreviewThumb id={ex.id} />

                    <div className="flex items-center justify-between gap-1.5">
                      <span className="rounded border border-sky-500/50 bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                        {ex.modeLabel}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {ex.approxSizeLabel}
                      </span>
                    </div>

                    <div>
                      <h3 className="text-xs font-semibold text-slate-100 leading-snug">
                        {ex.title}
                      </h3>
                      <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">
                        {ex.shortSummary}
                      </p>
                    </div>

                    <div className="space-y-1 border-t border-slate-800 pt-2 text-[10px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Stock</span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {fmtDim(ex.stockWidthMm)} × {fmtDim(ex.stockHeightMm)} ×{' '}
                          {fmtDim(ex.stockThicknessMm)} {uLabel}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Cut Depth</span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {fmtDim(ex.cutDepthMm)} {uLabel}
                        </span>
                      </div>
                      <div className="text-slate-400 truncate" title={ex.recommendedTools}>
                        <span className="text-slate-500">Bits: </span>
                        {ex.recommendedTools}
                      </div>
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={loadingId !== null}
                      onClick={() => handleLoadClick(ex)}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded bg-sky-600 hover:bg-sky-500 px-2.5 py-1.5 text-[11px] font-medium text-white transition disabled:opacity-50"
                    >
                      {isLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      <span>{isLoading ? 'Loading…' : 'Load Demo'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingId !== null}
                      onClick={() => void handleDownloadClick(ex)}
                      title={`Download ${ex.filename}`}
                      aria-label={`Download ${ex.filename}`}
                      className="inline-flex items-center justify-center rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 p-1.5 text-slate-200 transition disabled:opacity-50"
                    >
                      {isDownloading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <a
                      href={getDocsUrl(ex.docsPath)}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Open ${ex.modeLabel} guide`}
                      aria-label={`Open ${ex.modeLabel} guide`}
                      className="inline-flex items-center justify-center gap-0.5 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2 py-1.5 text-[11px] text-slate-200 hover:text-sky-300 transition"
                    >
                      <BookOpen className="h-3 w-3" />
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/60 px-4 py-2 text-[11px] text-slate-400">
          <span>
            Backed by real <code className="font-mono text-slate-300">examples/*.ocf</code> files loaded lazily on demand.
          </span>
          <span className="hidden sm:inline">Press Esc to close</span>
        </div>
      </div>
    </div>
  );
}
