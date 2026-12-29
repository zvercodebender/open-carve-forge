import { ExternalLink, HelpCircle } from 'lucide-react';
import { MouseEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getDocsUrl } from '../utils/docsUrl';
import {
  computeTooltipPopoverPosition,
  PARAM_TOOLTIPS,
  ParamTooltipKey,
  PopoverPlacement,
} from '../utils/paramTooltips';

interface ParamTooltipProps {
  param: ParamTooltipKey;
}

const POPOVER_WIDTH_PX = 264;
const POPOVER_ESTIMATED_HEIGHT_PX = 216;
const HOVER_CLOSE_DELAY_MS = 140;

function MiniParamDiagram({ param }: { param: ParamTooltipKey }) {
  switch (param) {
    case 'safeZ':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Stock block */}
          <rect x="8" y="46" width="204" height="22" fill="#334155" />
          <line x1="8" y1="46" x2="212" y2="46" stroke="#94a3b8" strokeWidth="1" />
          <text x="12" y="61" fill="#cbd5e1" fontSize="8" fontFamily="monospace">Stock (Z = 0.0)</text>
          {/* Clamp obstacle */}
          <rect x="92" y="28" width="34" height="18" rx="2" fill="#475569" stroke="#f59e0b" strokeWidth="1" />
          <text x="109" y="40" fill="#fbbf24" fontSize="7" textAnchor="middle" fontFamily="monospace">Clamp</text>
          {/* Safe Z guide line */}
          <line x1="8" y1="14" x2="212" y2="14" stroke="#f59e0b" strokeWidth="1" strokeDasharray="3 3" opacity="0.7" />
          <text x="150" y="11" fill="#fbbf24" fontSize="7.5" fontFamily="monospace">Safe Z (G0)</text>
          {/* Cut -> Retract -> Rapid -> Plunge path */}
          <path d="M 32 54 L 62 54" stroke="#38bdf8" strokeWidth="2.2" />
          <path d="M 62 54 L 62 14 L 154 14 L 154 42" fill="none" stroke="#f97316" strokeWidth="1.8" strokeDasharray="3 2" />
          <path d="M 154 42 L 154 54 L 188 54" fill="none" stroke="#38bdf8" strokeWidth="2.2" />
          <circle cx="154" cy="42" r="2.2" fill="#34d399" />
          <text x="160" y="41" fill="#34d399" fontSize="6.5" fontFamily="monospace">+0.5</text>
        </svg>
      );

    case 'workOrigin':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          <rect x="44" y="12" width="132" height="48" rx="2" fill="#1e293b" stroke="#475569" strokeWidth="1.2" />
          {/* 5 origin dots */}
          <circle cx="44" cy="12" r="2.5" fill="#64748b" />
          <circle cx="176" cy="12" r="2.5" fill="#64748b" />
          <circle cx="176" cy="60" r="2.5" fill="#64748b" />
          <circle cx="44" cy="60" r="3" fill="#38bdf8" />
          {/* Active Center X/Y gizmo */}
          <line x1="110" y1="36" x2="136" y2="36" stroke="#f87171" strokeWidth="1.8" />
          <line x1="110" y1="36" x2="110" y2="16" stroke="#34d399" strokeWidth="1.8" />
          <circle cx="110" cy="36" r="3.5" fill="#fbbf24" />
          <text x="139" y="39" fill="#f87171" fontSize="8" fontFamily="monospace">+X</text>
          <text x="114" y="21" fill="#34d399" fontSize="8" fontFamily="monospace">+Y</text>
          <text x="114" y="49" fill="#fbbf24" fontSize="7.5" fontFamily="monospace">(0, 0)</text>
          <text x="10" y="63" fill="#38bdf8" fontSize="7" fontFamily="monospace">BL</text>
        </svg>
      );

    case 'stepover':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Overlapping tool passes */}
          <rect x="24" y="14" width="172" height="40" rx="4" fill="#0f172a" stroke="#334155" strokeWidth="1" />
          <circle cx="62" cy="34" r="18" fill="#38bdf8" fillOpacity="0.18" stroke="#38bdf8" strokeWidth="1.4" />
          <circle cx="84" cy="34" r="18" fill="#38bdf8" fillOpacity="0.18" stroke="#38bdf8" strokeWidth="1.4" />
          <circle cx="106" cy="34" r="18" fill="#38bdf8" fillOpacity="0.18" stroke="#38bdf8" strokeWidth="1.4" />
          <circle cx="62" cy="34" r="2" fill="#f1f5f9" />
          <circle cx="84" cy="34" r="2" fill="#f1f5f9" />
          <line x1="62" y1="62" x2="84" y2="62" stroke="#34d399" strokeWidth="1.6" />
          <line x1="62" y1="58" x2="62" y2="66" stroke="#34d399" strokeWidth="1.2" />
          <line x1="84" y1="58" x2="84" y2="66" stroke="#34d399" strokeWidth="1.2" />
          <text x="90" y="65" fill="#34d399" fontSize="7.5" fontFamily="monospace">Stepover (% × D)</text>
          <line x1="138" y1="34" x2="174" y2="34" stroke="#fbbf24" strokeWidth="1.4" />
          <circle cx="156" cy="34" r="18" fill="none" stroke="#fbbf24" strokeWidth="1" strokeDasharray="2 2" />
          <text x="156" y="30" fill="#fbbf24" fontSize="7.5" textAnchor="middle" fontFamily="monospace">D</text>
        </svg>
      );

    case 'cleanupDirection':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Concentric */}
          <rect x="10" y="10" width="58" height="42" rx="3" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.2" />
          <rect x="18" y="17" width="42" height="28" rx="2" fill="none" stroke="#38bdf8" strokeWidth="1.1" opacity="0.8" />
          <rect x="26" y="24" width="26" height="14" rx="1" fill="none" stroke="#38bdf8" strokeWidth="1" opacity="0.6" />
          <text x="39" y="64" fill="#cbd5e1" fontSize="7" textAnchor="middle" fontFamily="monospace">Concentric</text>
          {/* Linear X */}
          <rect x="81" y="10" width="58" height="42" rx="3" fill="#0f172a" stroke="#334155" strokeWidth="1" />
          <path d="M 86 17 H 134 V 24 H 86 V 31 H 134 V 38 H 86 V 45 H 134" fill="none" stroke="#34d399" strokeWidth="1.3" />
          <text x="110" y="64" fill="#cbd5e1" fontSize="7" textAnchor="middle" fontFamily="monospace">Linear X</text>
          {/* Crosshatch */}
          <rect x="152" y="10" width="58" height="42" rx="3" fill="#0f172a" stroke="#334155" strokeWidth="1" />
          <path d="M 157 18 H 205 M 157 27 H 205 M 157 36 H 205 M 157 45 H 205" stroke="#38bdf8" strokeWidth="1.1" />
          <path d="M 164 14 V 48 M 176 14 V 48 M 188 14 V 48 M 200 14 V 48" stroke="#fbbf24" strokeWidth="1.1" opacity="0.85" />
          <text x="181" y="64" fill="#cbd5e1" fontSize="7" textAnchor="middle" fontFamily="monospace">Crosshatch</text>
        </svg>
      );

    case 'glueGap':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Base female board with V-pocket */}
          <path d="M 12 24 H 64 L 84 62 H 136 L 156 24 H 208 V 68 H 12 Z" fill="#334155" stroke="#64748b" strokeWidth="1" />
          {/* Seated male plug */}
          <path d="M 56 10 H 164 V 18 H 159 L 143 49 H 77 L 61 18 H 56 Z" fill="#0ea5e9" fillOpacity="0.35" stroke="#38bdf8" strokeWidth="1.3" />
          {/* Highlighted Glue Gap underneath */}
          <polygon points="77,49 143,49 136,62 84,62" fill="#f59e0b" fillOpacity="0.35" stroke="#fbbf24" strokeWidth="1" strokeDasharray="2 2" />
          <text x="110" y="58" fill="#fbbf24" fontSize="7.5" textAnchor="middle" fontFamily="monospace">Glue Gap</text>
          <text x="110" y="34" fill="#e0f2fe" fontSize="7.5" textAnchor="middle" fontFamily="monospace">Male Plug</text>
        </svg>
      );

    case 'topAirGap':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Base female board */}
          <path d="M 12 34 H 66 L 84 64 H 136 L 154 34 H 208 V 68 H 12 Z" fill="#334155" stroke="#64748b" strokeWidth="1" />
          {/* Male plug + backing board */}
          <path d="M 46 8 H 174 V 18 H 162 L 142 54 H 78 L 58 18 H 46 Z" fill="#0ea5e9" fillOpacity="0.35" stroke="#38bdf8" strokeWidth="1.3" />
          {/* Highlighted Top Air Gap */}
          <rect x="160" y="18" width="44" height="16" fill="#34d399" fillOpacity="0.22" stroke="#34d399" strokeWidth="1" strokeDasharray="2 2" />
          <text x="182" y="29" fill="#34d399" fontSize="7" textAnchor="middle" fontFamily="monospace">Air Gap</text>
          <line x1="16" y1="26" x2="54" y2="26" stroke="#fbbf24" strokeWidth="1" strokeDasharray="3 2" />
          <text x="14" y="22" fill="#fbbf24" fontSize="6.5" fontFamily="monospace">Saw / Plane</text>
        </svg>
      );

    case 'rampEntry':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Stock cross-section */}
          <rect x="8" y="22" width="204" height="44" fill="#1e293b" />
          <line x1="8" y1="22" x2="212" y2="22" stroke="#94a3b8" strokeWidth="1" />
          {/* Helical spiral on left */}
          <ellipse cx="60" cy="26" rx="22" ry="5" fill="none" stroke="#38bdf8" strokeWidth="1.3" />
          <ellipse cx="60" cy="37" rx="22" ry="5" fill="none" stroke="#38bdf8" strokeWidth="1.3" />
          <ellipse cx="60" cy="48" rx="22" ry="5" fill="none" stroke="#34d399" strokeWidth="1.5" />
          <text x="60" y="62" fill="#cbd5e1" fontSize="7" textAnchor="middle" fontFamily="monospace">Helical G2/G3</text>
          {/* Sloped ramp on right */}
          <path d="M 116 22 L 178 48 L 202 48" fill="none" stroke="#38bdf8" strokeWidth="1.8" />
          <line x1="116" y1="48" x2="178" y2="48" stroke="#475569" strokeWidth="1" strokeDasharray="2 2" />
          <text x="158" y="62" fill="#cbd5e1" fontSize="7" textAnchor="middle" fontFamily="monospace">≤ 5° Ramp</text>
        </svg>
      );

    case 'holdingTabs':
      return (
        <svg viewBox="0 0 220 72" className="w-full h-[68px] rounded bg-slate-950 border border-slate-800 ocf-blueprint-surface" aria-hidden="true">
          {/* Stock + uncut tab bridge */}
          <rect x="10" y="16" width="200" height="44" fill="#1e293b" stroke="#475569" strokeWidth="1" />
          {/* Uncut tab highlighted in emerald */}
          <polygon points="84,60 94,40 126,40 136,60" fill="#10b981" fillOpacity="0.35" stroke="#34d399" strokeWidth="1.3" />
          {/* Toolpath lifting over tab */}
          <path d="M 18 57 H 82 L 94 37 H 126 L 138 57 H 202" fill="none" stroke="#38bdf8" strokeWidth="2" />
          <text x="110" y="32" fill="#34d399" fontSize="7.5" textAnchor="middle" fontFamily="monospace">Tab Width</text>
          <text x="172" y="51" fill="#fbbf24" fontSize="7" textAnchor="middle" fontFamily="monospace">Height</text>
          <line x1="150" y1="40" x2="150" y2="60" stroke="#fbbf24" strokeWidth="1.2" />
        </svg>
      );
  }
}

