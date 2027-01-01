/**
 * Workspace UI & viewport theme mode.
 * - `'dark'`: Default Dark-Workshop engineering palette.
 * - `'bright'`: High-Contrast Bright-Workshop light palette for sunlit garages/shops.
 */
export type WorkshopTheme = 'dark' | 'bright';

/** LocalStorage key persisting the user's preferred workshop theme. */
export const THEME_STORAGE_KEY = 'open-carve-forge:theme:v1';

/** Programmatic hex/opacity tokens for 2D SVG canvas and 3D Three.js viewport rendering. */
export interface ViewportThemePalette {
  // 2D Canvas tokens
  canvasBg: string;
  gridMajor: string;
  gridMinor: string;
  stockFill: string;
  stockFillOpacity: number;
  stockStroke: string;
  crosshair: string;
  dimLabel: string;
  rapidStroke: string;
  rapidOpacity: number;
  cutStroke: string;
  cutOpacity: number;
  arcStroke: string;
  arcOpacity: number;
  selectionAccent: string;
  defaultContour: string;
  handleFill: string;
  originRing: string;
  originX: string;
  originY: string;
  rulerBg: string;
  rulerBorder: string;
  rulerTickMajor: string;
  rulerTickMinor: string;
  rulerLabel: string;
  rulerCursorLine: string;
  guideStock: string;
  guideOrigin: string;
  guideContour: string;

  // 3D Viewport tokens
  sceneBg: string;
  gridCell: string;
  gridSection: string;
  rapid3D: string;
  contour3D: string;
  originRing3D: string;
  highlightRapid: string;
  highlightCut: string;
  highlightStart: string;
}

const DARK_VIEWPORT_PALETTE: ViewportThemePalette = {
  canvasBg: '#0b101b',
  gridMajor: '#1e293b',
  gridMinor: '#131c2e',
  stockFill: '#3d291a',
  stockFillOpacity: 0.35,
  stockStroke: '#94a3b8',
  crosshair: '#475569',
  dimLabel: '#94a3b8',
  rapidStroke: '#f97316',
  rapidOpacity: 0.35,
  cutStroke: '#38bdf8',
  cutOpacity: 0.45,
  arcStroke: '#34d399',
  arcOpacity: 0.6,
  selectionAccent: '#38bdf8',
  defaultContour: '#facc15',
  handleFill: '#0f172a',
  originRing: '#f8fafc',
  originX: '#ef4444',
  originY: '#22c55e',
  rulerBg: '#0f172a',
  rulerBorder: '#1e293b',
  rulerTickMajor: '#64748b',
  rulerTickMinor: '#334155',
  rulerLabel: '#94a3b8',
  rulerCursorLine: '#38bdf8',
  guideStock: '#f59e0b',
  guideOrigin: '#34d399',
  guideContour: '#e879f9',

  sceneBg: '#090d16',
  gridCell: '#1e293b',
  gridSection: '#334155',
  rapid3D: '#f97316',
  contour3D: '#facc15',
  originRing3D: '#f8fafc',
  highlightRapid: '#fb923c',
  highlightCut: '#fde047',
  highlightStart: '#34d399',
};

const BRIGHT_VIEWPORT_PALETTE: ViewportThemePalette = {
  canvasBg: '#f1f5f9',
  gridMajor: '#cbd5e1',
  gridMinor: '#e2e8f0',
  stockFill: '#ffffff',
  stockFillOpacity: 0.96,
  stockStroke: '#334155',
  crosshair: '#94a3b8',
  dimLabel: '#1e293b',
  rapidStroke: '#c2410c',
  rapidOpacity: 0.65,
  cutStroke: '#0369a1',
  cutOpacity: 0.78,
  arcStroke: '#7e22ce',
  arcOpacity: 0.85,
  selectionAccent: '#0284c7',
  defaultContour: '#b45309',
  handleFill: '#ffffff',
  originRing: '#0f172a',
  originX: '#dc2626',
  originY: '#15803d',
  rulerBg: '#f8fafc',
  rulerBorder: '#cbd5e1',
  rulerTickMajor: '#475569',
  rulerTickMinor: '#94a3b8',
  rulerLabel: '#334155',
  rulerCursorLine: '#0284c7',
  guideStock: '#b45309',
  guideOrigin: '#047857',
  guideContour: '#a21caf',

  sceneBg: '#e2e8f0',
  gridCell: '#94a3b8',
  gridSection: '#64748b',
  rapid3D: '#ea580c',
  contour3D: '#b45309',
  originRing3D: '#0f172a',
  highlightRapid: '#c2410c',
  highlightCut: '#dc2626',
  highlightStart: '#047857',
};

/**
 * Parses a persisted theme string safely, defaulting to `'dark'` on missing or invalid input.
 */
export function parseWorkshopTheme(raw: string | null | undefined): WorkshopTheme {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'bright') {
    return 'bright';
  }
  return 'dark';
}

/**
 * Loads the persisted workshop theme from `localStorage` (Node/Vitest-safe).
 */
export function loadWorkshopTheme(): WorkshopTheme {
  try {
    if (typeof globalThis.localStorage === 'undefined') return 'dark';
    return parseWorkshopTheme(globalThis.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'dark';
  }
}

/**
 * Persists the active workshop theme to `localStorage` (Node/Vitest-safe).
 */
export function saveWorkshopTheme(theme: WorkshopTheme): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return;
    globalThis.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota or restricted-context errors
  }
}

