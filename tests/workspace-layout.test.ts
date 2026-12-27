import { describe, expect, it } from 'vitest';
import {
  clampSplitRatio,
  computeSplitRatioFromPointer,
  createDefaultWorkspaceLayoutPrefs,
  DEFAULT_SPLIT_RATIO,
  isSectionVisibleInTab,
  loadWorkspaceLayoutPrefs,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  nudgeSplitRatio,
  parseWorkspaceLayoutPrefs,
  saveWorkspaceLayoutPrefs,
  SidebarSectionId,
} from '../src/utils/workspaceLayout';

describe('Workspace Layout Preferences & Split Pane Math (src/utils/workspaceLayout.ts)', () => {
  it('clamps split ratios into safe [0.2, 0.8] bounds and handles non-finite inputs', () => {
    expect(clampSplitRatio(0.5)).toBe(0.5);
    expect(clampSplitRatio(0.05)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.95)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SPLIT_RATIO);
  });

  it('computes split ratio from pointer coordinates with zero-width safety', () => {
    expect(computeSplitRatioFromPointer(500, 100, 800)).toBe(0.5);
    expect(computeSplitRatioFromPointer(260, 100, 800)).toBe(0.2);
    expect(computeSplitRatioFromPointer(0, 100, 800)).toBe(MIN_SPLIT_RATIO);
    expect(computeSplitRatioFromPointer(1200, 100, 800)).toBe(MAX_SPLIT_RATIO);
    expect(computeSplitRatioFromPointer(400, 100, 0)).toBe(DEFAULT_SPLIT_RATIO);
  });

  it('nudges split ratio via keyboard steps while respecting min/max bounds', () => {
    expect(nudgeSplitRatio(0.5, 0.05)).toBe(0.55);
    expect(nudgeSplitRatio(0.5, -0.01)).toBe(0.49);
    expect(nudgeSplitRatio(MIN_SPLIT_RATIO, -0.05)).toBe(MIN_SPLIT_RATIO);
    expect(nudgeSplitRatio(MAX_SPLIT_RATIO, 0.05)).toBe(MAX_SPLIT_RATIO);
  });

  it('maps sidebar sections cleanly across All, Design, Toolpath, and Export workflow tabs', () => {
    const allIds: SidebarSectionId[] = [
      'input',
      'stock',
      'layers',
      'operations',
      'tool',
      'operationParams',
      'post',
    ];
    for (const id of allIds) {
      expect(isSectionVisibleInTab(id, 'all')).toBe(true);
    }

    expect(isSectionVisibleInTab('input', 'design')).toBe(true);
    expect(isSectionVisibleInTab('stock', 'design')).toBe(true);
    expect(isSectionVisibleInTab('layers', 'design')).toBe(true);
    expect(isSectionVisibleInTab('tool', 'design')).toBe(false);
    expect(isSectionVisibleInTab('post', 'design')).toBe(false);

    expect(isSectionVisibleInTab('operations', 'toolpath')).toBe(true);
    expect(isSectionVisibleInTab('tool', 'toolpath')).toBe(true);
    expect(isSectionVisibleInTab('operationParams', 'toolpath')).toBe(true);
    expect(isSectionVisibleInTab('input', 'toolpath')).toBe(false);
    expect(isSectionVisibleInTab('post', 'toolpath')).toBe(false);

    expect(isSectionVisibleInTab('post', 'export')).toBe(true);
    expect(isSectionVisibleInTab('stock', 'export')).toBe(false);
    expect(isSectionVisibleInTab('tool', 'export')).toBe(false);
  });

  it('sanitizes persisted JSON layout preferences and rejects invalid/malformed data safely', () => {
    const valid = parseWorkspaceLayoutPrefs(
      JSON.stringify({
        sidebarCollapsed: true,
        sidebarTab: 'toolpath',
        splitRatio: 0.65,
        collapsedSections: { stock: true, post: false, unknownKey: true },
      })
    );
    expect(valid).toEqual({
      sidebarCollapsed: true,
      sidebarTab: 'toolpath',
      splitRatio: 0.65,
      collapsedSections: { stock: true, post: false },
    });

    const malformed = parseWorkspaceLayoutPrefs('{not-valid-json');
    expect(malformed).toEqual(createDefaultWorkspaceLayoutPrefs());

    const outOfBounds = parseWorkspaceLayoutPrefs(
      JSON.stringify({
        sidebarCollapsed: 'yes',
        sidebarTab: 'invalid_tab',
        splitRatio: 99,
      })
    );
    expect(outOfBounds.sidebarCollapsed).toBe(false);
    expect(outOfBounds.sidebarTab).toBe('all');
    expect(outOfBounds.splitRatio).toBe(MAX_SPLIT_RATIO);
  });

  it('safely loads and saves layout preferences in pure Node without localStorage', () => {
    const defaults = loadWorkspaceLayoutPrefs();
    expect(defaults).toEqual(createDefaultWorkspaceLayoutPrefs());
    expect(() => saveWorkspaceLayoutPrefs(defaults)).not.toThrow();
  });
});
