import { create } from 'zustand';

/** Semantic severity levels for workspace toast notifications. */
export type ToastSeverity = 'info' | 'success' | 'warning' | 'error';

/** Optional next-step action button or documentation link rendered inside a toast card. */
export interface ToastAction {
  label: string;
  onClick?: () => void;
  /** Optional URL for documentation links (opens in a new tab with `noopener noreferrer`). */
  href?: string;
}

/** Active toast item stored in the global notification stack. */
export interface ToastItem {
  id: string;
  severity: ToastSeverity;
  title: string;
  description?: string;
  /** Auto-dismiss timeout in milliseconds, or `null` for persistent-until-dismissed toasts. */
  durationMs: number | null;
  action?: ToastAction;
  createdAt: number;
  updatedAt: number;
}

/** Payload accepted by `pushToast()` to enqueue a new toast or update an existing toast in place. */
export interface ToastInput {
  /** Optional stable ID; if a toast with this ID already exists, it is updated in place. */
  id?: string;
  severity: ToastSeverity;
  title: string;
  description?: string;
  /** Explicit auto-dismiss duration in ms (`null` = persistent); defaults by severity when omitted. */
  durationMs?: number | null;
  action?: ToastAction;
}

/** Maximum number of simultaneous toast cards kept visible in the stack. */
export const MAX_VISIBLE_TOASTS = 4;

/** Default auto-dismiss durations by severity (`error` persists until manually dismissed). */
export const DEFAULT_TOAST_DURATION_MS: Record<ToastSeverity, number | null> = {
  info: 4500,
  success: 4500,
  warning: 7000,
  error: null,
};

let toastSeq = 0;

/**
 * Returns the default auto-dismiss duration in milliseconds for a given toast severity
 * (`4500 ms` for `info`/`success`, `7000 ms` for `warning`, `null` persistent for `error`).
 */
export function getDefaultToastDurationMs(severity: ToastSeverity): number | null {
  return DEFAULT_TOAST_DURATION_MS[severity];
}

export interface ToastStoreState {
  toasts: ToastItem[];
  pushToast: (input: ToastInput) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
}

export const useToastStore = create<ToastStoreState>((set) => ({
  toasts: [],

  pushToast: (input) => {
    const now = Date.now();
    const id = input.id?.trim() || `toast-${now.toString(36)}-${++toastSeq}`;
    const durationMs =
      input.durationMs !== undefined
        ? input.durationMs
        : getDefaultToastDurationMs(input.severity);

    set((state) => {
      const existingIdx = state.toasts.findIndex((t) => t.id === id);
      if (existingIdx >= 0) {
        const existing = state.toasts[existingIdx];
        const updated: ToastItem = {
          ...existing,
          severity: input.severity,
          title: input.title,
          description: input.description,
          durationMs,
          action: input.action,
          updatedAt: now,
        };
        const next = state.toasts.slice();
        next[existingIdx] = updated;
        return { toasts: next };
      }

      const item: ToastItem = {
        id,
        severity: input.severity,
        title: input.title,
        description: input.description,
        durationMs,
        action: input.action,
        createdAt: now,
        updatedAt: now,
      };
      const next = [...state.toasts, item];
      return {
        toasts:
          next.length > MAX_VISIBLE_TOASTS
            ? next.slice(next.length - MAX_VISIBLE_TOASTS)
            : next,
      };
    });

    return id;
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  clearToasts: () => set({ toasts: [] }),
}));

/** Imperative convenience helper to push or update a toast from any component or handler. */
export function pushToast(input: ToastInput): string {
  return useToastStore.getState().pushToast(input);
}

/** Imperative convenience helper to dismiss a toast by ID. */
export function dismissToast(id: string): void {
  useToastStore.getState().dismissToast(id);
}
