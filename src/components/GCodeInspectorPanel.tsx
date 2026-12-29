import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getWorkOriginOffsetMm } from '../cam/post/grbl';
import {
  MultiToolOutputMode,
  PerStepToolpathFile,
  WorkOrigin,
} from '../cam/types';
import {
  computeVirtualWindow,
  findIndexInSorted,
  GCodeFilterKind,
  GCodeHighlightMove,
  GCodeLineCategory,
  getFilteredLineIndices,
  indexGcodeDocument,
  resolveGcodeLineMove,
} from '../utils/gcodeInspector';

export type InspectorStepFile = Omit<PerStepToolpathFile, 'segments'>;

interface InspectorTab {
  id: string;
  label: string;
  sublabel?: string;
  filename: string;
  gcode: string;
}

export interface GCodeInspectorPanelProps {
  combinedGcode: string;
  stepFiles: InspectorStepFile[];
  multiToolOutputMode: MultiToolOutputMode;
  stockWidthMm: number;
  stockHeightMm: number;
  safeZMm: number;
  origin: WorkOrigin;
  onSelectMove: (move: GCodeHighlightMove | null) => void;
  onClose: () => void;
}

const ROW_HEIGHT_PX = 20;

function categoryColorClass(cat: GCodeLineCategory): string {
  switch (cat) {
    case 'comment':
      return 'text-slate-500';
    case 'pause':
      return 'text-rose-300 font-semibold';
    case 'spindle':
      return 'text-violet-300';
    case 'rapid':
      return 'text-amber-300';
    case 'arc':
      return 'text-sky-300';
    case 'feed':
      return 'text-emerald-300';
    case 'other':
    default:
      return 'text-slate-300';
  }
}

/**
 * Full-file virtualized GRBL 1.1+ G-code inspector with per-tool/per-tile `.nc` tabs,
 * `M0` / `M3` / `G0` quick-jump filters, line-number jump, one-click Copy, and click-to-highlight
 * synchronization with `Viewport3D`.
 */
