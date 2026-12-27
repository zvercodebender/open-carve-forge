import {
  AlertOctagon,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Info,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import { PreFlightSummary, PreFlightWarning } from '../cam/types';
import { DisplayUnit, mmToDisplay, unitLabel } from '../utils/units';

interface PreFlightSummaryCardProps {
  preflight: PreFlightSummary | null;
  stockWidthMm: number;
  stockHeightMm: number;
  displayUnit: DisplayUnit;
  onWarningClick: (warning: PreFlightWarning) => void;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

/**
 * Scannable pre-export CNC safety checklist & job envelope summary card.
 * Renders worker-computed Z-depth vs. stock thickness, X/Y cut envelope vs. stock bounds,
 * per-tool runtime breakdown, and clickable warning badges in the active `mm`/`in` display unit.
 */
export function PreFlightSummaryCard({
  preflight,
  stockWidthMm,
  stockHeightMm,
  displayUnit,
  onWarningClick,
}: PreFlightSummaryCardProps) {
  const [expanded, setExpanded] = useState(false);

  if (!preflight) return null;

  const uLabel = unitLabel(displayUnit);
  const fmtLen = (mm: number) =>
    mmToDisplay(mm, displayUnit).toFixed(displayUnit === 'in' ? 3 : 1);

  const dangerCount = preflight.warnings.filter((w) => w.severity === 'danger').length;
  const warnCount = preflight.warnings.filter((w) => w.severity === 'warning').length;
  const exceedsStock = preflight.warnings.some((w) => w.code === 'exceeds_stock_thickness');
  const outOfBounds = preflight.stockOverhangMm > 0.05;

  const statusBadge =
    dangerCount > 0 ? (
      <span className="flex items-center gap-1 rounded border border-rose-500/60 bg-rose-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
        <AlertOctagon className="h-3 w-3" />
        {dangerCount} Hazard{dangerCount === 1 ? '' : 's'}
      </span>
    ) : warnCount > 0 ? (
      <span className="flex items-center gap-1 rounded border border-amber-500/60 bg-amber-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
        <AlertTriangle className="h-3 w-3" />
        {warnCount} Warning{warnCount === 1 ? '' : 's'}
      </span>
    ) : (
      <span className="flex items-center gap-1 rounded border border-emerald-600/50 bg-emerald-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
        <ShieldCheck className="h-3 w-3" />
        Safe
      </span>
    );

  return (
    <div
      className={`space-y-2 rounded border p-2.5 ${
        dangerCount > 0
          ? 'border-rose-700/70 bg-rose-950/20'
          : warnCount > 0
            ? 'border-amber-700/60 bg-amber-950/15'
            : 'border-slate-800 bg-slate-950/70'
      }`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-2 text-xs font-medium text-slate-200 hover:text-white transition"
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <span className="truncate">Pre-Flight Safety Check</span>
        </span>
        {statusBadge}
      </button>

      {/* Compact 3-Metric Envelope & Depth Strip */}
      <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums">
        <div className="rounded border border-slate-800 bg-slate-900/80 px-1.5 py-1">
          <div className="text-[9px] font-sans text-slate-400">Deepest Z</div>
          <div
            className={`font-semibold truncate ${
              exceedsStock
                ? 'text-rose-300'
                : preflight.isThroughCut
                  ? 'text-amber-300'
                  : 'text-slate-100'
            }`}
            title={`Max cut depth ${fmtLen(preflight.maxCutDepthActualMm)} ${uLabel} vs. stock thickness ${fmtLen(preflight.stockThicknessMm)} ${uLabel}`}
          >
            {fmtLen(preflight.deepestZMm)} / {fmtLen(preflight.stockThicknessMm)}
          </div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/80 px-1.5 py-1">
          <div className="text-[9px] font-sans text-slate-400">Cut XY ({uLabel})</div>
          <div
            className={`font-semibold truncate ${outOfBounds ? 'text-rose-300' : 'text-slate-100'}`}
            title={
              preflight.cutBoundsMm
                ? `Cut envelope ${fmtLen(preflight.cutBoundsMm.width)} × ${fmtLen(preflight.cutBoundsMm.height)} ${uLabel} (Stock: ${fmtLen(stockWidthMm)} × ${fmtLen(stockHeightMm)} ${uLabel})`
                : 'No cutting moves'
            }
          >
            {preflight.cutBoundsMm
              ? `${fmtLen(preflight.cutBoundsMm.width)}×${fmtLen(preflight.cutBoundsMm.height)}`
              : '—'}
          </div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/80 px-1.5 py-1">
          <div className="text-[9px] font-sans text-slate-400">G0 Rapid</div>
          <div
            className="font-semibold text-slate-100 truncate"
            title={`Total lateral G0 air travel: ${fmtLen(preflight.lateralRapidDistanceMm)} ${uLabel}`}
          >
            {fmtLen(preflight.lateralRapidDistanceMm)} {uLabel}
          </div>
        </div>
      </div>

      {/* Clickable Warning Badges */}
      {preflight.warnings.length > 0 && (
        <div className="space-y-1">
          {preflight.warnings.map((w) => {
            const isDanger = w.severity === 'danger';
            const isWarn = w.severity === 'warning';
            return (
              <button
                key={w.id}
                type="button"
                onClick={() => onWarningClick(w)}
                title={`${w.detail} (Click to jump to settings)`}
                className={`w-full flex items-start gap-1.5 rounded border px-2 py-1 text-left text-[11px] transition ${
                  isDanger
                    ? 'border-rose-600/60 bg-rose-950/60 text-rose-200 hover:bg-rose-900/60'
                    : isWarn
                      ? 'border-amber-600/60 bg-amber-950/50 text-amber-200 hover:bg-amber-900/50'
                      : 'border-sky-700/60 bg-sky-950/40 text-sky-200 hover:bg-sky-900/40'
                }`}
              >
                {isDanger ? (
                  <AlertOctagon className="h-3.5 w-3.5 shrink-0 mt-0.5 text-rose-400" />
                ) : isWarn ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                ) : (
                  <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-400" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium leading-tight">{w.title}</span>
                  {expanded && (
                    <span className="block text-[10px] opacity-85 leading-snug mt-0.5">
                      {w.detail}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Expanded Per-Tool Runtime & Bounds Detail */}
      {expanded && (
        <div className="space-y-1.5 border-t border-slate-800 pt-1.5 text-[11px]">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
            Per-Tool Summary ({preflight.perTool.length})
          </div>
          <div className="space-y-1">
            {preflight.perTool.map((item) => (
              <div
                key={item.stepId}
                className="flex items-center justify-between gap-2 rounded bg-slate-900/70 px-2 py-1 text-[10px]"
              >
                <span className="truncate text-slate-200" title={`${item.stepName} — ${item.toolName}`}>
                  {item.toolName}
                </span>
                <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                  Z {fmtLen(item.deepestZMm)} · {formatDuration(item.estimatedSeconds)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