/**
 * Accessible inline `?` tooltip trigger with mini dark-workshop SVG diagram,
 * plain-English explanation, shop tip, and VitePress deep-link (`Learn more ->`).
 * Renders via React Portal (`position: fixed`) so it never clips inside scrollable sidebars.
 */
export function ParamTooltip({ param }: ParamTooltipProps) {
  const spec = PARAM_TOOLTIPS[param];
  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [placement, setPlacement] = useState<PopoverPlacement>({
    left: 16,
    top: 16,
    side: 'right',
  });

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const updatePlacement = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popEl = popoverRef.current;
    const width = popEl?.offsetWidth || POPOVER_WIDTH_PX;
    const height = popEl?.offsetHeight || POPOVER_ESTIMATED_HEIGHT_PX;
    setPlacement(
      computeTooltipPopoverPosition(
        rect,
        { width: window.innerWidth, height: window.innerHeight },
        { width, height }
      )
    );
  }, []);

  const openPopover = useCallback(() => {
    clearCloseTimer();
    setOpen(true);
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    if (pinned) return;
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [pinned]);

  useEffect(() => {
    if (!open) return;
    updatePlacement();
    const raf = window.requestAnimationFrame(updatePlacement);

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinned(false);
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: globalThis.PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setPinned(false);
        setOpen(false);
      }
    };
    const onReposition = () => updatePlacement();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, updatePlacement]);

  useEffect(() => () => clearCloseTimer(), []);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    clearCloseTimer();
    setPinned((prev) => {
      const next = !prev;
      setOpen(next);
      return next;
    });
  };

  return (
    <span className="inline-flex items-center align-middle ml-1">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Help: ${spec.title}`}
        aria-expanded={open}
        aria-describedby={open ? tooltipId : undefined}
        onClick={handleClick}
        onMouseEnter={openPopover}
        onMouseLeave={scheduleClose}
        onFocus={openPopover}
        onBlur={scheduleClose}
        className="inline-flex items-center justify-center rounded-full text-slate-500 hover:text-sky-300 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 transition"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={tooltipId}
            role="tooltip"
            style={{ left: placement.left, top: placement.top, width: POPOVER_WIDTH_PX }}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleClose}
            className="fixed z-50 rounded-lg border border-slate-700 bg-slate-900/95 p-2.5 shadow-2xl backdrop-blur-sm text-left space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-100">{spec.title}</span>
              <span className="text-[9px] font-mono uppercase tracking-wider text-slate-500">
                CAM Hint
              </span>
            </div>

            <MiniParamDiagram param={param} />

            <p className="text-[11px] leading-relaxed text-slate-300">{spec.summary}</p>
            <p className="text-[10px] leading-snug text-emerald-300/90 border-l-2 border-emerald-500/60 pl-2">
              {spec.shopTip}
            </p>

            <div className="pt-1 border-t border-slate-800 flex items-center justify-between">
              <span className="text-[9px] text-slate-500">Esc to close</span>
              <a
                href={getDocsUrl(spec.docsPath)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-400 hover:text-sky-300 transition"
              >
                <span>Learn more</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>,
          document.body
        )}
    </span>
  );
}