export function GCodeInspectorPanel({
  combinedGcode,
  stepFiles,
  multiToolOutputMode,
  stockWidthMm,
  stockHeightMm,
  safeZMm,
  origin,
  onSelectMove,
  onClose,
}: GCodeInspectorPanelProps) {
  const tabs: InspectorTab[] = useMemo(() => {
    if (stepFiles.length === 0) {
      return [
        {
          id: 'single',
          label: 'Program (.nc)',
          filename: 'toolpath.nc',
          gcode: combinedGcode,
        },
      ];
    }

    const list: InspectorTab[] = [];
    const hasDistinctCombined =
      multiToolOutputMode === 'combined' &&
      combinedGcode.length > 0 &&
      combinedGcode !== stepFiles[0]?.gcode;

    if (hasDistinctCombined) {
      list.push({
        id: 'combined',
        label: 'Combined (M0)',
        sublabel: `${stepFiles.length} steps`,
        filename: 'combined.nc',
        gcode: combinedGcode,
      });
    }

    stepFiles.forEach((sf, idx) => {
      list.push({
        id: sf.stepId || `step-${idx}`,
        label: `${String(idx + 1).padStart(2, '0')} · ${sf.stepName}`,
        sublabel: sf.toolName,
        filename: sf.filename,
        gcode: sf.gcode,
      });
    });

    return list;
  }, [combinedGcode, stepFiles, multiToolOutputMode]);

  const [activeTabId, setActiveTabId] = useState<string>(tabs[0]?.id ?? 'single');
  const [filter, setFilter] = useState<GCodeFilterKind>('all');
  const [selectedLineIdx, setSelectedLineIdx] = useState<number | null>(null);
  const [jumpInput, setJumpInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(220);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  // Keep activeTabId valid when job switches between single-file and multi-file
  useEffect(() => {
    if (activeTab && activeTab.id !== activeTabId) {
      setActiveTabId(activeTab.id);
    }
  }, [activeTab, activeTabId]);

  const doc = useMemo(
    () => indexGcodeDocument(activeTab?.gcode ?? '', safeZMm),
    [activeTab?.gcode, safeZMm]
  );
  const filteredIndices = useMemo(() => getFilteredLineIndices(doc, filter), [doc, filter]);
  const totalVisibleRows = filteredIndices ? filteredIndices.length : doc.lines.length;

  const { offsetX, offsetY } = useMemo(
    () => getWorkOriginOffsetMm(stockWidthMm, stockHeightMm, origin),
    [stockWidthMm, stockHeightMm, origin]
  );

  // Reset scroll & 3D selection cleanly when switching tabs or regenerating G-code
  useEffect(() => {
    setSelectedLineIdx(null);
    onSelectMove(null);
    setScrollTop(0);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [activeTab?.id, activeTab?.gcode, onSelectMove]);

  // Observe scroll viewport height for accurate virtualized row window
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [expanded]);

  // Dismiss inspector with Escape
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    []
  );

  const selectLineByDocIndex = useCallback(
    (docLineIdx: number, scrollIntoView = false) => {
      if (docLineIdx < 0 || docLineIdx >= doc.lines.length) return;
      setSelectedLineIdx(docLineIdx);
      const move = resolveGcodeLineMove(doc.lines, docLineIdx, offsetX, offsetY, safeZMm, doc);
      onSelectMove(move);

      if (scrollIntoView && scrollRef.current) {
        const displayRow = filteredIndices
          ? findIndexInSorted(filteredIndices, docLineIdx)
          : docLineIdx;
        if (displayRow >= 0) {
          const targetTop = Math.max(
            0,
            displayRow * ROW_HEIGHT_PX - Math.floor(viewportHeight / 2) + ROW_HEIGHT_PX
          );
          scrollRef.current.scrollTop = targetTop;
          setScrollTop(targetTop);
        }
      }
    },
    [doc, filteredIndices, offsetX, offsetY, onSelectMove, safeZMm, viewportHeight]
  );

  const handleStepMatch = (direction: 1 | -1) => {
    if (totalVisibleRows === 0) return;
    if (filteredIndices) {
      const curPos =
        selectedLineIdx !== null ? findIndexInSorted(filteredIndices, selectedLineIdx) : -1;
      const nextPos =
        curPos === -1
          ? direction > 0
            ? 0
            : filteredIndices.length - 1
          : (curPos + direction + filteredIndices.length) % filteredIndices.length;
      selectLineByDocIndex(filteredIndices[nextPos], true);
      return;
    }

    const cur = selectedLineIdx ?? (direction > 0 ? -1 : doc.lines.length);
    const next = Math.max(0, Math.min(doc.lines.length - 1, cur + direction));
    selectLineByDocIndex(next, true);
  };

  const handleJumpSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Number.parseInt(jumpInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) return;
    const clampedIdx = Math.min(doc.lines.length - 1, parsed - 1);
    if (filter !== 'all') {
      setFilter('all');
    }
    setSelectedLineIdx(clampedIdx);
    const move = resolveGcodeLineMove(doc.lines, clampedIdx, offsetX, offsetY, safeZMm, doc);
    onSelectMove(move);
    if (scrollRef.current) {
      const targetTop = Math.max(
        0,
        clampedIdx * ROW_HEIGHT_PX - Math.floor(viewportHeight / 2) + ROW_HEIGHT_PX
      );
      scrollRef.current.scrollTop = targetTop;
      setScrollTop(targetTop);
    }
  };

  const handleCopy = async () => {
    const text = activeTab?.gcode ?? '';
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors silently
    }
  };

  const handleListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      handleStepMatch(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      handleStepMatch(-1);
    }
  };

  const vWindow = computeVirtualWindow(
    totalVisibleRows,
    scrollTop,
    viewportHeight,
    ROW_HEIGHT_PX,
    10
  );

  const visibleRows: Array<{ displayIdx: number; docIdx: number }> = [];
  for (let i = vWindow.startIndex; i < vWindow.endIndex; i++) {
    const docIdx = filteredIndices ? filteredIndices[i] : i;
    visibleRows.push({ displayIdx: i, docIdx });
  }

  const filterButtons: Array<{ id: GCodeFilterKind; label: string; count: number }> = [
    { id: 'all', label: 'All', count: doc.lines.length },
    { id: 'M0', label: 'M0', count: doc.m0Indices.length },
    { id: 'M3', label: 'M3', count: doc.m3Indices.length },
    { id: 'G0', label: 'G0', count: doc.g0Indices.length },
  ];

  return (
    <div
      className={`absolute bottom-14 left-4 right-4 z-20 ${
        expanded ? 'h-[440px]' : 'h-72'
      } flex flex-col rounded-lg border border-slate-700 bg-slate-950/95 backdrop-blur shadow-2xl overflow-hidden`}
    >
      {/* Top Header Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-slate-100 whitespace-nowrap">
            GRBL 1.1 Inspector
          </span>
          <span className="font-mono tabular-nums text-[11px] text-slate-400 truncate">
            {doc.lines.length.toLocaleString()} lines · Origin: {origin}
            {activeTab?.filename ? ` · ${activeTab.filename}` : ''}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            disabled={doc.lines.length === 0}
            title="Copy full active .nc G-code to clipboard"
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition ${
              copied
                ? 'border-emerald-500/60 bg-emerald-950/60 text-emerald-300'
                : 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200'
            }`}
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Compact inspector height' : 'Expand inspector height'}
            title={expanded ? 'Compact height' : 'Expand height'}
            className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 p-1 text-slate-300 hover:text-white transition"
          >
            {expanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close G-code inspector"
            title="Close inspector (Esc)"
            className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 p-1 text-slate-300 hover:text-white transition"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Per-Tool / Per-Tile Tabs (shown when multiple files exist) */}
      {tabs.length > 1 && (
        <div
          role="tablist"
          aria-label="Per-tool G-code files"
          className="flex items-center gap-1 overflow-x-auto border-b border-slate-800 bg-slate-950 px-2 py-1"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={`${tab.filename}${tab.sublabel ? ` (${tab.sublabel})` : ''}`}
                onClick={() => setActiveTabId(tab.id)}
                className={`shrink-0 rounded px-2 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200 border border-slate-800'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Filter Pills + Prev/Next Stepper + Line Jump */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-3 py-1 text-[11px]">
        <div className="flex items-center gap-1">
          {filterButtons.map((btn) => {
            const active = filter === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => {
                  setFilter(btn.id);
                  setScrollTop(0);
                  if (scrollRef.current) scrollRef.current.scrollTop = 0;
                }}
                className={`rounded px-2 py-0.5 font-mono tabular-nums text-[10px] transition ${
                  active
                    ? 'bg-sky-600 text-white font-semibold'
                    : 'border border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                {btn.label} ({btn.count.toLocaleString()})
              </button>
            );
          })}
          <div className="ml-1 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => handleStepMatch(-1)}
              disabled={totalVisibleRows === 0}
              aria-label="Previous line"
              title="Previous matching line (Up Arrow)"
              className="rounded border border-slate-800 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 p-0.5 text-slate-300"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleStepMatch(1)}
              disabled={totalVisibleRows === 0}
              aria-label="Next line"
              title="Next matching line (Down Arrow)"
              className="rounded border border-slate-800 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 p-0.5 text-slate-300"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden md:inline text-[10px] text-slate-500">
            Click any line to highlight on 3D toolpath
          </span>
          <form onSubmit={handleJumpSubmit} className="flex items-center gap-1">
            <input
              type="number"
              min="1"
              max={Math.max(1, doc.lines.length)}
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              placeholder="Line #"
              aria-label="Jump to G-code line number"
              className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200"
            >
              Go
            </button>
          </form>
        </div>
      </div>

      {/* Virtualized Full-File Code Listing */}
      <div
        ref={scrollRef}
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-auto font-mono text-[11px] tabular-nums focus:outline-none"
      >
        {totalVisibleRows === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500">
            {doc.lines.length === 0
              ? 'No G-code generated yet.'
              : `No lines matching filter "${filter}".`}
          </div>
        ) : (
          <div style={{ height: vWindow.totalHeight, position: 'relative' }}>
            <div style={{ transform: `translateY(${vWindow.offsetY}px)` }}>
              {visibleRows.map(({ docIdx }) => {
                const lineText = doc.lines[docIdx];
                const cat = doc.categories[docIdx];
                const selected = selectedLineIdx === docIdx;
                return (
                  <div
                    key={docIdx}
                    role="button"
                    tabIndex={-1}
                    onClick={() => selectLineByDocIndex(docIdx, false)}
                    style={{ height: ROW_HEIGHT_PX, lineHeight: `${ROW_HEIGHT_PX}px` }}
                    className={`flex items-center px-3 cursor-pointer select-text whitespace-pre transition-colors ${
                      selected
                        ? 'bg-sky-500/20 border-l-2 border-sky-400 text-white'
                        : 'border-l-2 border-transparent hover:bg-slate-800/70'
                    }`}
                  >
                    <span className="w-14 shrink-0 pr-3 text-right text-[10px] text-slate-500 select-none">
                      {docIdx + 1}
                    </span>
                    <span className={selected ? 'text-sky-100' : categoryColorClass(cat)}>
                      {lineText || ' '}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
