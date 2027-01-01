import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Copy,
  Crosshair,
  FlipHorizontal2,
  FlipVertical2,
  Grid3X3,
  Lock,
  Magnet,
  Maximize2,
  MousePointer2,
  Pin,
  RotateCcw,
  RotateCw,
  Ruler,
  Trash2,
  Unlock,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignReference,
  Bounds2D,
  DEFAULT_LAYER_ID,
  findNearestContour,
  generateAutoTabsForContours,
  getContourBounds,
  getContoursBounds,
  getVisibleContours,
  pointInPolygon,
  projectPointOntoContour,
  resolveOperationContours,
} from '../cam/cad';
import { getWorkOriginOffsetMm } from '../cam/post/grbl';
import {
  Contour2D,
  ManualHoldingTab,
  MOVE_ARC,
  MOVE_RAPID,
  Point2D,
  ToolpathToolMeta,
} from '../cam/types';
import { useProjectStore } from '../store/projectStore';
import {
  computeRulerTicks,
  computeSmartSnap,
  SmartGuideLine,
  SNAP_GRID_PRESETS_IN,
  SNAP_GRID_PRESETS_MM,
} from '../utils/canvasGuides';
import { getToolAccentColor, getViewportPalette, WorkshopTheme } from '../utils/theme';
import { displayToMm, mmToDisplay, unitLabel } from '../utils/units';

const RULER_TOP_H = 22;
const RULER_LEFT_W = 28;

function CommitNumericInput({
  value,
  step,
  ariaLabel,
  title,
  onCommit,
}: {
  value: number;
  step: number;
  ariaLabel: string;
  title?: string;
  onCommit: (raw: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const dirtyRef = useRef(false);
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
      dirtyRef.current = false;
    }
  }, [value, focused]);

  const commitIfDirty = (raw: string) => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    const trimmed = raw.trim();
    if (trimmed !== '' && Number.isFinite(Number(trimmed))) {
      onCommit(trimmed);
    } else {
      setDraft(String(value));
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      title={title}
      value={focused ? draft : String(value)}
      onFocus={(e) => {
        setFocused(true);
        setDraft(String(value));
        dirtyRef.current = false;
        skipNextBlurRef.current = false;
        e.currentTarget.select();
      }}
      onChange={(e) => {
        dirtyRef.current = true;
        setDraft(e.target.value);
      }}
      onBlur={() => {
        setFocused(false);
        if (skipNextBlurRef.current) {
          skipNextBlurRef.current = false;
          return;
        }
        commitIfDirty(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          skipNextBlurRef.current = true;
          commitIfDirty(draft);
          setFocused(false);
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          skipNextBlurRef.current = true;
          dirtyRef.current = false;
          setDraft(String(value));
          setFocused(false);
          e.currentTarget.blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const cur = Number.isFinite(Number(draft)) ? Number(draft) : value;
          const next = Math.round((cur + (e.key === 'ArrowUp' ? step : -step)) * 10000) / 10000;
          dirtyRef.current = false;
          setDraft(String(next));
          onCommit(String(next));
        }
      }}
      className="w-14 rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-right font-mono tabular-nums text-slate-100 focus:border-sky-500 focus:outline-none"
    />
  );
}

export interface Canvas2DProps {
  vertexBuffer: Float32Array | null;
  moveTypeBuffer: Uint8Array | null;
  /** Per-segment tool palette indices (`0..255`) for multi-bit coloring & filtering. */
  toolIndexBuffer?: Uint8Array | null;
  /** Ordered distinct tools present in the computed toolpath. */
  toolPalette?: ToolpathToolMeta[];
  /** Optional set of tool IDs currently hidden across 2D & 3D previews. */
  hiddenToolIds?: ReadonlySet<string>;
  /** Toggle visibility of a single tool by `toolId`. */
  onToggleToolVisibility?: (toolId: string) => void;
  /** Clear all hidden tool filters. */
  onShowAllTools?: () => void;
  /** Active workspace theme (`'dark'` default or `'bright'` high-contrast workshop mode). */
  theme?: WorkshopTheme;
}

type ScaleHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

type DragState =
  | { kind: 'pan'; startScreenX: number; startScreenY: number; startPanX: number; startPanY: number }
  | { kind: 'marquee'; startWorld: Point2D; currentWorld: Point2D; additive: boolean }
  | {
      kind: 'translate';
      startWorld: Point2D;
      dxMm: number;
      dyMm: number;
      ids: string[];
      guides?: SmartGuideLine[];
    }
  | {
      kind: 'scale';
      handle: ScaleHandle;
      anchor: Point2D;
      initialBounds: Bounds2D;
      sx: number;
      sy: number;
      ids: string[];
    }
  | {
      kind: 'rotate';
      pivot: Point2D;
      startAngleRad: number;
      angleDeg: number;
      ids: string[];
    }
  | {
      kind: 'tab';
      tabId: string;
      contourId?: string;
      x: number;
      y: number;
      tangent: Point2D;
      operationStepId?: string;
    };

function contourToSvgPath(
  pts: Point2D[],
  closed: boolean,
  toScreen: (p: Point2D) => { x: number; y: number }
): string {
  if (pts.length === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    const s = toScreen(pts[i]);
    parts.push(`${i === 0 ? 'M' : 'L'}${s.x.toFixed(2)} ${s.y.toFixed(2)}`);
  }
  if (closed && pts.length >= 3) parts.push('Z');
  return parts.join(' ');
}