/**
 * Applies `data-theme` and native `color-scheme` attributes to the root document element.
 */
export function applyWorkshopTheme(
  theme: WorkshopTheme,
  rootEl?: Pick<HTMLElement, 'setAttribute' | 'removeAttribute' | 'style'> | null
): void {
  const target =
    rootEl !== undefined
      ? rootEl
      : typeof globalThis.document !== 'undefined'
        ? globalThis.document.documentElement
        : null;
  if (!target) return;

  if (theme === 'bright') {
    target.setAttribute('data-theme', 'bright');
    target.style.colorScheme = 'light';
  } else {
    target.removeAttribute('data-theme');
    target.style.colorScheme = 'dark';
  }
}

/**
 * Returns the programmatic hex/opacity color palette for `Canvas2D` and `Viewport3D`.
 */
export function getViewportPalette(theme: WorkshopTheme): ViewportThemePalette {
  return theme === 'bright' ? BRIGHT_VIEWPORT_PALETTE : DARK_VIEWPORT_PALETTE;
}

/**
 * Maps normalized cutting depth `t` in `[0, 1]` (`0` = top of stock, `1` = `maxCutDepthMm`)
 * to an RGB triplet `[r, g, b]` in `[0, 1]` tuned for high contrast in the active theme.
 */
export function depthToThemeRgb(
  t: number,
  theme: WorkshopTheme = 'dark'
): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (theme === 'bright') {
    // Deep sky (#026aa1) -> rich cobalt (#1d4ed8) -> deep purple (#93159e)
    if (c < 0.5) {
      const k = c * 2;
      return [
        0.01 + (0.11 - 0.01) * k,
        0.42 + (0.31 - 0.42) * k,
        0.63 + (0.85 - 0.63) * k,
      ];
    }
    const k = (c - 0.5) * 2;
    return [
      0.11 + (0.58 - 0.11) * k,
      0.31 + (0.08 - 0.31) * k,
      0.85 + (0.62 - 0.85) * k,
    ];
  }

  // Dark workshop: bright cyan/emerald -> sky-blue -> vivid magenta
  if (c < 0.5) {
    const k = c * 2;
    return [
      0.13 + (0.22 - 0.13) * k,
      0.88 + (0.74 - 0.88) * k,
      0.72 + (0.98 - 0.72) * k,
    ];
  }
  const k = (c - 0.5) * 2;
  return [
    0.22 + (0.85 - 0.22) * k,
    0.74 + (0.27 - 0.74) * k,
    0.98 + (0.94 - 0.98) * k,
  ];
}

/** High-contrast color swatch (CSS hex + normalized Three.js RGB triplet) for a tool index. */
export interface ToolColorSwatch {
  hex: string;
  rgb: [number, number, number];
}

const DARK_TOOL_SWATCHES: readonly ToolColorSwatch[] = [
  { hex: '#34d399', rgb: [0.204, 0.827, 0.600] }, // Emerald (1st / roughing bit)
  { hex: '#38bdf8', rgb: [0.220, 0.741, 0.973] }, // Sky Blue (2nd / finishing V-bit)
  { hex: '#c084fc', rgb: [0.753, 0.518, 0.988] }, // Violet (3rd / rest or cutout bit)
  { hex: '#fbbf24', rgb: [0.984, 0.749, 0.141] }, // Amber
  { hex: '#fb7185', rgb: [0.984, 0.443, 0.522] }, // Rose
  { hex: '#2dd4bf', rgb: [0.176, 0.831, 0.749] }, // Teal
];

const BRIGHT_TOOL_SWATCHES: readonly ToolColorSwatch[] = [
  { hex: '#059669', rgb: [0.020, 0.588, 0.412] }, // Deep Emerald
  { hex: '#0284c7', rgb: [0.008, 0.518, 0.780] }, // Deep Sky Blue
  { hex: '#7c3aed', rgb: [0.486, 0.227, 0.929] }, // Deep Violet
  { hex: '#d97706', rgb: [0.851, 0.467, 0.024] }, // Deep Amber
  { hex: '#e11d48', rgb: [0.882, 0.114, 0.282] }, // Deep Rose
  { hex: '#0d9488', rgb: [0.051, 0.580, 0.533] }, // Deep Teal
];

/**
 * Returns a deterministic, high-contrast color swatch for a zero-based `toolIndex`
 * in multi-bit 2D/3D previews and playback HUD badges.
 * @param toolIndex Zero-based index from `toolIndexBuffer`.
 * @param theme Active workspace theme (`'dark'` or `'bright'`).
 * @returns `{ hex, rgb }` color swatch.
 */
export function getToolAccentColor(
  toolIndex: number,
  theme: WorkshopTheme = 'dark'
): ToolColorSwatch {
  const palette = theme === 'bright' ? BRIGHT_TOOL_SWATCHES : DARK_TOOL_SWATCHES;
  const safeIdx = Number.isFinite(toolIndex) && toolIndex >= 0 ? Math.floor(toolIndex) : 0;
  return palette[safeIdx % palette.length];
}
