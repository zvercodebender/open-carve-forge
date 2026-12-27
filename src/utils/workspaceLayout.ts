export type SidebarWorkflowTab = 'all' | 'design' | 'toolpath' | 'export';

export type SidebarSectionId =
  | 'input'
  | 'stock'
  | 'layers'
  | 'operations'
  | 'tool'
  | 'operationParams'
  | 'post';

export interface WorkspaceLayoutPrefs {
  sidebarCollapsed: boolean;
  sidebarTab: SidebarWorkflowTab;
  /** Fraction of split-pane width allocated to the left 2D canvas (clamped to [0.2, 0.8]). */
  splitRatio: number;
  collapsedSections: Partial<Record<SidebarSectionId, boolean>>;
}

export const WORKSPACE_LAYOUT_STORAGE_KEY = 'open-carve-forge:workspace-layout:v1';
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;
export const DEFAULT_SPLIT_RATIO = 0.5;

const VALID_TABS = new Set<SidebarWorkflowTab>(['all', 'design', 'toolpath', 'export']);
const VALID_SECTION_IDS: SidebarSectionId[] = [
  'input',
  'stock',
  'layers',
  'operations',
  'tool',
  'operationParams',
  'post',
];

const TAB_SECTIONS: Record<Exclude<SidebarWorkflowTab, 'all'>, ReadonlySet<SidebarSectionId>> = {
  design: new Set<SidebarSectionId>(['input', 'stock', 'layers']),
  toolpath: new Set<SidebarSectionId>(['operations', 'tool', 'operationParams']),
  export: new Set<SidebarSectionId>(['post']),
};

/**
 * Default workspace layout preferences (expanded sidebar, `all` workflow view, 50/50 split).
 */
export function createDefaultWorkspaceLayoutPrefs(): WorkspaceLayoutPrefs {
  return {
    sidebarCollapsed: false,
    sidebarTab: 'all',
    splitRatio: DEFAULT_SPLIT_RATIO,
    collapsedSections: {
      post: true,
    },
  };
}

/**
 * Clamps a 2D/3D split-pane ratio safely into `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]`.
 */
export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, Math.round(ratio * 1000) / 1000));
}

/**
 * Computes a clamped split ratio from a horizontal pointer X position inside the split container.
 */
export function computeSplitRatioFromPointer(
  clientX: number,
  containerLeft: number,
  containerWidth: number
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return DEFAULT_SPLIT_RATIO;
  }
  return clampSplitRatio((clientX - containerLeft) / containerWidth);
}

/**
 * Nudges a split ratio by a signed delta (e.g. keyboard arrow adjustments) and clamps it.
 */
export function nudgeSplitRatio(currentRatio: number, delta: number): number {
  return clampSplitRatio(currentRatio + delta);
}

/**
 * Returns whether a sidebar section should be visible under the active workflow tab.
 */
export function isSectionVisibleInTab(
  section: SidebarSectionId,
  tab: SidebarWorkflowTab
): boolean {
  if (tab === 'all') return true;
  return TAB_SECTIONS[tab].has(section);
}

/**
 * Parses and sanitizes persisted workspace layout JSON, falling back cleanly on malformed input.
 */
export function parseWorkspaceLayoutPrefs(rawJson: string | null): WorkspaceLayoutPrefs {
  const defaults = createDefaultWorkspaceLayoutPrefs();
  if (!rawJson) return defaults;

  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    const sidebarCollapsed =
      typeof parsed.sidebarCollapsed === 'boolean'
        ? parsed.sidebarCollapsed
        : defaults.sidebarCollapsed;

    const sidebarTab: SidebarWorkflowTab =
      typeof parsed.sidebarTab === 'string' && VALID_TABS.has(parsed.sidebarTab as SidebarWorkflowTab)
        ? (parsed.sidebarTab as SidebarWorkflowTab)
        : defaults.sidebarTab;

    const splitRatio =
      typeof parsed.splitRatio === 'number'
        ? clampSplitRatio(parsed.splitRatio)
        : defaults.splitRatio;

    const collapsedSections: Partial<Record<SidebarSectionId, boolean>> = {
      ...defaults.collapsedSections,
    };
    if (parsed.collapsedSections && typeof parsed.collapsedSections === 'object') {
      const rawMap = parsed.collapsedSections as Record<string, unknown>;
      for (const id of VALID_SECTION_IDS) {
        if (typeof rawMap[id] === 'boolean') {
          collapsedSections[id] = rawMap[id] as boolean;
        }
      }
    }

    return {
      sidebarCollapsed,
      sidebarTab,
      splitRatio,
      collapsedSections,
    };
  } catch {
    return defaults;
  }
}

/**
 * Loads saved workspace layout preferences from `localStorage` (safe in Node/restricted contexts).
 */
export function loadWorkspaceLayoutPrefs(): WorkspaceLayoutPrefs {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return createDefaultWorkspaceLayoutPrefs();
    }
    return parseWorkspaceLayoutPrefs(globalThis.localStorage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY));
  } catch {
    return createDefaultWorkspaceLayoutPrefs();
  }
}

/**
 * Saves workspace layout preferences to `localStorage` (no-op if unavailable or blocked).
 */
export function saveWorkspaceLayoutPrefs(prefs: WorkspaceLayoutPrefs): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return;
    globalThis.localStorage.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}