function applyDragPreviewToPoint(p: Point2D, drag: DragState | null): Point2D {
  if (!drag) return p;
  if (drag.kind === 'translate') {
    return { x: p.x + drag.dxMm, y: p.y + drag.dyMm };
  }
  if (drag.kind === 'scale') {
    return {
      x: drag.anchor.x + (p.x - drag.anchor.x) * drag.sx,
      y: drag.anchor.y + (p.y - drag.anchor.y) * drag.sy,
    };
  }
  if (drag.kind === 'rotate') {
    const rad = (drag.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = p.x - drag.pivot.x;
    const dy = p.y - drag.pivot.y;
    return {
      x: drag.pivot.x + dx * cos - dy * sin,
      y: drag.pivot.y + dx * sin + dy * cos,
    };
  }
  return p;
}

export function Canvas2D({
  vertexBuffer,
  moveTypeBuffer,
  toolIndexBuffer = null,
  toolPalette = [],
  hiddenToolIds,
  onToggleToolVisibility,
  onShowAllTools,
  theme = 'dark',
}: Canvas2DProps) {
  const palette = getViewportPalette(theme);
  const isMultiTool = toolPalette.length > 1;
  const {
    job,
    displayUnit,
    canvasTool,
    selectedContourIds,
    selectedOperationId,
    setCanvasTool,
    setSelectedContourIds,
    selectAllVisibleContours,
    clearSelection,
    translateSelected,
    scaleSelected,
    rotateSelected,
    mirrorSelected,
    alignSelected,
    distributeSelected,
    duplicateSelectedContours,
    deleteSelectedContours,
    addManualTab,
    moveManualTab,
    removeManualTab,
    autoPopulateManualTabs,
  } = useProjectStore();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 640, height: 480 });
  const [camera, setCamera] = useState({ panX: 80, panY: 420, zoom: 3.5 });
  const [hasFitted, setHasFitted] = useState(false);

  const [dragState, setDragState] = useState<DragState | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D | null>(null);
  const [hoverTabPreview, setHoverTabPreview] = useState<{
    contourId: string;
    x: number;
    y: number;
    tangent: Point2D;
  } | null>(null);

  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapPresetIdx, setSnapPresetIdx] = useState(1); // default 1 mm / 1/8"
  const [showRulers, setShowRulers] = useState(true);
  const [showToolpath, setShowToolpath] = useState(true);
  const [alignRef, setAlignRef] = useState<AlignReference>('auto');
  const [aspectLocked, setAspectLocked] = useState(true);
  const [rotateInput, setRotateInput] = useState('15');

  const snapPresets = displayUnit === 'in' ? SNAP_GRID_PRESETS_IN : SNAP_GRID_PRESETS_MM;
  const activeSnapPreset = snapPresets[Math.min(snapPresetIdx, snapPresets.length - 1)] ?? snapPresets[1];

  // Fit stock to viewport helper
  const fitStockToView = useCallback(
    (w = viewportSize.width, h = viewportSize.height) => {
      if (w <= 40 || h <= 40) return;
      const pad = 64;
      const availW = Math.max(40, w - pad * 2);
      const availH = Math.max(40, h - pad * 2 - 48);
      const zoom = Math.max(
        0.2,
        Math.min(
          availW / Math.max(10, job.stockWidthMm),
          availH / Math.max(10, job.stockHeightMm)
        )
      );
      const panX = (w - job.stockWidthMm * zoom) / 2;
      const panY = (h + job.stockHeightMm * zoom) / 2 + 12;
      setCamera({ panX, panY, zoom });
    },
    [job.stockWidthMm, job.stockHeightMm, viewportSize.width, viewportSize.height]
  );

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-fit once viewport measures are available
  useEffect(() => {
    if (!hasFitted && viewportSize.width > 80 && viewportSize.height > 80) {
      fitStockToView(viewportSize.width, viewportSize.height);
      setHasFitted(true);
    }
  }, [hasFitted, viewportSize.width, viewportSize.height, fitStockToView]);

  const worldToScreen = useCallback(
    (p: Point2D) => ({
      x: camera.panX + p.x * camera.zoom,
      y: camera.panY - p.y * camera.zoom,
    }),
    [camera]
  );

  const screenToWorld = useCallback(
    (sx: number, sy: number): Point2D => ({
      x: (sx - camera.panX) / camera.zoom,
      y: (camera.panY - sy) / camera.zoom,
    }),
    [camera]
  );

  // Layer lookup maps
  const layerMap = useMemo(() => {
    const map = new Map<string, { color: string; visible: boolean; locked: boolean; name: string }>();
    for (const l of job.layers ?? []) {
      map.set(l.id, {
        color: l.color,
        visible: l.visible,
        locked: Boolean(l.locked),
        name: l.name,
      });
    }
    return map;
  }, [job.layers]);

  const visibleContours = useMemo(
    () => getVisibleContours(job.contours, job.layers),
    [job.contours, job.layers]
  );

  // Determine contours targeted by the currently highlighted operation (for visual highlight)
  const activeOpContourIdSet = useMemo(() => {
    const ops = job.operations;
    if (ops && ops.length > 0) {
      const targetOp =
        (selectedOperationId ? ops.find((o) => o.id === selectedOperationId) : undefined) ??
        ops.find((o) => o.enabled !== false);
      if (!targetOp) return null;
      const resolved = resolveOperationContours(
        job.contours,
        job.layers,
        targetOp.contourIds,
        targetOp.layerIds
      );
      return new Set(resolved.map((c) => c.id));
    }
    if (job.targetContourIds !== undefined) {
      return new Set(job.targetContourIds);
    }
    return null;
  }, [job.contours, job.layers, job.operations, job.targetContourIds, selectedOperationId]);

  // Active profile operation & holding tabs info
  const activeProfileTabContext = useMemo(() => {
    const ops = job.operations;
    if (ops && ops.length > 0) {
      const selectedOp = selectedOperationId
        ? ops.find((o) => o.id === selectedOperationId)
        : undefined;
      const profileOp =
        selectedOp?.mode === 'profile'
          ? selectedOp
          : ops.find((o) => o.enabled !== false && o.mode === 'profile');
      if (profileOp) {
        const targetContours = resolveOperationContours(
          job.contours,
          job.layers,
          profileOp.contourIds,
          profileOp.layerIds
        );
        return {
          operationStepId: profileOp.id,
          operationName: profileOp.name,
          tabsConfig: profileOp.profileTabs,
          targetContours,
          isProfileActive: true,
        };
      }
      return {
        operationStepId: undefined,
        operationName: null,
        tabsConfig: job.profileTabs,
        targetContours: visibleContours,
        isProfileActive: false,
      };
    }

    const targetContours = resolveOperationContours(
      job.contours,
      job.layers,
      job.targetContourIds
    );
    return {
      operationStepId: undefined,
      operationName: 'Profile Cutout',
      tabsConfig: job.profileTabs,
      targetContours,
      isProfileActive: job.mode === 'profile',
    };
  }, [job, selectedOperationId, visibleContours]);

  // Displayed holding tabs (either manualTabs or preview of auto tabs when profile/tabs mode is active)
  const displayedTabs = useMemo(() => {
    const cfg = activeProfileTabContext.tabsConfig;
    const showTabs = activeProfileTabContext.isProfileActive || canvasTool === 'tabs';
    if (!showTabs || !cfg) {
      return { items: [] as Array<{ tab: ManualHoldingTab; isAuto: boolean; tangent: Point2D }>, isAuto: false };
    }

    const closedTargets = activeProfileTabContext.targetContours.filter(
      (c) => c.closed && c.points.length >= 3
    );
    const hasManual = Boolean(cfg.manualTabs && cfg.manualTabs.length > 0);
    const rawTabs: ManualHoldingTab[] = hasManual
      ? cfg.manualTabs!
      : cfg.tabCount > 0
      ? generateAutoTabsForContours(
          closedTargets,
          cfg.tabCount,
          cfg.tabWidthMm,
          cfg.tabHeightMm
        )
      : [];

    const items = rawTabs.map((tab) => {
      // Apply active drag preview if dragging this tab or transforming its parent contour
      let x = tab.x;
      let y = tab.y;
      let tangent: Point2D = { x: 1, y: 0 };

      if (dragState?.kind === 'tab' && dragState.tabId === tab.id) {
        x = dragState.x;
        y = dragState.y;
        tangent = dragState.tangent;
      } else {
        if (
          dragState &&
          (dragState.kind === 'translate' ||
            dragState.kind === 'scale' ||
            dragState.kind === 'rotate') &&
          tab.contourId &&
          dragState.ids.includes(tab.contourId)
        ) {
          const transformed = applyDragPreviewToPoint({ x, y }, dragState);
          x = transformed.x;
          y = transformed.y;
        }
        const contour =
          (tab.contourId ? visibleContours.find((c) => c.id === tab.contourId) : undefined) ??
          findNearestContour({ x, y }, closedTargets, 25, true)?.contour;
        if (contour) {
          const proj = projectPointOntoContour({ x, y }, contour);
          if (proj) tangent = proj.tangent;
        }
      }

      return {
        tab: { ...tab, x, y },
        isAuto: !hasManual,
        tangent,
      };
    });

    return { items, isAuto: !hasManual };
  }, [activeProfileTabContext, canvasTool, dragState, visibleContours]);

  // Selection bounding box (with live drag preview)
  const selectedIdSet = useMemo(() => new Set(selectedContourIds), [selectedContourIds]);

  const previewContours = useMemo(() => {
    if (
      !dragState ||
      (dragState.kind !== 'translate' &&
        dragState.kind !== 'scale' &&
        dragState.kind !== 'rotate')
    ) {
      return visibleContours;
    }
    const activeIds = new Set(dragState.ids);
    return visibleContours.map((c) => {
      if (!activeIds.has(c.id)) return c;
      return {
        ...c,
        points: c.points.map((p) => applyDragPreviewToPoint(p, dragState)),
      };
    });
  }, [visibleContours, dragState]);

  const selectionBounds = useMemo(() => {
    const selected = previewContours.filter((c) => selectedIdSet.has(c.id));
    return getContoursBounds(selected);
  }, [previewContours, selectedIdSet]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectAllVisibleContours();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        if (selectedContourIds.length > 0) {
          e.preventDefault();
          duplicateSelectedContours();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (canvasTool === 'tabs') {
          setCanvasTool('select');
        } else {
          clearSelection();
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedContourIds.length > 0) {
          e.preventDefault();
          deleteSelectedContours();
        }
        return;
      }

      if (selectedContourIds.length > 0) {
        const step = e.shiftKey ? 5 : e.altKey ? 0.2 : 1;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          translateSelected(-step, 0);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          translateSelected(step, 0);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          translateSelected(0, step);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          translateSelected(0, -step);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canvasTool,
    clearSelection,
    deleteSelectedContours,
    duplicateSelectedContours,
    selectAllVisibleContours,
    selectedContourIds.length,
    setCanvasTool,
    translateSelected,
  ]);

  // Wheel zoom centered at pointer
  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const worldBefore = screenToWorld(sx, sy);

    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextZoom = Math.max(0.15, Math.min(80, camera.zoom * factor));
    const nextPanX = sx - worldBefore.x * nextZoom;
    const nextPanY = sy + worldBefore.y * nextZoom;

    setCamera({ panX: nextPanX, panY: nextPanY, zoom: nextZoom });
  };

  // Hit-test selectable contours at a world point
  const hitTestContour = useCallback(
    (worldPt: Point2D): Contour2D | null => {
      const edgeTolMm = Math.max(0.8, 7 / camera.zoom);
      const unlocked = visibleContours.filter((c) => {
        const l = layerMap.get(c.layerId ?? DEFAULT_LAYER_ID);
        return !l?.locked;
      });

      // 1. Prefer direct boundary hit
      const nearest = findNearestContour(worldPt, unlocked, edgeTolMm, false);
      if (nearest) return nearest.contour;

      // 2. Fall back to interior hit for closed polygons (smallest bounding area wins so holes/inner shapes are clickable)
      let bestInterior: { contour: Contour2D; area: number } | null = null;
      for (const c of unlocked) {
        if (!c.closed || c.points.length < 3) continue;
        if (!pointInPolygon(worldPt, c.points)) continue;
        const b = getContourBounds(c);
        const area = b ? b.width * b.height : Infinity;
        if (!bestInterior || area < bestInterior.area) {
          bestInterior = { contour: c, area };
        }
      }
      return bestInterior?.contour ?? null;
    },
    [camera.zoom, layerMap, visibleContours]
  );

  const getLocalScreenCoords = (e: React.PointerEvent<Element>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { sx: 0, sy: 0 };
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  };

  // Pointer down on SVG canvas background / contour
  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const { sx, sy } = getLocalScreenCoords(e);
    const worldPt = screenToWorld(sx, sy);

    // Middle-click or Alt+left-click -> pan
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDragState({
        kind: 'pan',
        startScreenX: sx,
        startScreenY: sy,
        startPanX: camera.panX,
        startPanY: camera.panY,
      });
      return;
    }

    if (e.button !== 0) return;

    // Holding Tabs placement tool
    if (canvasTool === 'tabs') {
      const closedCandidates = visibleContours.filter((c) => c.closed && c.points.length >= 3);
      const snapTolMm = Math.max(2.0, 14 / camera.zoom);
      const nearest = findNearestContour(worldPt, closedCandidates, snapTolMm, true);
      if (nearest) {
        addManualTab(
          {
            contourId: nearest.contour.id,
            x: nearest.projection.point.x,
            y: nearest.projection.point.y,
          },
          activeProfileTabContext.operationStepId
        );
      }
      return;
    }

    // Select / Transform tool
    const hit = hitTestContour(worldPt);
    if (hit) {
      let nextSelected: string[];
      if (e.shiftKey) {
        if (selectedIdSet.has(hit.id)) {
          nextSelected = selectedContourIds.filter((id) => id !== hit.id);
          setSelectedContourIds(nextSelected);
          return;
        }
        nextSelected = [...selectedContourIds, hit.id];
      } else if (selectedIdSet.has(hit.id)) {
        nextSelected = selectedContourIds;
      } else {
        nextSelected = [hit.id];
      }

      setSelectedContourIds(nextSelected);
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDragState({
        kind: 'translate',
        startWorld: worldPt,
        dxMm: 0,
        dyMm: 0,
        ids: nextSelected,
      });
      return;
    }

    // Clicked inside active selection bounding box -> drag current selection
    if (
      selectionBounds &&
      selectedContourIds.length > 0 &&
      worldPt.x >= selectionBounds.minX &&
      worldPt.x <= selectionBounds.maxX &&
      worldPt.y >= selectionBounds.minY &&
      worldPt.y <= selectionBounds.maxY
    ) {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDragState({
        kind: 'translate',
        startWorld: worldPt,
        dxMm: 0,
        dyMm: 0,
        ids: selectedContourIds,
      });
      return;
    }

    // Empty background -> marquee box select
    if (!e.shiftKey) {
      clearSelection();
    }
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDragState({
      kind: 'marquee',
      startWorld: worldPt,
      currentWorld: worldPt,
      additive: e.shiftKey,
    });
  };

  // Start scale handle drag
  const handleScalePointerDown = (
    e: React.PointerEvent<SVGRectElement>,
    handle: ScaleHandle
  ) => {
    e.stopPropagation();
    if (e.button !== 0 || !selectionBounds || selectedContourIds.length === 0) return;
    const svg = containerRef.current?.querySelector('svg');
    svg?.setPointerCapture(e.pointerId);

    // Opposite corner/edge anchor
    const anchor: Point2D = {
      x: handle.includes('w')
        ? selectionBounds.maxX
        : handle.includes('e')
        ? selectionBounds.minX
        : selectionBounds.cx,
      y: handle.includes('n')
        ? selectionBounds.minY
        : handle.includes('s')
        ? selectionBounds.maxY
        : selectionBounds.cy,
    };

    setDragState({
      kind: 'scale',
      handle,
      anchor,
      initialBounds: selectionBounds,
      sx: 1,
      sy: 1,
      ids: selectedContourIds,
    });
  };

  // Start rotate handle drag
  const handleRotatePointerDown = (e: React.PointerEvent<SVGCircleElement>) => {
    e.stopPropagation();
    if (e.button !== 0 || !selectionBounds || selectedContourIds.length === 0) return;
    const svg = containerRef.current?.querySelector('svg');
    svg?.setPointerCapture(e.pointerId);

    const { sx, sy } = getLocalScreenCoords(e);
    const worldPt = screenToWorld(sx, sy);
    const pivot = { x: selectionBounds.cx, y: selectionBounds.cy };
    const startAngleRad = Math.atan2(worldPt.y - pivot.y, worldPt.x - pivot.x);

    setDragState({
      kind: 'rotate',
      pivot,
      startAngleRad,
      angleDeg: 0,
      ids: selectedContourIds,
    });
  };

  // Start dragging an existing holding tab (works in both Select and Tabs tool modes!)
  const handleTabPointerDown = (
    e: React.PointerEvent<SVGGElement>,
    tab: ManualHoldingTab,
    isAuto: boolean,
    tangent: Point2D
  ) => {
    e.stopPropagation();
    if (e.button === 2) return; // handled by contextmenu delete
    if (e.button !== 0) return;

    const svg = containerRef.current?.querySelector('svg');
    svg?.setPointerCapture(e.pointerId);

    // If user drags an auto-generated preview tab, materialize manualTabs first so it becomes editable!
    let targetTabId = tab.id;
    if (isAuto) {
      autoPopulateManualTabs(activeProfileTabContext.operationStepId);
      const updatedJob = useProjectStore.getState().job;
      const stepId = activeProfileTabContext.operationStepId;
      const materialized = stepId
        ? updatedJob.operations?.find((o) => o.id === stepId)?.profileTabs?.manualTabs
        : updatedJob.profileTabs?.manualTabs;
      const closest = materialized?.reduce(
        (best, cur) => {
          const d = Math.hypot(cur.x - tab.x, cur.y - tab.y);
          return !best || d < best.d ? { t: cur, d } : best;
        },
        null as { t: ManualHoldingTab; d: number } | null
      );
      if (closest) targetTabId = closest.t.id;
    }

    setDragState({
      kind: 'tab',
      tabId: targetTabId,
      contourId: tab.contourId,
      x: tab.x,
      y: tab.y,
      tangent,
      operationStepId: activeProfileTabContext.operationStepId,
    });
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const { sx, sy } = getLocalScreenCoords(e);
    const worldPt = screenToWorld(sx, sy);
    setCursorWorld(worldPt);

    // Ghost preview when hovering in Holding Tabs tool
    if (!dragState && canvasTool === 'tabs') {
      const closedCandidates = visibleContours.filter((c) => c.closed && c.points.length >= 3);
      const snapTolMm = Math.max(2.0, 14 / camera.zoom);
      const nearest = findNearestContour(worldPt, closedCandidates, snapTolMm, true);
      if (nearest) {
        setHoverTabPreview({
          contourId: nearest.contour.id,
          x: nearest.projection.point.x,
          y: nearest.projection.point.y,
          tangent: nearest.projection.tangent,
        });
      } else {
        setHoverTabPreview(null);
      }
      return;
    }

    if (!dragState) return;

    if (dragState.kind === 'pan') {
      setCamera((cam) => ({
        ...cam,
        panX: dragState.startPanX + (sx - dragState.startScreenX),
        panY: dragState.startPanY + (sy - dragState.startScreenY),
      }));
      return;
    }

    if (dragState.kind === 'marquee') {
      setDragState({ ...dragState, currentWorld: worldPt });
      return;
    }

    if (dragState.kind === 'translate') {
      let rawDx = worldPt.x - dragState.startWorld.x;
      let rawDy = worldPt.y - dragState.startWorld.y;

      if (e.shiftKey) {
        if (Math.abs(rawDx) >= Math.abs(rawDy)) rawDy = 0;
        else rawDx = 0;
      }

      const draggedSet = new Set(dragState.ids);
      const origSelected = visibleContours.filter((c) => draggedSet.has(c.id));
      const origBounds = getContoursBounds(origSelected);
      let dx = rawDx;
      let dy = rawDy;
      let guides: SmartGuideLine[] = [];

      if (origBounds) {
        const siblingBounds: Bounds2D[] = [];
        for (const c of visibleContours) {
          if (draggedSet.has(c.id)) continue;
          const b = getContourBounds(c);
          if (b) siblingBounds.push(b);
        }
        const snapRes = computeSmartSnap({
          origBounds,
          rawDx,
          rawDy,
          stockWidthMm: job.stockWidthMm,
          stockHeightMm: job.stockHeightMm,
          originOffset: { x: originOffset.offsetX, y: originOffset.offsetY },
          siblingBounds,
          snapToleranceMm: 6 / camera.zoom,
          gridStepMm: activeSnapPreset.stepMm,
          snapEnabled: snapEnabled && !e.altKey,
        });
        dx = snapRes.dx;
        dy = snapRes.dy;
        guides = snapRes.guides;
      }

      if (e.shiftKey) {
        if (Math.abs(rawDx) >= Math.abs(rawDy)) {
          dy = 0;
          guides = guides.filter((g) => g.axis === 'x');
        } else {
          dx = 0;
          guides = guides.filter((g) => g.axis === 'y');
        }
      }

      setDragState({ ...dragState, dxMm: dx, dyMm: dy, guides });
      return;
    }

    if (dragState.kind === 'scale') {
      const { handle, anchor, initialBounds } = dragState;
      const minScale = 0.02;
      let nextSx = 1;
      let nextSy = 1;

      const isCorner = handle.length === 2;
      if (handle.includes('e') || handle.includes('w')) {
        const origSpanX = Math.max(0.5, initialBounds.width);
        const rawX = handle.includes('e')
          ? worldPt.x - anchor.x
          : anchor.x - worldPt.x;
        nextSx = Math.max(minScale, rawX / origSpanX);
      }
      if (handle.includes('n') || handle.includes('s')) {
        const origSpanY = Math.max(0.5, initialBounds.height);
        const rawY = handle.includes('n')
          ? worldPt.y - anchor.y
          : anchor.y - worldPt.y;
        nextSy = Math.max(minScale, rawY / origSpanY);
      }

      if (isCorner && !e.shiftKey) {
        const uniform = Math.max(minScale, (nextSx + nextSy) / 2);
        nextSx = uniform;
        nextSy = uniform;
      }

      setDragState({ ...dragState, sx: nextSx, sy: nextSy });
      return;
    }

    if (dragState.kind === 'rotate') {
      const curRad = Math.atan2(
        worldPt.y - dragState.pivot.y,
        worldPt.x - dragState.pivot.x
      );
      let deg = ((curRad - dragState.startAngleRad) * 180) / Math.PI;
      if (e.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      }
      setDragState({ ...dragState, angleDeg: deg });
      return;
    }

    if (dragState.kind === 'tab') {
      const closedCandidates = visibleContours.filter((c) => c.closed && c.points.length >= 3);
      const preferredContour = dragState.contourId
        ? closedCandidates.find((c) => c.id === dragState.contourId)
        : undefined;

      // Stay glued to parent contour unless dragged very close to another contour
      const nearestAny = findNearestContour(worldPt, closedCandidates, Infinity, true);
      const projParent = preferredContour
        ? projectPointOntoContour(worldPt, preferredContour)
        : null;

      let chosenContour = preferredContour;
      let chosenProj = projParent;

      if (
        nearestAny &&
        (!chosenProj || nearestAny.projection.distanceMm + 4 < chosenProj.distanceMm)
      ) {
        chosenContour = nearestAny.contour;
        chosenProj = nearestAny.projection;
      }

      if (chosenContour && chosenProj) {
        setDragState({
          ...dragState,
          contourId: chosenContour.id,
          x: chosenProj.point.x,
          y: chosenProj.point.y,
          tangent: chosenProj.tangent,
        });
      }
    }
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragState) return;
    try {
      (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture wasn't set
    }

    if (dragState.kind === 'marquee') {
      const minX = Math.min(dragState.startWorld.x, dragState.currentWorld.x);
      const maxX = Math.max(dragState.startWorld.x, dragState.currentWorld.x);
      const minY = Math.min(dragState.startWorld.y, dragState.currentWorld.y);
      const maxY = Math.max(dragState.startWorld.y, dragState.currentWorld.y);

      if (maxX - minX > 0.2 || maxY - minY > 0.2) {
        const hitIds: string[] = [];
        for (const c of visibleContours) {
          const l = layerMap.get(c.layerId ?? DEFAULT_LAYER_ID);
          if (l?.locked) continue;
          const b = getContourBounds(c);
          if (!b) continue;
          const intersects =
            b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY;
          if (intersects) hitIds.push(c.id);
        }
        setSelectedContourIds(
          dragState.additive ? [...selectedContourIds, ...hitIds] : hitIds
        );
      }
    } else if (dragState.kind === 'translate') {
      if (Math.abs(dragState.dxMm) > 1e-5 || Math.abs(dragState.dyMm) > 1e-5) {
        translateSelected(dragState.dxMm, dragState.dyMm, dragState.ids);
      }
    } else if (dragState.kind === 'scale') {
      if (Math.abs(dragState.sx - 1) > 1e-5 || Math.abs(dragState.sy - 1) > 1e-5) {
        scaleSelected(dragState.sx, dragState.sy, dragState.anchor, dragState.ids);
      }
    } else if (dragState.kind === 'rotate') {
      if (Math.abs(dragState.angleDeg) > 1e-4) {
        rotateSelected(dragState.angleDeg, dragState.pivot, dragState.ids);
      }
    } else if (dragState.kind === 'tab') {
      moveManualTab(
        dragState.tabId,
        dragState.x,
        dragState.y,
        dragState.contourId,
        dragState.operationStepId
      );
    }

    setDragState(null);
  };

  // Grid lines computation
  const gridLines = useMemo(() => {
    const minorStepMm = displayUnit === 'in' ? 6.35 : 10; // 0.25" or 10mm
    const majorEvery = displayUnit === 'in' ? 4 : 5; // 1" or 50mm
    const worldLeft = screenToWorld(0, viewportSize.height).x;
    const worldRight = screenToWorld(viewportSize.width, 0).x;
    const worldBottom = screenToWorld(0, viewportSize.height).y;
    const worldTop = screenToWorld(viewportSize.width, 0).y;

    const minIx = Math.floor(worldLeft / minorStepMm) - 1;
    const maxIx = Math.ceil(worldRight / minorStepMm) + 1;
    const minIy = Math.floor(worldBottom / minorStepMm) - 1;
    const maxIy = Math.ceil(worldTop / minorStepMm) + 1;

    // Avoid excessive grid lines when zoomed far out
    const skip = Math.max(1, Math.ceil((maxIx - minIx) / 140));
    const vertical: Array<{ sx: number; major: boolean }> = [];
    const horizontal: Array<{ sy: number; major: boolean }> = [];

    for (let ix = minIx; ix <= maxIx; ix += skip) {
      const wx = ix * minorStepMm;
      vertical.push({
        sx: worldToScreen({ x: wx, y: 0 }).x,
        major: ix % majorEvery === 0,
      });
    }
    for (let iy = minIy; iy <= maxIy; iy += skip) {
      const wy = iy * minorStepMm;
      horizontal.push({
        sy: worldToScreen({ x: 0, y: wy }).y,
        major: iy % majorEvery === 0,
      });
    }
    return { vertical, horizontal };
  }, [displayUnit, screenToWorld, viewportSize.height, viewportSize.width, worldToScreen]);

  // 2D Toolpath preview paths from worker Float32Array (per-tool colored when multi-bit)
  const toolpathPaths = useMemo(() => {
    if (!showToolpath || !vertexBuffer || vertexBuffer.length < 6) {
      return {
        cuts: '',
        arcs: '',
        rapids: '',
        byTool: [] as Array<{ toolIndex: number; color: string; d: string }>,
      };
    }
    const segCount = Math.floor(vertexBuffer.length / 6);
    const maxSegs = Math.min(segCount, 6000);
    const step = segCount > maxSegs ? Math.ceil(segCount / maxSegs) : 1;
    const cutParts: string[] = [];
    const arcParts: string[] = [];
    const rapidParts: string[] = [];
    const perToolParts = isMultiTool ? new Map<number, string[]>() : null;

    for (let i = 0; i < segCount; i += step) {
      const toolIdx =
        toolIndexBuffer && i < toolIndexBuffer.length ? toolIndexBuffer[i] : 0;
      if (hiddenToolIds && hiddenToolIds.size > 0) {
        const meta = toolPalette[toolIdx];
        if (meta && hiddenToolIds.has(meta.toolId)) continue;
      }

      const off = i * 6;
      const p1 = worldToScreen({ x: vertexBuffer[off], y: vertexBuffer[off + 1] });
      const p2 = worldToScreen({ x: vertexBuffer[off + 3], y: vertexBuffer[off + 4] });
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 0.3) continue;
      const cmd = `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)}L${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
      const flag = moveTypeBuffer ? moveTypeBuffer[i] : 1;
      if (flag === MOVE_RAPID) {
        rapidParts.push(cmd);
      } else if (perToolParts) {
        let bucket = perToolParts.get(toolIdx);
        if (!bucket) {
          bucket = [];
          perToolParts.set(toolIdx, bucket);
        }
        bucket.push(cmd);
      } else if (flag === MOVE_ARC) {
        arcParts.push(cmd);
      } else {
        cutParts.push(cmd);
      }
    }

    const byTool: Array<{ toolIndex: number; color: string; d: string }> = [];
    if (perToolParts) {
      for (const [toolIdx, parts] of perToolParts.entries()) {
        byTool.push({
          toolIndex: toolIdx,
          color: getToolAccentColor(toolIdx, theme).hex,
          d: parts.join(''),
        });
      }
    }
    return {
      cuts: cutParts.join(''),
      arcs: arcParts.join(''),
      rapids: rapidParts.join(''),
      byTool,
    };
  }, [
    showToolpath,
    vertexBuffer,
    moveTypeBuffer,
    toolIndexBuffer,
    toolPalette,
    hiddenToolIds,
    isMultiTool,
    theme,
    worldToScreen,
  ]);

  // Stock rectangle in screen space
  const stockTopLeft = worldToScreen({ x: 0, y: job.stockHeightMm });
  const stockBottomRight = worldToScreen({ x: job.stockWidthMm, y: 0 });
  const stockScreenW = stockBottomRight.x - stockTopLeft.x;
  const stockScreenH = stockBottomRight.y - stockTopLeft.y;
  const stockCenterScreen = worldToScreen({
    x: job.stockWidthMm / 2,
    y: job.stockHeightMm / 2,
  });

  // Work origin gizmo in screen space
  const originOffset = getWorkOriginOffsetMm(
    job.stockWidthMm,
    job.stockHeightMm,
    job.origin ?? 'center'
  );
  const originScreen = worldToScreen({ x: originOffset.offsetX, y: originOffset.offsetY });

  const xRulerTicks = useMemo(
    () =>
      showRulers
        ? computeRulerTicks({
            viewLengthPx: viewportSize.width,
            panPx: camera.panX,
            zoomPxPerMm: camera.zoom,
            originOffsetMm: originOffset.offsetX,
            axis: 'x',
            unit: displayUnit,
          })
        : [],
    [showRulers, viewportSize.width, camera.panX, camera.zoom, originOffset.offsetX, displayUnit]
  );

  const yRulerTicks = useMemo(
    () =>
      showRulers
        ? computeRulerTicks({
            viewLengthPx: viewportSize.height,
            panPx: camera.panY,
            zoomPxPerMm: camera.zoom,
            originOffsetMm: originOffset.offsetY,
            axis: 'y',
            unit: displayUnit,
          })
        : [],
    [showRulers, viewportSize.height, camera.panY, camera.zoom, originOffset.offsetY, displayUnit]
  );

  const cursorScreen = cursorWorld ? worldToScreen(cursorWorld) : null;

  const uLabel = unitLabel(displayUnit);
  const hasSelection = selectedContourIds.length > 0 && selectionBounds !== null;
  const canDistribute = selectedContourIds.length >= 3;

  // Numeric inspector handlers (X/Y entered relative to active Work Origin, converted to stock mm)
  const handleNumericPosition = (axis: 'x' | 'y', valueStr: string) => {
    if (!selectionBounds) return;
    const targetRelMm = displayToMm(Number(valueStr), displayUnit);
    if (!Number.isFinite(targetRelMm)) return;
    if (axis === 'x') {
      const targetStockX = originOffset.offsetX + targetRelMm;
      translateSelected(targetStockX - selectionBounds.cx, 0);
    } else {
      const targetStockY = originOffset.offsetY + targetRelMm;
      translateSelected(0, targetStockY - selectionBounds.cy);
    }
  };

  const handleNumericSize = (axis: 'w' | 'h', valueStr: string) => {
    if (!selectionBounds) return;
    const targetMm = Math.max(0.2, displayToMm(Number(valueStr), displayUnit));
    if (!Number.isFinite(targetMm)) return;
    if (axis === 'w' && selectionBounds.width > 1e-4) {
      const sx = targetMm / selectionBounds.width;
      scaleSelected(sx, aspectLocked ? sx : 1);
    } else if (axis === 'h' && selectionBounds.height > 1e-4) {
      const sy = targetMm / selectionBounds.height;
      scaleSelected(aspectLocked ? sy : 1, sy);
    }
  };

  const tabWidthMm = activeProfileTabContext.tabsConfig?.tabWidthMm ?? 8.0;

  return (
    <div
      style={{ backgroundColor: palette.canvasBg }}
      className="relative flex h-full w-full flex-col select-none overflow-hidden"
    >
      {/* Top 2D CAD Toolbar */}
      <div className="z-10 flex flex-wrap items-center gap-1 border-b border-slate-800 bg-slate-900/95 px-2.5 py-1.5 text-xs">
        {/* Tool Mode Switch */}
        <div className="flex rounded border border-slate-700 bg-slate-950 p-0.5">
          <button
            type="button"
            onClick={() => setCanvasTool('select')}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              canvasTool === 'select'
                ? 'bg-sky-600 text-white'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Select, Drag, Scale & Rotate Contours"
          >
            <MousePointer2 className="h-3.5 w-3.5" />
            Select
          </button>
          <button
            type="button"
            onClick={() => setCanvasTool('tabs')}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              canvasTool === 'tabs'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Click along profile contours to place holding tabs; drag to move; right-click to delete"
          >
            <Pin className="h-3.5 w-3.5" />
            Tabs
          </button>
        </div>

        <div className="h-4 w-px bg-slate-700 mx-0.5" />

        {/* Rotate & Mirror */}
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => rotateSelected(90)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Rotate +90° CCW"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => rotateSelected(-90)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Rotate -90° CW"
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => mirrorSelected('x')}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Mirror Horizontally (Flip Left ↔ Right)"
        >
          <FlipHorizontal2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => mirrorSelected('y')}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Mirror Vertically (Flip Top ↕ Bottom)"
        >
          <FlipVertical2 className="h-3.5 w-3.5" />
        </button>

        <div className="h-4 w-px bg-slate-700 mx-0.5" />

        {/* Align Controls */}
        <select
          value={alignRef}
          onChange={(e) => setAlignRef(e.target.value as AlignReference)}
          className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-[11px] text-slate-200"
          title="Alignment reference: Auto (Stock for 1 item, Selection for 2+), Stock, or Selection"
        >
          <option value="auto">Align: Auto</option>
          <option value="stock">Align: Stock</option>
          <option value="selection">Align: Selection</option>
        </select>

        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('left', alignRef)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Align Left"
        >
          <AlignStartVertical className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('center_x', alignRef)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Align Horizontal Center"
        >
          <AlignCenterVertical className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('right', alignRef)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Align Right"
        >
          <AlignEndVertical className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('top', alignRef)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Align Top"
        >
          <AlignStartHorizontal className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('center_y', alignRef)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Align Vertical Center"
        >
          <AlignCenterHorizontal className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('bottom', alignRef)}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Align Bottom"
        >
          <AlignEndHorizontal className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => alignSelected('center_stock', 'stock')}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-sky-300 hover:bg-slate-700 disabled:opacity-35"
          title="Center Selection on Stock"
        >
          <Crosshair className="h-3.5 w-3.5" />
        </button>

        {/* Distribute Controls */}
        <button
          type="button"
          disabled={!canDistribute}
          onClick={() => distributeSelected('horizontal')}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Distribute Horizontally (requires 3+ selected contours)"
        >
          <AlignHorizontalDistributeCenter className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!canDistribute}
          onClick={() => distributeSelected('vertical')}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Distribute Vertically (requires 3+ selected contours)"
        >
          <AlignVerticalDistributeCenter className="h-3.5 w-3.5" />
        </button>

        <div className="h-4 w-px bg-slate-700 mx-0.5" />

        {/* Duplicate / Delete */}
        <button
          type="button"
          disabled={!hasSelection}
          onClick={duplicateSelectedContours}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-35"
          title="Duplicate Selected (Ctrl+D)"
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={deleteSelectedContours}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-rose-300 hover:bg-rose-950/60 disabled:opacity-35"
          title="Delete Selected (Del)"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>

        {/* Right-aligned View Controls */}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowRulers((v) => !v)}
            aria-pressed={showRulers}
            className={`rounded border p-1 transition ${
              showRulers
                ? 'border-sky-500/60 bg-sky-600/20 text-sky-300'
                : 'border-slate-700 bg-slate-800 text-slate-400'
            }`}
            title="Toggle Graduated Top & Left Rulers (zeroed to active Work Origin)"
          >
            <Ruler className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowToolpath((v) => !v)}
            className={`rounded border px-1.5 py-1 text-[11px] font-medium transition ${
              showToolpath
                ? 'border-sky-500/60 bg-sky-600/20 text-sky-300'
                : 'border-slate-700 bg-slate-800 text-slate-400'
            }`}
            title="Toggle 2D Toolpath Preview Overlay"
          >
            Toolpath
          </button>
          <button
            type="button"
            onClick={() => setSnapEnabled((v) => !v)}
            aria-pressed={snapEnabled}
            className={`rounded border p-1 transition ${
              snapEnabled
                ? 'border-amber-500/60 bg-amber-600/20 text-amber-300'
                : 'border-slate-700 bg-slate-800 text-slate-400'
            }`}
            title="Toggle Smart Alignment Guides & Grid Snap (hold Alt while dragging to bypass)"
          >
            <Magnet className="h-3.5 w-3.5" />
          </button>
          <select
            aria-label="Grid snap pitch"
            title={`Grid snap pitch: ${activeSnapPreset.label} (applies when no smart guide matches; hold Alt while dragging to bypass)`}
            value={snapPresetIdx}
            disabled={!snapEnabled}
            onChange={(e) => setSnapPresetIdx(Number(e.target.value))}
            className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-slate-200 disabled:opacity-40 focus:border-sky-500 focus:outline-none"
          >
            {snapPresets.map((preset, idx) => (
              <option key={preset.label} value={idx}>
                {preset.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => fitStockToView()}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700"
            title="Fit Stock to View"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Tabs Mode Helper Banner */}
      {canvasTool === 'tabs' && (
        <div className="flex items-center justify-between border-b border-emerald-900/60 bg-emerald-950/50 px-3 py-1 text-[11px] text-emerald-200">
          <span>
            <strong>Holding Tabs Mode:</strong> Click any closed contour edge to place a tab · Drag pills along paths to reposition · Right-click a tab to remove.
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => autoPopulateManualTabs(activeProfileTabContext.operationStepId)}
              className="rounded border border-emerald-700 bg-emerald-900/60 px-2 py-0.5 hover:bg-emerald-800/70"
            >
              Auto-Place Tabs
            </button>
            <button
              type="button"
              onClick={() => setCanvasTool('select')}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-slate-200 hover:bg-slate-700"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Main Interactive SVG Canvas with Optional Graduated Top & Left Rulers */}
      <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
        {showRulers && (
          <div
            className="flex shrink-0 select-none"
            style={{
              height: RULER_TOP_H,
              backgroundColor: palette.rulerBg,
              borderBottom: `1px solid ${palette.rulerBorder}`,
            }}
          >
            {/* Corner unit indicator */}
            <div
              className="flex shrink-0 items-center justify-center font-mono text-[9px] font-semibold uppercase"
              style={{
                width: RULER_LEFT_W,
                color: palette.rulerLabel,
                borderRight: `1px solid ${palette.rulerBorder}`,
              }}
              title={`Ruler units (${uLabel}) zeroed to Work Origin: ${job.origin ?? 'center'}`}
            >
              {uLabel}
            </div>
            {/* Top Horizontal Ruler */}
            <svg
              className="flex-1 block h-full overflow-hidden"
              aria-hidden="true"
            >
              {xRulerTicks.map((t, i) => (
                <g key={`rx-${i}`}>
                  <line
                    x1={t.screenPx}
                    y1={t.isMajor ? 6 : 13}
                    x2={t.screenPx}
                    y2={RULER_TOP_H}
                    stroke={t.isMajor ? palette.rulerTickMajor : palette.rulerTickMinor}
                    strokeWidth={t.isMajor ? 1 : 0.75}
                  />
                  {t.isMajor && (
                    <text
                      x={t.screenPx + 3}
                      y={11}
                      fill={palette.rulerLabel}
                      fontSize={9}
                      fontFamily="monospace"
                    >
                      {t.label}
                    </text>
                  )}
                </g>
              ))}
              {cursorScreen && (
                <line
                  x1={cursorScreen.x}
                  y1={0}
                  x2={cursorScreen.x}
                  y2={RULER_TOP_H}
                  stroke={palette.rulerCursorLine}
                  strokeWidth={1.5}
                />
              )}
            </svg>
          </div>
        )}

        <div className="relative flex-1 flex min-h-0 overflow-hidden">
          {showRulers && (
            <svg
              className="shrink-0 block h-full overflow-hidden select-none"
              style={{
                width: RULER_LEFT_W,
                backgroundColor: palette.rulerBg,
                borderRight: `1px solid ${palette.rulerBorder}`,
              }}
              aria-hidden="true"
            >
              {yRulerTicks.map((t, i) => (
                <g key={`ry-${i}`}>
                  <line
                    x1={t.isMajor ? 10 : 18}
                    y1={t.screenPx}
                    x2={RULER_LEFT_W}
                    y2={t.screenPx}
                    stroke={t.isMajor ? palette.rulerTickMajor : palette.rulerTickMinor}
                    strokeWidth={t.isMajor ? 1 : 0.75}
                  />
                  {t.isMajor && (
                    <text
                      x={10}
                      y={t.screenPx - 3}
                      fill={palette.rulerLabel}
                      fontSize={9}
                      fontFamily="monospace"
                      textAnchor="middle"
                      transform={`rotate(-90 10 ${t.screenPx - 3})`}
                    >
                      {t.label}
                    </text>
                  )}
                </g>
              ))}
              {cursorScreen && (
                <line
                  x1={0}
                  y1={cursorScreen.y}
                  x2={RULER_LEFT_W}
                  y2={cursorScreen.y}
                  stroke={palette.rulerCursorLine}
                  strokeWidth={1.5}
                />
              )}
            </svg>
          )}

          <div ref={containerRef} className="relative flex-1 overflow-hidden">
        <svg
          width="100%"
          height="100%"
          onWheel={handleWheel}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerLeave={() => {
            setCursorWorld(null);
            setHoverTabPreview(null);
          }}
          onContextMenu={(e) => e.preventDefault()}
          className={`h-full w-full touch-none ${
            dragState?.kind === 'pan'
              ? 'cursor-grabbing'
              : canvasTool === 'tabs'
              ? 'cursor-crosshair'
              : 'cursor-default'
          }`}
        >
          {/* Background Grid */}
          <g pointerEvents="none">
            {gridLines.vertical.map((g, i) => (
              <line
                key={`vx-${i}`}
                x1={g.sx}
                y1={0}
                x2={g.sx}
                y2={viewportSize.height}
                stroke={g.major ? palette.gridMajor : palette.gridMinor}
                strokeWidth={g.major ? 1 : 0.75}
              />
            ))}
            {gridLines.horizontal.map((g, i) => (
              <line
                key={`hy-${i}`}
                x1={0}
                y1={g.sy}
                x2={viewportSize.width}
                y2={g.sy}
                stroke={g.major ? palette.gridMajor : palette.gridMinor}
                strokeWidth={g.major ? 1 : 0.75}
              />
            ))}
          </g>

          {/* Stock Board Footprint */}
          <g pointerEvents="none">
            <rect
              x={stockTopLeft.x}
              y={stockTopLeft.y}
              width={Math.max(1, stockScreenW)}
              height={Math.max(1, stockScreenH)}
              fill={palette.stockFill}
              fillOpacity={palette.stockFillOpacity}
              stroke={palette.stockStroke}
              strokeWidth={1.5}
              rx={1}
            />
            {/* Stock Center Crosshairs */}
            <line
              x1={stockCenterScreen.x}
              y1={stockTopLeft.y}
              x2={stockCenterScreen.x}
              y2={stockBottomRight.y}
              stroke={palette.crosshair}
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <line
              x1={stockTopLeft.x}
              y1={stockCenterScreen.y}
              x2={stockBottomRight.x}
              y2={stockCenterScreen.y}
              stroke={palette.crosshair}
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            {/* Stock Dimension Labels */}
            <text
              x={stockTopLeft.x + stockScreenW / 2}
              y={stockTopLeft.y - 8}
              textAnchor="middle"
              fill={palette.dimLabel}
              fontSize={11}
              fontFamily="monospace"
            >
              {mmToDisplay(job.stockWidthMm, displayUnit)} {uLabel}
            </text>
            <text
              x={stockTopLeft.x - 10}
              y={stockTopLeft.y + stockScreenH / 2}
              textAnchor="middle"
              fill={palette.dimLabel}
              fontSize={11}
              fontFamily="monospace"
              transform={`rotate(-90 ${stockTopLeft.x - 10} ${stockTopLeft.y + stockScreenH / 2})`}
            >
              {mmToDisplay(job.stockHeightMm, displayUnit)} {uLabel}
            </text>
          </g>

          {/* 2D Toolpath Preview Overlay */}
          {showToolpath && (
            <g pointerEvents="none">
              {toolpathPaths.rapids && (
                <path
                  d={toolpathPaths.rapids}
                  fill="none"
                  stroke={palette.rapidStroke}
                  strokeOpacity={palette.rapidOpacity}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
              )}
              {isMultiTool
                ? toolpathPaths.byTool.map((layer) => (
                    <path
                      key={`tool-path-${layer.toolIndex}`}
                      d={layer.d}
                      fill="none"
                      stroke={layer.color}
                      strokeOpacity={theme === 'bright' ? 0.85 : 0.72}
                      strokeWidth={1.35}
                    />
                  ))
                : (
                  <>
                    {toolpathPaths.cuts && (
                      <path
                        d={toolpathPaths.cuts}
                        fill="none"
                        stroke={palette.cutStroke}
                        strokeOpacity={palette.cutOpacity}
                        strokeWidth={1.25}
                      />
                    )}
                    {toolpathPaths.arcs && (
                      <path
                        d={toolpathPaths.arcs}
                        fill="none"
                        stroke={palette.arcStroke}
                        strokeOpacity={palette.arcOpacity}
                        strokeWidth={1.35}
                      />
                    )}
                  </>
                )}
            </g>
          )}

          {/* Contours */}
          <g>
            {previewContours.map((contour) => {
              const layerInfo = layerMap.get(contour.layerId ?? DEFAULT_LAYER_ID);
              const rawColor = layerInfo?.color ?? palette.defaultContour;
              const color =
                theme === 'bright' && rawColor.toLowerCase() === '#facc15'
                  ? palette.defaultContour
                  : rawColor;
              const isSelected = selectedIdSet.has(contour.id);
              const isOpTarget = activeOpContourIdSet
                ? activeOpContourIdSet.has(contour.id)
                : true;
              const d = contourToSvgPath(contour.points, contour.closed, worldToScreen);
              if (!d) return null;

              return (
                <g key={contour.id}>
                  {/* Subtle operation target glow when subset filtering is active */}
                  {activeOpContourIdSet && isOpTarget && (
                    <path
                      d={d}
                      fill="none"
                      stroke={palette.selectionAccent}
                      strokeOpacity={0.28}
                      strokeWidth={6}
                      strokeLinejoin="round"
                    />
                  )}
                  <path
                    d={d}
                    fill={
                      contour.closed
                        ? isSelected
                          ? palette.selectionAccent
                          : color
                        : 'none'
                    }
                    fillOpacity={
                      contour.closed ? (isSelected ? 0.16 : 0.05) : 0
                    }
                    stroke={isSelected ? palette.selectionAccent : color}
                    strokeOpacity={isOpTarget ? 0.95 : 0.45}
                    strokeWidth={isSelected ? 2.2 : 1.6}
                    strokeDasharray={layerInfo?.locked ? '5 3' : undefined}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              );
            })}
          </g>

          {/* Holding Tab Markers (Interactive Draggable Pills) */}
          <g>
            {displayedTabs.items.map(({ tab, isAuto, tangent }) => {
              const pos = worldToScreen({ x: tab.x, y: tab.y });
              const wPx = Math.max(
                14,
                (tab.widthMm ?? tabWidthMm) * camera.zoom
              );
              const hPx = 9;
              // Screen Y is inverted vs World Y
              const angleDeg = (Math.atan2(-tangent.y, tangent.x) * 180) / Math.PI;
              const isDraggingThis =
                dragState?.kind === 'tab' && dragState.tabId === tab.id;

              return (
                <g
                  key={tab.id}
                  transform={`translate(${pos.x.toFixed(2)} ${pos.y.toFixed(2)}) rotate(${angleDeg.toFixed(1)})`}
                  onPointerDown={(e) => handleTabPointerDown(e, tab, isAuto, tangent)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (isAuto) {
                      autoPopulateManualTabs(activeProfileTabContext.operationStepId);
                      const updatedJob = useProjectStore.getState().job;
                      const stepId = activeProfileTabContext.operationStepId;
                      const materialized = stepId
                        ? updatedJob.operations?.find((o) => o.id === stepId)?.profileTabs
                            ?.manualTabs
                        : updatedJob.profileTabs?.manualTabs;
                      const closest = materialized?.reduce(
                        (best, cur) => {
                          const d = Math.hypot(cur.x - tab.x, cur.y - tab.y);
                          return !best || d < best.d ? { t: cur, d } : best;
                        },
                        null as { t: ManualHoldingTab; d: number } | null
                      );
                      if (closest) {
                        removeManualTab(closest.t.id, activeProfileTabContext.operationStepId);
                      }
                    } else {
                      removeManualTab(tab.id, activeProfileTabContext.operationStepId);
                    }
                  }}
                  className="cursor-grab active:cursor-grabbing"
                >
                  <title>
                    {isAuto
                      ? 'Auto holding tab — drag along contour to customize position'
                      : 'Holding tab — drag along path to slide, right-click to delete'}
                  </title>
                  <rect
                    x={-wPx / 2}
                    y={-hPx / 2}
                    width={wPx}
                    height={hPx}
                    rx={4}
                    fill={isDraggingThis ? '#34d399' : isAuto ? '#f59e0b' : '#10b981'}
                    fillOpacity={isAuto ? 0.35 : 0.85}
                    stroke={isDraggingThis ? '#ffffff' : isAuto ? '#fbbf24' : '#ecfdf5'}
                    strokeWidth={isDraggingThis ? 2 : 1.4}
                    strokeDasharray={isAuto ? '3 2' : undefined}
                  />
                  <line
                    x1={0}
                    y1={-hPx / 2 + 2}
                    x2={0}
                    y2={hPx / 2 - 2}
                    stroke="#064e3b"
                    strokeWidth={1.5}
                  />
                </g>
              );
            })}

            {/* Ghost Tab Preview while hovering in Holding Tabs tool */}
            {canvasTool === 'tabs' && hoverTabPreview && !dragState && (() => {
              const pos = worldToScreen({ x: hoverTabPreview.x, y: hoverTabPreview.y });
              const wPx = Math.max(14, tabWidthMm * camera.zoom);
              const angleDeg =
                (Math.atan2(-hoverTabPreview.tangent.y, hoverTabPreview.tangent.x) * 180) /
                Math.PI;
              return (
                <g
                  pointerEvents="none"
                  transform={`translate(${pos.x.toFixed(2)} ${pos.y.toFixed(2)}) rotate(${angleDeg.toFixed(1)})`}
                >
                  <rect
                    x={-wPx / 2}
                    y={-4.5}
                    width={wPx}
                    height={9}
                    rx={4}
                    fill="#10b981"
                    fillOpacity={0.35}
                    stroke="#34d399"
                    strokeWidth={1.5}
                    strokeDasharray="3 2"
                  />
                </g>
              );
            })()}
          </g>

          {/* Selection Bounding Box + Scale & Rotate Handles */}
          {canvasTool === 'select' && selectionBounds && selectedContourIds.length > 0 && (() => {
            const tl = worldToScreen({ x: selectionBounds.minX, y: selectionBounds.maxY });
            const br = worldToScreen({ x: selectionBounds.maxX, y: selectionBounds.minY });
            const bw = Math.max(2, br.x - tl.x);
            const bh = Math.max(2, br.y - tl.y);
            const midX = tl.x + bw / 2;
            const midY = tl.y + bh / 2;

            const handles: Array<{ id: ScaleHandle; x: number; y: number; cursor: string }> = [
              { id: 'nw', x: tl.x, y: tl.y, cursor: 'nwse-resize' },
              { id: 'n', x: midX, y: tl.y, cursor: 'ns-resize' },
              { id: 'ne', x: br.x, y: tl.y, cursor: 'nesw-resize' },
              { id: 'e', x: br.x, y: midY, cursor: 'ew-resize' },
              { id: 'se', x: br.x, y: br.y, cursor: 'nwse-resize' },
              { id: 's', x: midX, y: br.y, cursor: 'ns-resize' },
              { id: 'sw', x: tl.x, y: br.y, cursor: 'nesw-resize' },
              { id: 'w', x: tl.x, y: midY, cursor: 'ew-resize' },
            ];

            return (
              <g>
                <rect
                  x={tl.x}
                  y={tl.y}
                  width={bw}
                  height={bh}
                  fill="none"
                  stroke={palette.selectionAccent}
                  strokeWidth={1.25}
                  strokeDasharray="4 3"
                  pointerEvents="none"
                />
                {/* Rotation Lollipop Stem & Handle */}
                <line
                  x1={midX}
                  y1={tl.y}
                  x2={midX}
                  y2={tl.y - 22}
                  stroke={palette.selectionAccent}
                  strokeWidth={1.25}
                  pointerEvents="none"
                />
                <circle
                  cx={midX}
                  cy={tl.y - 24}
                  r={5.5}
                  fill={palette.handleFill}
                  stroke={palette.selectionAccent}
                  strokeWidth={1.8}
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={handleRotatePointerDown}
                >
                  <title>Drag to rotate (hold Shift for 15° snap)</title>
                </circle>

                {/* 8 Scale Handles */}
                {handles.map((h) => (
                  <rect
                    key={h.id}
                    x={h.x - 4.5}
                    y={h.y - 4.5}
                    width={9}
                    height={9}
                    rx={1.5}
                    fill={palette.handleFill}
                    stroke={palette.selectionAccent}
                    strokeWidth={1.5}
                    style={{ cursor: h.cursor }}
                    onPointerDown={(e) => handleScalePointerDown(e, h.id)}
                  />
                ))}
              </g>
            );
          })()}

          {/* Work Origin Gizmo */}
          <g pointerEvents="none" transform={`translate(${originScreen.x} ${originScreen.y})`}>
            <line x1={0} y1={0} x2={20} y2={0} stroke={palette.originX} strokeWidth={2} />
            <line x1={0} y1={0} x2={0} y2={-20} stroke={palette.originY} strokeWidth={2} />
            <circle cx={0} cy={0} r={4} fill="none" stroke={palette.originRing} strokeWidth={1.5} />
            <text x={22} y={3} fill={palette.originX} fontSize={9} fontFamily="monospace">
              X
            </text>
            <text x={-3} y={-23} fill={palette.originY} fontSize={9} fontFamily="monospace">
              Y
            </text>
          </g>

          {/* Smart Alignment Guides during Drag */}
          {dragState?.kind === 'translate' &&
            dragState.guides &&
            dragState.guides.length > 0 && (
              <g pointerEvents="none">
                {dragState.guides.map((g, idx) => {
                  const color =
                    g.source === 'origin'
                      ? palette.guideOrigin
                      : g.source === 'contour'
                        ? palette.guideContour
                        : palette.guideStock;
                  const p1 =
                    g.axis === 'x'
                      ? worldToScreen({ x: g.coordMm, y: g.spanStartMm })
                      : worldToScreen({ x: g.spanStartMm, y: g.coordMm });
                  const p2 =
                    g.axis === 'x'
                      ? worldToScreen({ x: g.coordMm, y: g.spanEndMm })
                      : worldToScreen({ x: g.spanEndMm, y: g.coordMm });
                  return (
                    <g key={`sg-${g.axis}-${idx}`}>
                      <line
                        x1={p1.x}
                        y1={p1.y}
                        x2={p2.x}
                        y2={p2.y}
                        stroke={color}
                        strokeWidth={1.25}
                        strokeDasharray="4 3"
                      />
                      <circle cx={p1.x} cy={p1.y} r={2.5} fill={color} />
                      <circle cx={p2.x} cy={p2.y} r={2.5} fill={color} />
                    </g>
                  );
                })}
              </g>
            )}

          {/* Marquee Selection Box */}
          {dragState?.kind === 'marquee' && (() => {
            const p1 = worldToScreen(dragState.startWorld);
            const p2 = worldToScreen(dragState.currentWorld);
            return (
              <rect
                x={Math.min(p1.x, p2.x)}
                y={Math.min(p1.y, p2.y)}
                width={Math.abs(p2.x - p1.x)}
                height={Math.abs(p2.y - p1.y)}
                fill={palette.selectionAccent}
                fillOpacity={0.14}
                stroke={palette.selectionAccent}
                strokeWidth={1.2}
                strokeDasharray="4 2"
                pointerEvents="none"
              />
            );
          })()}
        </svg>

        {/* Live Transform Readout Pill during Drag */}
        {dragState && dragState.kind !== 'pan' && dragState.kind !== 'marquee' && (
          <div className="pointer-events-none absolute top-3 left-3 rounded-md border border-sky-500/50 bg-slate-950/90 px-2.5 py-1 font-mono text-xs text-sky-200 shadow-lg">
            {dragState.kind === 'translate' && (
              <>
                ΔX {mmToDisplay(dragState.dxMm, displayUnit)} {uLabel} · ΔY{' '}
                {mmToDisplay(dragState.dyMm, displayUnit)} {uLabel}
              </>
            )}
            {dragState.kind === 'scale' && selectionBounds && (
              <>
                {mmToDisplay(selectionBounds.width, displayUnit)} ×{' '}
                {mmToDisplay(selectionBounds.height, displayUnit)} {uLabel} (
                {Math.round(dragState.sx * 100)}% × {Math.round(dragState.sy * 100)}%)
              </>
            )}
            {dragState.kind === 'rotate' && (
              <>Rotate {dragState.angleDeg >= 0 ? '+' : ''}{dragState.angleDeg.toFixed(1)}°</>
            )}
            {dragState.kind === 'tab' && (
              <>
                Tab ({mmToDisplay(dragState.x, displayUnit)},{' '}
                {mmToDisplay(dragState.y, displayUnit)}) {uLabel}
              </>
            )}
          </div>
        )}
        {/* Multi-Bit Tool Filter Legend (shown automatically when 2+ tools are active) */}
        {showToolpath && isMultiTool && (
          <div
            className="absolute bottom-2.5 left-2.5 z-10 flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/90 backdrop-blur px-2 py-1 text-[10px] shadow-lg max-w-[calc(100%-20px)]"
            role="group"
            aria-label="2D multi-tool path legend"
          >
            {toolPalette.map((meta) => {
              const swatch = getToolAccentColor(meta.toolIndex, theme);
              const isHidden = hiddenToolIds?.has(meta.toolId) ?? false;
              return (
                <button
                  key={meta.toolId}
                  type="button"
                  onClick={() => onToggleToolVisibility?.(meta.toolId)}
                  title={`${isHidden ? 'Show' : 'Hide'} paths & simulation for ${meta.toolName}`}
                  className={`inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 font-medium transition ${
                    isHidden
                      ? 'border-slate-700/70 bg-slate-900/60 text-slate-500 line-through opacity-60'
                      : 'border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: swatch.hex }}
                  />
                  <span className="truncate max-w-[150px]">{meta.toolName}</span>
                </button>
              );
            })}
            {hiddenToolIds && hiddenToolIds.size > 0 && onShowAllTools && (
              <button
                type="button"
                onClick={onShowAllTools}
                className="rounded border border-sky-700/70 bg-sky-950/60 px-1.5 py-0.5 font-medium text-sky-300 hover:bg-sky-900/70 transition"
              >
                All
              </button>
            )}
          </div>
        )}
          </div>
        </div>
      </div>

      {/* Bottom Numeric Transform Inspector & Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-slate-800 bg-slate-900/95 px-2 py-1.5 text-[11px] text-slate-300">
        {hasSelection && selectionBounds ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-sky-300">
              {selectedContourIds.length} sel
            </span>
            <label
              className="flex items-center gap-1"
              title={`Selection center X relative to Work Origin (${job.origin ?? 'center'})`}
            >
              <span className="text-slate-400">X</span>
              <CommitNumericInput
                ariaLabel="Selection center X relative to work origin"
                title={`Center X relative to Work Origin (${job.origin ?? 'center'}) — press Enter to apply`}
                step={displayUnit === 'in' ? 0.05 : 1}
                value={mmToDisplay(selectionBounds.cx - originOffset.offsetX, displayUnit)}
                onCommit={(v) => handleNumericPosition('x', v)}
              />
            </label>
            <label
              className="flex items-center gap-1"
              title={`Selection center Y relative to Work Origin (${job.origin ?? 'center'})`}
            >
              <span className="text-slate-400">Y</span>
              <CommitNumericInput
                ariaLabel="Selection center Y relative to work origin"
                title={`Center Y relative to Work Origin (${job.origin ?? 'center'}) — press Enter to apply`}
                step={displayUnit === 'in' ? 0.05 : 1}
                value={mmToDisplay(selectionBounds.cy - originOffset.offsetY, displayUnit)}
                onCommit={(v) => handleNumericPosition('y', v)}
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="text-slate-400">W</span>
              <CommitNumericInput
                ariaLabel="Selection width"
                title="Selection width — press Enter to apply"
                step={displayUnit === 'in' ? 0.05 : 1}
                value={mmToDisplay(selectionBounds.width, displayUnit)}
                onCommit={(v) => handleNumericSize('w', v)}
              />
            </label>
            <button
              type="button"
              onClick={() => setAspectLocked((v) => !v)}
              className={`rounded border p-0.5 ${
                aspectLocked
                  ? 'border-sky-600/60 bg-sky-900/40 text-sky-300'
                  : 'border-slate-700 bg-slate-800 text-slate-400'
              }`}
              title={aspectLocked ? 'Aspect ratio locked' : 'Aspect ratio unlocked'}
            >
              {aspectLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            </button>
            <label className="flex items-center gap-1">
              <span className="text-slate-400">H</span>
              <CommitNumericInput
                ariaLabel="Selection height"
                title="Selection height — press Enter to apply"
                step={displayUnit === 'in' ? 0.05 : 1}
                value={mmToDisplay(selectionBounds.height, displayUnit)}
                onCommit={(v) => handleNumericSize('h', v)}
              />
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                step={5}
                value={rotateInput}
                onChange={(e) => setRotateInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    rotateSelected(Number(rotateInput) || 0);
                  }
                }}
                aria-label="Rotation angle in degrees"
                className="w-12 rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-right font-mono tabular-nums text-slate-100 focus:border-sky-500 focus:outline-none"
                title="Rotation angle in degrees (press Enter to rotate CCW)"
              />
              <button
                type="button"
                onClick={() => rotateSelected(Number(rotateInput) || 0)}
                className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-200 hover:bg-slate-700"
                title="Apply rotation counter-clockwise"
              >
                Rot°
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-slate-400">
            <Grid3X3 className="h-3.5 w-3.5 text-slate-500" />
            <span>
              Click or drag-box to select contours · Alt+Drag / Middle-Drag to pan · Wheel to zoom
            </span>
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2 font-mono tabular-nums text-slate-400">
          <span
            className="whitespace-nowrap"
            title={`Cursor position relative to active Work Origin (${job.origin ?? 'center'})`}
          >
            {cursorWorld
              ? `X ${mmToDisplay(cursorWorld.x - originOffset.offsetX, displayUnit)} · Y ${mmToDisplay(cursorWorld.y - originOffset.offsetY, displayUnit)} ${uLabel}`
              : `X — · Y — ${uLabel}`}
          </span>
          <span>{Math.round(camera.zoom * 25)}%</span>
        </div>
      </div>
    </div>
  );
}
