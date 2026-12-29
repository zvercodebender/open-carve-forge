import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TOAST_DURATION_MS,
  dismissToast,
  getDefaultToastDurationMs,
  MAX_VISIBLE_TOASTS,
  pushToast,
  useToastStore,
} from '../src/store/toastStore';

describe('Toast Notification Store (#18)', () => {
  beforeEach(() => {
    useToastStore.getState().clearToasts();
  });

  it('assigns severity-specific default durations and supports explicit duration overrides', () => {
    expect(getDefaultToastDurationMs('info')).toBe(4500);
    expect(getDefaultToastDurationMs('success')).toBe(4500);
    expect(getDefaultToastDurationMs('warning')).toBe(7000);
    expect(getDefaultToastDurationMs('error')).toBeNull();
    expect(DEFAULT_TOAST_DURATION_MS.error).toBeNull();

    const idInfo = pushToast({ severity: 'info', title: 'Importing SVG...' });
    const idWarn = pushToast({ severity: 'warning', title: 'No closed contours found.' });
    const idErr = pushToast({ severity: 'error', title: 'Autosave failed' });
    const idCustom = pushToast({
      severity: 'info',
      title: 'Loading font...',
      durationMs: null,
    });

    const toasts = useToastStore.getState().toasts;
    expect(toasts.find((t) => t.id === idInfo)?.durationMs).toBe(4500);
    expect(toasts.find((t) => t.id === idWarn)?.durationMs).toBe(7000);
    expect(toasts.find((t) => t.id === idErr)?.durationMs).toBeNull();
    expect(toasts.find((t) => t.id === idCustom)?.durationMs).toBeNull();
  });

  it('caps the stack at MAX_VISIBLE_TOASTS (4) by trimming the oldest notifications', () => {
    expect(MAX_VISIBLE_TOASTS).toBe(4);
    for (let i = 1; i <= 6; i++) {
      pushToast({ severity: 'success', title: `Event ${i}` });
    }

    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(4);
    expect(toasts.map((t) => t.title)).toEqual([
      'Event 3',
      'Event 4',
      'Event 5',
      'Event 6',
    ]);
  });

  it('updates in-flight progress toasts in place by ID without duplicating stack cards', () => {
    const id = pushToast({
      id: 'import-svg',
      severity: 'info',
      title: 'Importing crest.svg...',
      durationMs: null,
    });
    expect(id).toBe('import-svg');
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0].durationMs).toBeNull();

    let clicked = false;
    pushToast({
      id: 'import-svg',
      severity: 'success',
      title: 'Loaded 12 SVG contour(s)',
      action: {
        label: 'Toolpath Settings',
        onClick: () => {
          clicked = true;
        },
      },
    });

    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].severity).toBe('success');
    expect(toasts[0].title).toBe('Loaded 12 SVG contour(s)');
    expect(toasts[0].durationMs).toBe(4500);
    expect(toasts[0].action?.label).toBe('Toolpath Settings');
    toasts[0].action?.onClick?.();
    expect(clicked).toBe(true);
  });

  it('preserves documentation link actions and supports dismissing individual or all toasts', () => {
    const id1 = pushToast({
      severity: 'warning',
      title: 'No supported DXF geometry found.',
      description: 'Check that the DXF contains LWPOLYLINE or LINE entities.',
      action: { label: 'Open Docs', href: '/docs/guides/vcarve.html' },
    });
    const id2 = pushToast({
      severity: 'success',
      title: 'Saved walnut-sign.nc',
    });

    expect(useToastStore.getState().toasts).toHaveLength(2);
    expect(useToastStore.getState().toasts[0].action?.href).toBe('/docs/guides/vcarve.html');

    dismissToast(id1);
    expect(useToastStore.getState().toasts.map((t) => t.id)).toEqual([id2]);

    useToastStore.getState().clearToasts();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});
