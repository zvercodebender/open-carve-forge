import { describe, expect, it } from 'vitest';
import {
  applyWorkshopTheme,
  depthToThemeRgb,
  getViewportPalette,
  loadWorkshopTheme,
  parseWorkshopTheme,
  saveWorkshopTheme,
  THEME_STORAGE_KEY,
} from '../src/utils/theme';

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

describe('High-Contrast / Bright-Workshop Theme Utilities (#19)', () => {
  it('parses theme tokens safely and falls back to dark on invalid values', () => {
    expect(parseWorkshopTheme('bright')).toBe('bright');
    expect(parseWorkshopTheme('  BRIGHT  ')).toBe('bright');
    expect(parseWorkshopTheme('dark')).toBe('dark');
    expect(parseWorkshopTheme(null)).toBe('dark');
    expect(parseWorkshopTheme(undefined)).toBe('dark');
    expect(parseWorkshopTheme('neon-pink')).toBe('dark');
  });

  it('persists and loads theme preference cleanly via localStorage and degrades safely in Node', () => {
    // Pure Node environment without localStorage defaults to dark cleanly
    expect(loadWorkshopTheme()).toBe('dark');
    expect(() => saveWorkshopTheme('bright')).not.toThrow();

    const backing = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, val: string) => {
        backing.set(key, val);
      },
    };
    const g = globalThis as unknown as { localStorage?: typeof mockStorage };
    const prev = g.localStorage;
    g.localStorage = mockStorage;
    try {
      expect(loadWorkshopTheme()).toBe('dark');
      saveWorkshopTheme('bright');
      expect(backing.get(THEME_STORAGE_KEY)).toBe('bright');
      expect(loadWorkshopTheme()).toBe('bright');

      backing.set(THEME_STORAGE_KEY, 'corrupt-value');
      expect(loadWorkshopTheme()).toBe('dark');
    } finally {
      if (prev === undefined) {
        delete g.localStorage;
      } else {
        g.localStorage = prev;
      }
    }
  });

  it('applies and removes data-theme and color-scheme on document root cleanly', () => {
    const attrs = new Map<string, string>();
    const style = { colorScheme: '' } as CSSStyleDeclaration;
    const mockRoot = {
      setAttribute: (name: string, value: string) => {
        attrs.set(name, value);
      },
      removeAttribute: (name: string) => {
        attrs.delete(name);
      },
      style,
    };

    applyWorkshopTheme('bright', mockRoot);
    expect(attrs.get('data-theme')).toBe('bright');
    expect(style.colorScheme).toBe('light');

    applyWorkshopTheme('dark', mockRoot);
    expect(attrs.has('data-theme')).toBe(false);
    expect(style.colorScheme).toBe('dark');
  });

  it('provides high-contrast 2D/3D viewport palettes and depth ramps for both dark and bright modes', () => {
    const dark = getViewportPalette('dark');
    const bright = getViewportPalette('bright');

    // Distinct light vs dark backgrounds
    expect(relativeLuminance(bright.canvasBg)).toBeGreaterThan(0.75);
    expect(relativeLuminance(dark.canvasBg)).toBeLessThan(0.05);
    expect(relativeLuminance(bright.sceneBg)).toBeGreaterThan(0.65);
    expect(relativeLuminance(dark.sceneBg)).toBeLessThan(0.05);

    // Strong contrast for 2D stock labels, cuts, rapids, and 3D highlight beacon on light surfaces
    expect(contrastRatio(bright.dimLabel, bright.canvasBg)).toBeGreaterThan(7);
    expect(contrastRatio(bright.cutStroke, bright.stockFill)).toBeGreaterThan(4.5);
    expect(contrastRatio(bright.rapidStroke, bright.stockFill)).toBeGreaterThan(4.5);
    expect(contrastRatio(bright.highlightCut, bright.sceneBg)).toBeGreaterThan(3.5);
    expect(contrastRatio(bright.originRing, bright.stockFill)).toBeGreaterThan(10);

    // Depth ramps stay strictly inside [0, 1] and are darker in bright mode for crisp legibility
    for (const t of [-0.5, 0, 0.25, 0.5, 0.75, 1, 1.5]) {
      const dRgb = depthToThemeRgb(t, 'dark');
      const bRgb = depthToThemeRgb(t, 'bright');
      for (const ch of [...dRgb, ...bRgb]) {
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThanOrEqual(1);
      }
      const dLuma = 0.2126 * dRgb[0] + 0.7152 * dRgb[1] + 0.0722 * dRgb[2];
      const bLuma = 0.2126 * bRgb[0] + 0.7152 * bRgb[1] + 0.0722 * bRgb[2];
      expect(bLuma).toBeLessThan(dLuma);
    }
  });
});
