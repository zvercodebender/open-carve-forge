import { DOCS_ANCHORS } from './docsUrl';

export type ParamTooltipKey =
  | 'safeZ'
  | 'workOrigin'
  | 'stepover'
  | 'cleanupDirection'
  | 'glueGap'
  | 'topAirGap'
  | 'rampEntry'
  | 'holdingTabs';

export interface ParamTooltipSpec {
  key: ParamTooltipKey;
  title: string;
  summary: string;
  shopTip: string;
  docsPath: string;
}

/**
 * Concise plain-English tooltip copy and VitePress deep-link anchors for core CAM parameters.
 * Kept strictly consistent with `docs/guides/parameters.md` and `docs/guides/*.md`.
 */
export const PARAM_TOOLTIPS: Record<ParamTooltipKey, ParamTooltipSpec> = {
  safeZ: {
    key: 'safeZ',
    title: 'Safe Z Clearance',
    summary:
      'Height above top-of-stock (Z = 0.0) that the bit retracts to before every lateral G0 rapid move.',
    shopTip: 'Keep above hold-down clamps (5–10 mm); lower to 2.5–3 mm with tape/CA hold-down.',
    docsPath: DOCS_ANCHORS.safeZ,
  },
  workOrigin: {
    key: 'workOrigin',
    title: 'Work Origin (X0, Y0)',
    summary:
      'Physical reference point on your board where you zero X=0 and Y=0 in CNCjs before starting the job.',
    shopTip: 'Use Center for plaques/signs; Bottom-Left for fence jigs, flips, and XY tiling.',
    docsPath: DOCS_ANCHORS.workOrigin,
  },
  stepover: {
    key: 'stepover',
    title: 'Stepover (%)',
    summary:
      'Lateral spacing between adjacent clearing rings, scanlines, or relief rasters as a percentage of bit diameter.',
    shopTip: 'Keep end mills ≤ 45% to avoid uncut ridges; use 8–12% on tapered ball-nose reliefs.',
    docsPath: DOCS_ANCHORS.stepover,
  },
  cleanupDirection: {
    key: 'cleanupDirection',
    title: 'Cleanup Pass Direction',
    summary:
      'Pattern used to clear flat-bottom V-carve and inlay floors: Concentric rings, Linear X/Y scanlines, or Crosshatch.',
    shopTip: 'Pick Linear X aligned with wood grain for smooth floors, or Crosshatch to minimize fuzz.',
    docsPath: DOCS_ANCHORS.cleanupDirection,
  },
  glueGap: {
    key: 'glueGap',
    title: 'Inlay Glue Gap',
    summary:
      'Vertical space reserved beneath the seated male plug inside the female pocket (mateDepth = inlayDepth − glueGap).',
    shopTip: '0.5–1.0 mm prevents glue hydraulic lock so angled V-walls seat tight with zero seam gaps.',
    docsPath: DOCS_ANCHORS.glueGap,
  },
  topAirGap: {
    key: 'topAirGap',
    title: 'Inlay Top Air Gap',
    summary:
      'Extra proud standoff height left on the male plug above the base board surface after clamping.',
    shopTip: 'Use 1.0–1.5 mm for planing/sanding, or 2.0–3.0 mm for bandsaw resawing clearance.',
    docsPath: DOCS_ANCHORS.topAirGap,
  },
  rampEntry: {
    key: 'rampEntry',
    title: 'Ramp / Helical Entry',
    summary:
      'Enters solid wood via a smooth ≤ 5° 3D helical G2/G3 spiral or perimeter ramp instead of plunging straight down.',
    shopTip: 'Leave enabled in hardwoods to cut chatter, burning, and end-mill deflection.',
    docsPath: DOCS_ANCHORS.rampEntry,
  },
  holdingTabs: {
    key: 'holdingTabs',
    title: 'Holding Tabs',
    summary:
      'Small uncut wood bridges left at the bottom of a through-profile cutout so the part stays anchored on the final pass.',
    shopTip: 'Size tab width ≥ bit diameter + 2 mm and place tabs on straight edges for easy trimming.',
    docsPath: DOCS_ANCHORS.holdingTabs,
  },
};

export interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PopoverPlacement {
  left: number;
  top: number;
  side: 'right' | 'top' | 'bottom';
}

/**
 * Computes fixed viewport coordinates for a tooltip popover anchored to `triggerRect`
 * so it never clips inside a scrollable sidebar (`overflow-y-auto overflow-x-hidden`)
 * or overflows viewport edges.
 */
export function computeTooltipPopoverPosition(
  triggerRect: RectLike,
  viewport: { width: number; height: number },
  popover: { width: number; height: number },
  gapPx = 8,
  marginPx = 10
): PopoverPlacement {
  const clamp = (val: number, min: number, max: number) =>
    Math.max(min, Math.min(Math.max(min, max), val));

  // Prefer opening to the right of the trigger (cleanly outside the left sidebar)
  const rightLeft = triggerRect.right + gapPx;
  if (rightLeft + popover.width <= viewport.width - marginPx) {
    const centeredTop = triggerRect.top + triggerRect.height / 2 - popover.height / 2;
    return {
      left: rightLeft,
      top: clamp(centeredTop, marginPx, viewport.height - popover.height - marginPx),
      side: 'right',
    };
  }

  // Fallback for narrow viewports: place above or below trigger, horizontally clamped
  const centeredLeft = clamp(
    triggerRect.left + triggerRect.width / 2 - popover.width / 2,
    marginPx,
    viewport.width - popover.width - marginPx
  );
  const aboveTop = triggerRect.top - gapPx - popover.height;
  if (aboveTop >= marginPx) {
    return { left: centeredLeft, top: aboveTop, side: 'top' };
  }

  return {
    left: centeredLeft,
    top: clamp(
      triggerRect.bottom + gapPx,
      marginPx,
      viewport.height - popover.height - marginPx
    ),
    side: 'bottom',
  };
}
