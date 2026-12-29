import { describe, expect, it } from 'vitest';
import { getDocsUrl } from '../src/utils/docsUrl';
import {
  computeTooltipPopoverPosition,
  PARAM_TOOLTIPS,
  ParamTooltipKey,
} from '../src/utils/paramTooltips';

describe('Inline Parameter Tooltips & Viewport Positioning (#16)', () => {
  it('defines concise copy, shop tip, and valid VitePress anchor URLs for all 8 core CAM parameters', () => {
    const keys: ParamTooltipKey[] = [
      'safeZ',
      'workOrigin',
      'stepover',
      'cleanupDirection',
      'glueGap',
      'topAirGap',
      'rampEntry',
      'holdingTabs',
    ];

    for (const key of keys) {
      const spec = PARAM_TOOLTIPS[key];
      expect(spec.key).toBe(key);
      expect(spec.title.length).toBeGreaterThan(3);
      expect(spec.summary.length).toBeGreaterThan(20);
      expect(spec.shopTip.length).toBeGreaterThan(15);

      const url = getDocsUrl(spec.docsPath, {
        isDev: false,
        baseUrl: '/open-carve-forge/',
      });
      expect(url).toMatch(/^\/open-carve-forge\/docs\/guides\/parameters\.html#[a-z0-9-]+$/);
    }
  });

  it('positions popovers cleanly to the right of sidebar triggers and clamps within viewport bounds', () => {
    const viewport = { width: 1440, height: 900 };
    const popover = { width: 264, height: 220 };

    // Mid-sidebar trigger opens cleanly to the right without overlapping sidebar edge
    const mid = computeTooltipPopoverPosition(
      { left: 180, right: 194, top: 400, bottom: 414, width: 14, height: 14 },
      viewport,
      popover
    );
    expect(mid.side).toBe('right');
    expect(mid.left).toBe(202); // 194 + 8 px gap
    expect(mid.top).toBeGreaterThanOrEqual(10);
    expect(mid.top + popover.height).toBeLessThanOrEqual(viewport.height - 10);

    // Trigger near bottom edge clamps top upward so popover never clips off bottom
    const bottom = computeTooltipPopoverPosition(
      { left: 200, right: 214, top: 860, bottom: 874, width: 14, height: 14 },
      viewport,
      popover
    );
    expect(bottom.side).toBe('right');
    expect(bottom.top + popover.height).toBeLessThanOrEqual(viewport.height - 10);

    // Trigger near top edge clamps top downward >= margin
    const top = computeTooltipPopoverPosition(
      { left: 200, right: 214, top: 12, bottom: 26, width: 14, height: 14 },
      viewport,
      popover
    );
    expect(top.side).toBe('right');
    expect(top.top).toBeGreaterThanOrEqual(10);
  });

  it('flips above or below on narrow screens when there is no horizontal room on the right', () => {
    const narrowViewport = { width: 420, height: 800 };
    const popover = { width: 264, height: 220 };

    // Near right edge with room above -> flips above
    const above = computeTooltipPopoverPosition(
      { left: 300, right: 314, top: 400, bottom: 414, width: 14, height: 14 },
      narrowViewport,
      popover
    );
    expect(above.side).toBe('top');
    expect(above.left).toBeGreaterThanOrEqual(10);
    expect(above.left + popover.width).toBeLessThanOrEqual(narrowViewport.width - 10);
    expect(above.top).toBe(400 - 8 - 220);

    // Near top-right corner with no room right or above -> flips below
    const below = computeTooltipPopoverPosition(
      { left: 300, right: 314, top: 40, bottom: 54, width: 14, height: 14 },
      narrowViewport,
      popover
    );
    expect(below.side).toBe('bottom');
    expect(below.top).toBe(54 + 8);
    expect(below.left + popover.width).toBeLessThanOrEqual(narrowViewport.width - 10);
  });
});
