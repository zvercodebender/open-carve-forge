import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ToastItem, ToastSeverity, useToastStore } from '../store/toastStore';

function severityStyle(severity: ToastSeverity): {
  cardBorder: string;
  iconColor: string;
  actionClass: string;
  Icon: typeof Info;
} {
  switch (severity) {
    case 'success':
      return {
        cardBorder: 'border-emerald-500/60',
        iconColor: 'text-emerald-400',
        actionClass:
          'border-emerald-500/50 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60',
        Icon: CheckCircle2,
      };
    case 'warning':
      return {
        cardBorder: 'border-amber-500/60',
        iconColor: 'text-amber-400',
        actionClass:
          'border-amber-500/50 bg-amber-950/60 text-amber-200 hover:bg-amber-900/60',
        Icon: AlertTriangle,
      };
    case 'error':
      return {
        cardBorder: 'border-rose-500/60',
        iconColor: 'text-rose-400',
        actionClass:
          'border-rose-500/60 bg-rose-950/60 text-rose-200 hover:bg-rose-900/60',
        Icon: AlertCircle,
      };
    case 'info':
    default:
      return {
        cardBorder: 'border-sky-500/60',
        iconColor: 'text-sky-400',
        actionClass:
          'border-sky-500/50 bg-sky-950/60 text-sky-200 hover:bg-sky-900/60',
        Icon: Info,
      };
  }
}

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef<number | null>(toast.durationMs);
  const startedAtRef = useRef<number>(Date.now());

  // Reset remaining timeout whenever the toast is updated in place or duration changes
  useEffect(() => {
    remainingRef.current = toast.durationMs;
  }, [toast.durationMs, toast.updatedAt]);

  useEffect(() => {
    if (remainingRef.current === null) return;
    if (paused) return;

    const ms = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, ms);

    return () => {
      window.clearTimeout(timer);
      if (remainingRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(0, remainingRef.current - elapsed);
      }
    };
  }, [paused, toast.id, toast.durationMs, toast.updatedAt, onDismiss]);

  const { cardBorder, iconColor, actionClass, Icon } = severityStyle(toast.severity);
  const isError = toast.severity === 'error';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-2.5 rounded-lg border ${cardBorder} bg-slate-900/95 backdrop-blur px-3 py-2.5 shadow-2xl transition`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-xs font-medium text-slate-100 leading-snug break-words">
          {toast.title}
        </p>
        {toast.description && (
          <p className="text-[11px] text-slate-400 leading-snug break-words">
            {toast.description}
          </p>
        )}
        {toast.action && (
          <div className="pt-0.5">
            {toast.action.href ? (
              <a
                href={toast.action.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onDismiss(toast.id)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition ${actionClass}`}
              >
                <span>{toast.action.label}</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : (
              <button
                type="button"
                onClick={() => {
                  toast.action?.onClick?.();
                  onDismiss(toast.id);
                }}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition ${actionClass}`}
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        title="Dismiss notification"
        className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Global non-blocking toast notification stack anchored at bottom-right (`fixed bottom-4 right-4 z-50`).
 * Supports up to 4 stacked dismissible cards with semantic styling, pause-on-hover/focus auto-dismiss,
 * next-step actions, and accessible ARIA live regions (`role="status"` / `role="alert"`).
 */
export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const dismissToast = useToastStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-label="Notifications"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismissToast} />
      ))}
    </div>
  );
}
