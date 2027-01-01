import {
  BookOpen,
  Box,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Columns2,
  Download,
  FileCode2,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Moon,
  Mountain,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Pin,
  Play,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Upload,
  Wrench,
} from 'lucide-react';
import { ChangeEvent, KeyboardEvent, PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildInvertFrameContour,
  DEFAULT_INVERT_RAISED,
  getVisibleContours,
} from './cam/cad';
import { BitmapTraceParams } from './cam/importers/bitmap';
import { HeightmapLoadOptions } from './cam/importers/heightmap';
import {
  countCustomPostGcodeLines,
  DEFAULT_POST_PROCESSOR,
  resolvePostProcessorConfig,
} from './cam/post/grbl';
import {
  DEFAULT_JOB_TILING,
  DEFAULT_TWO_SIDED_FLIP,
  resolveJobTilingParams,
  resolveTwoSidedFlipParams,
} from './cam/tiling';
import {
  areToolsEquivalent,
  isBuiltinToolId,
  isToolModifiedFromFactoryDefault,
  MAX_TOOL_LIBRARY_JSON_BYTES,
} from './cam/presets';
import { buildProjectFilename, PROJECT_FILE_EXTENSION } from './cam/project';
import {
  applyProjectNameToStepFilename,
  buildSingleNcFilename,
} from './cam/templates';
import {
  CleanupPassDirection,
  CoolantMode,
  InvertFrameShape,
  OperationMode,
  PerStepToolpathFile,
  PlugBorderShape,
  PreFlightSummary,
  PreFlightWarning,
  ReliefParams,
  ToolpathToolMeta,
  TextAlign,
  TextBorderShape,
  ToolType,
  WorkOrigin,
} from './cam/types';
import { BitmapTracePanel } from './components/BitmapTracePanel';
import { Canvas2D } from './components/Canvas2D';
import { CollapsibleSection } from './components/CollapsibleSection';
import { ExampleProjectsModal } from './components/ExampleProjectsModal';
import { GCodeInspectorPanel } from './components/GCodeInspectorPanel';
import {
  HeightmapLoaderPanel,
  HeightmapMetadata,
} from './components/HeightmapLoaderPanel';
import { InlayCrossSectionDiagram } from './components/InlayCrossSectionDiagram';
import { LayersPanel, OperationsStackPanel } from './components/LayersAndOperationsPanel';
import { ParamTooltip } from './components/ParamTooltip';
import { PreFlightSummaryCard } from './components/PreFlightSummaryCard';
import { StlHeightmapLoader } from './components/StlHeightmapLoader';
import { ToastContainer } from './components/ToastContainer';
import { Viewport3D } from './components/Viewport3D';
import {
  clearProjectFromIndexedDb,
  loadProjectFromIndexedDb,
  saveProjectToIndexedDb,
} from './store/indexedDb';
import { useProjectStore } from './store/projectStore';
import { dismissToast, pushToast } from './store/toastStore';
import {
  saveMultipleTextFilesWithDialog,
  saveTextFileWithDialog,
} from './utils/fileDialog';
import { displayToMm, feedUnitLabel, mmToDisplay, unitLabel } from './utils/units';
import { DOCS_ANCHORS, getDocsUrl } from './utils/docsUrl';
import {
  ExampleProjectMeta,
  isProjectModifiedFromDefault,
  loadExampleProjectRawJson,
  loadExampleProjectSnapshot,
} from './utils/exampleProjects';
import { GCodeHighlightMove } from './utils/gcodeInspector';
import {
  applyWorkshopTheme,
  loadWorkshopTheme,
  saveWorkshopTheme,
  WorkshopTheme,
} from './utils/theme';
import {
  computeSplitRatioFromPointer,
  DEFAULT_SPLIT_RATIO,
  isSectionVisibleInTab,
  loadWorkspaceLayoutPrefs,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  nudgeSplitRatio,
  saveWorkspaceLayoutPrefs,
  SidebarSectionId,
  SidebarWorkflowTab,
} from './utils/workspaceLayout';
import type { WorkerRequest, WorkerResponse } from './workers/cam.worker';

function formatSavedTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isToolRecommendedForMode(toolType: ToolType, mode: OperationMode): boolean {
  switch (mode) {
    case 'vcarve':
    case 'inlay_female_pocket':
    case 'inlay_male_plug':
      return toolType === 'vbit';
    case 'pocket':
      return toolType === 'endmill' || toolType === 'surfacing';
    case 'profile':
      return toolType === 'endmill';
    case 'relief':
      return toolType === 'tapered_ballnose' || toolType === 'endmill';
  }
}

export function App() {
  const {
    projectName,
    lastSavedAt,
    autosaveStatus,
    job,
    tools,
    defaultTools,
    templates,
    activeTemplateId,
    displayUnit,
    textParams,
    fontFamily,
    selectedContourIds,
    activeView,
    setProjectName,
    setAutosaveMeta,
    upsertTool,
    saveToolAsDefault,
    resetToolToFactoryDefault,
    exportToolLibraryJson,
    importToolLibraryJson,
    deleteTool,
    loadProjectSnapshot,
    exportProjectJson,
    importProjectJson,
    resetProject,
    setActiveView,
    setCanvasTool,
    setDisplayUnit,
    setTextParams,
    setFontFamily,
    setJob,
    updateTool,
    updatePostProcessor,
    setContours,
    setHeightmap,
    autoPopulateManualTabs,
    clearManualTabs,
  } = useProjectStore();

  const [vertexBuffer, setVertexBuffer] = useState<Float32Array | null>(null);
  const [moveTypeBuffer, setMoveTypeBuffer] = useState<Uint8Array | null>(null);
  const [toolIndexBuffer, setToolIndexBuffer] = useState<Uint8Array | null>(null);
  const [toolPalette, setToolPalette] = useState<ToolpathToolMeta[]>([]);
  const [hiddenToolIds, setHiddenToolIds] = useState<Set<string>>(() => new Set());
  const [simWidth, setSimWidth] = useState<number>(0);
  const [simHeight, setSimHeight] = useState<number>(0);
  const [simHeights, setSimHeights] = useState<Float32Array | null>(null);
  const [perToolSimHeights, setPerToolSimHeights] = useState<Float32Array[] | null>(null);
  const [gcode, setGcode] = useState<string>('');
  const [stepFiles, setStepFiles] = useState<Array<Omit<PerStepToolpathFile, 'segments'>>>([]);
  const [preflight, setPreflight] = useState<PreFlightSummary | null>(null);
  const [estSeconds, setEstSeconds] = useState<number>(0);
  const [appendImports, setAppendImports] = useState(false);
  const [showTextEditor, setShowTextEditor] = useState(false);
  const [isSingleLineFont, setIsSingleLineFont] = useState(false);
  const [showBitmapTracer, setShowBitmapTracer] = useState(false);
  const [showHeightmapLoader, setShowHeightmapLoader] = useState(false);
  const [lastHeightmapMeta, setLastHeightmapMeta] = useState<HeightmapMetadata | null>(null);
  const [showGcodeModal, setShowGcodeModal] = useState(false);
  const [showExamplesModal, setShowExamplesModal] = useState(false);
  const [highlightedGcodeMove, setHighlightedGcodeMove] = useState<GCodeHighlightMove | null>(null);
  const [showInlayDiagramModal, setShowInlayDiagramModal] = useState(false);
  const [layoutPrefs, setLayoutPrefs] = useState(() => loadWorkspaceLayoutPrefs());
  const [workshopTheme, setWorkshopTheme] = useState<WorkshopTheme>(() => loadWorkshopTheme());
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const [showSaveToolForm, setShowSaveToolForm] = useState(false);
  const [customToolName, setCustomToolName] = useState('');

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const toolLibraryInputRef = useRef<HTMLInputElement>(null);
  const appendImportsRef = useRef(appendImports);
  appendImportsRef.current = appendImports;
  const handleExportProjectRef = useRef<() => Promise<void>>(async () => {});
  const lastHeightmapFilenameRef = useRef('heightmap');
  const hasHydratedRef = useRef(false);

  const workerRef = useRef<Worker | null>(null);
  const projectFileInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dxfInputRef = useRef<HTMLInputElement | null>(null);
  const fontInputRef = useRef<HTMLInputElement | null>(null);
  const computeReqIdRef = useRef(0);
  const svgReqIdRef = useRef(0);
  const dxfReqIdRef = useRef(0);
  const bitmapReqIdRef = useRef(0);
  const heightmapReqIdRef = useRef(0);
  const textReqIdRef = useRef(0);
  const fontReqIdRef = useRef(0);

  useEffect(() => {
    const openToolpathTab = () =>
      setLayoutPrefs((prev) => ({
        ...prev,
        sidebarCollapsed: false,
        sidebarTab: 'toolpath',
      }));

    const buildVectorImportAction = () => {
      const store = useProjectStore.getState();
      if (store.activeView === '3d') {
        return { label: 'View 2D', onClick: () => store.setActiveView('2d') };
      }
      return { label: 'Toolpath Settings', onClick: openToolpathTab };
    };

    const worker = new Worker(new URL('./workers/cam.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const data = e.data;
      if (data.type === 'svg_imported') {
        if (data.requestId !== svgReqIdRef.current) return;
        if (data.error || data.contours.length === 0) {
          pushToast({
            id: 'import-svg',
            severity: 'warning',
            title: data.error ?? 'No supported SVG geometry found.',
            action: { label: 'Open Docs', href: getDocsUrl('guides/vcarve.html') },
          });
          return;
        }
        pushToast({
          id: 'import-svg',
          severity: 'success',
          title: `Loaded ${data.contours.length} SVG contour(s)`,
          action: buildVectorImportAction(),
        });
        setContours(data.contours, { append: appendImportsRef.current });
        return;
      }

      if (data.type === 'dxf_imported') {
        if (data.requestId !== dxfReqIdRef.current) return;
        if (data.error || data.contours.length === 0) {
          pushToast({
            id: 'import-dxf',
            severity: 'warning',
            title: data.error ?? 'No supported DXF geometry found.',
            action: { label: 'Open Docs', href: getDocsUrl('guides/vcarve.html') },
          });
          return;
        }
        const layerInfo =
          data.layers && data.layers.length > 0 ? ` · ${data.layers.length} layer(s)` : '';
        pushToast({
          id: 'import-dxf',
          severity: 'success',
          title: `DXF (${data.unitName ?? 'mm'}): ${data.contours.length} contour(s)${layerInfo}`,
          action: buildVectorImportAction(),
        });
        setContours(data.contours, { append: appendImportsRef.current });
        return;
      }

      if (data.type === 'bitmap_traced') {
        if (data.requestId !== bitmapReqIdRef.current) return;
        if (data.error || data.contours.length === 0) {
          pushToast({
            id: 'import-bitmap',
            severity: 'warning',
            title: data.error ?? 'No closed contours found in image.',
            action: { label: 'Open Docs', href: getDocsUrl('guides/vcarve.html') },
          });
          return;
        }
        pushToast({
          id: 'import-bitmap',
          severity: 'success',
          title: `Traced ${data.contours.length} contour(s) from image`,
          action: buildVectorImportAction(),
        });
        setContours(data.contours, { append: appendImportsRef.current });
        return;
      }

      if (data.type === 'heightmap_imported') {
        if (data.requestId !== heightmapReqIdRef.current) return;
        if (data.error || !data.grid) {
          pushToast({
            id: 'import-heightmap',
            severity: 'error',
            title: data.error ?? 'Failed to decode heightmap.',
            action: { label: 'Open Docs', href: getDocsUrl('guides/relief.html') },
          });
          return;
        }
        const fmt = (data.format ?? 'png').toUpperCase();
        const store = useProjectStore.getState();
        pushToast({
          id: 'import-heightmap',
          severity: 'success',
          title: `Loaded ${data.bitDepth ?? 16}-bit ${fmt} (${data.grid.width}×${data.grid.height})`,
          action:
            store.activeView === '2d'
              ? { label: '3D Preview', onClick: () => store.setActiveView('3d') }
              : undefined,
        });
        setLastHeightmapMeta({
          filename: lastHeightmapFilenameRef.current,
          format: data.format ?? 'png',
          sourceWidth: data.sourceWidth ?? data.grid.width,
          sourceHeight: data.sourceHeight ?? data.grid.height,
          bitDepth: data.bitDepth ?? 16,
          channels: data.channels ?? 1,
          grid: data.grid,
        });
        setHeightmap(data.grid);
        return;
      }

      if (data.type === 'font_loaded') {
        if (data.requestId !== fontReqIdRef.current) return;
        setFontFamily(data.fontFamily);
        setIsSingleLineFont(Boolean(data.isSingleLine));
        if (data.error) {
          pushToast({
            id: 'load-font',
            severity: 'error',
            title: `Font error: ${data.error}`,
          });
        } else {
          pushToast({
            id: 'load-font',
            severity: 'success',
            title: `Font ready: ${data.fontFamily}`,
          });
          // Re-render active text with the newly loaded font
          textReqIdRef.current += 1;
          const current = useProjectStore.getState();
          worker.postMessage({
            type: 'render_text',
            requestId: textReqIdRef.current,
            params: current.textParams,
            stockWidthMm: current.job.stockWidthMm,
            stockHeightMm: current.job.stockHeightMm,
          } satisfies WorkerRequest);
        }
        return;
      }

      if (data.type === 'text_rendered') {
        if (data.requestId !== textReqIdRef.current) return;
        setFontFamily(data.fontFamily);
        setIsSingleLineFont(Boolean(data.isSingleLine));
        if (data.error || data.contours.length === 0) {
          pushToast({
            id: 'render-text',
            severity: 'warning',
            title: data.error ?? 'No renderable glyphs found.',
            action: { label: 'Open Docs', href: getDocsUrl('guides/vcarve.html') },
          });
          return;
        }
        const label = data.isSingleLine ? 'stroke(s)' : 'contour(s)';
        pushToast({
          id: 'render-text',
          severity: 'success',
          title: `Text (${data.fontFamily}): ${data.contours.length} ${label}`,
          action: buildVectorImportAction(),
        });
        setContours(data.contours, { append: appendImportsRef.current });
        return;
      }

      if (data.requestId === computeReqIdRef.current) {
        setVertexBuffer(data.vertexBuffer);
        setMoveTypeBuffer(data.moveTypeBuffer);
        setToolIndexBuffer(data.toolIndexBuffer);
        setToolPalette(data.toolPalette ?? []);
        setHiddenToolIds((prev) => {
          if (prev.size === 0) return prev;
          const activeIds = new Set((data.toolPalette ?? []).map((t) => t.toolId));
          const next = new Set<string>();
          for (const id of prev) {
            if (activeIds.has(id)) next.add(id);
          }
          return next.size === prev.size ? prev : next;
        });
        setGcode(data.gcode);
        setEstSeconds(data.estimatedSeconds);
        setStepFiles(data.stepFiles ?? []);
        setPreflight(data.preflight ?? null);
        setHighlightedGcodeMove(null);
        if (data.simHeights && data.simWidth && data.simHeight) {
          setSimWidth(data.simWidth);
          setSimHeight(data.simHeight);
          setSimHeights(data.simHeights);
          setPerToolSimHeights(data.perToolSimHeights ?? null);
        }
      }
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, [setContours, setFontFamily, setHeightmap]);

  // Sync workshop theme (`dark` vs `bright`) to `<html data-theme>` and localStorage
  useEffect(() => {
    applyWorkshopTheme(workshopTheme);
    saveWorkshopTheme(workshopTheme);
  }, [workshopTheme]);

  // Hydrate autosaved project from IndexedDB once on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await loadProjectFromIndexedDb();
        if (!cancelled && saved) {
          loadProjectSnapshot(saved);
          setHighlightedGcodeMove(null);
          setAutosaveMeta('saved', saved.savedAt);
        }
      } finally {
        if (!cancelled) {
          hasHydratedRef.current = true;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadProjectSnapshot, setAutosaveMeta]);

  // Debounced IndexedDB autosave (500 ms) after initial hydration
  useEffect(() => {
    if (!hasHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      setAutosaveMeta('saving');
      const snap = useProjectStore.getState().getProjectSnapshot();
      void saveProjectToIndexedDb(snap).then((ok) => {
        setAutosaveMeta(ok ? 'saved' : 'error', ok ? snap.savedAt : undefined);
        if (ok) {
          dismissToast('autosave-error');
        } else {
          pushToast({
            id: 'autosave-error',
            severity: 'error',
            title: 'Browser autosave failed',
            description: 'Local storage may be full or restricted. Export a .ocf backup to avoid losing changes.',
            action: {
              label: 'Save .ocf',
              onClick: () => void handleExportProjectRef.current(),
            },
          });
        }
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [
    projectName,
    job,
    tools,
    templates,
    activeTemplateId,
    displayUnit,
    textParams,
    fontFamily,
    selectedContourIds,
    setAutosaveMeta,
  ]);

  // Flush pending autosave when hiding tab or closing page
  useEffect(() => {
    const flushSave = () => {
      if (!hasHydratedRef.current) return;
      const snap = useProjectStore.getState().getProjectSnapshot();
      void saveProjectToIndexedDb(snap);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushSave();
    };
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushSave);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    if (!workerRef.current) return;
    computeReqIdRef.current += 1;
    const msg: WorkerRequest = {
      type: 'compute',
      requestId: computeReqIdRef.current,
      job,
      includeSimulation: true,
    };
    workerRef.current.postMessage(msg);
  }, [job]);

  const handleImportSvgClick = () => {
    fileInputRef.current?.click();
  };

  const handleSvgFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !workerRef.current) return;

    try {
      const svgText = await file.text();
      svgReqIdRef.current += 1;
      pushToast({
        id: 'import-svg',
        severity: 'info',
        title: `Importing ${file.name}...`,
        durationMs: null,
      });
      const msg: WorkerRequest = {
        type: 'import_svg',
        requestId: svgReqIdRef.current,
        svgText,
        stockWidthMm: job.stockWidthMm,
        stockHeightMm: job.stockHeightMm,
        marginMm: 10,
        curveToleranceMm: 0.05,
      };
      workerRef.current.postMessage(msg);
    } catch {
      pushToast({
        id: 'import-svg',
        severity: 'error',
        title: `Failed to read ${file.name}`,
      });
    }
  };

  const handleDxfFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !workerRef.current) return;

    try {
      const dxfText = await file.text();
      dxfReqIdRef.current += 1;
      pushToast({
        id: 'import-dxf',
        severity: 'info',
        title: `Importing ${file.name}...`,
        durationMs: null,
      });
      const msg: WorkerRequest = {
        type: 'import_dxf',
        requestId: dxfReqIdRef.current,
        dxfText,
        stockWidthMm: job.stockWidthMm,
        stockHeightMm: job.stockHeightMm,
        marginMm: 10,
        curveToleranceMm: 0.05,
        joinToleranceMm: 0.05,
      };
      workerRef.current.postMessage(msg);
    } catch {
      pushToast({
        id: 'import-dxf',
        severity: 'error',
        title: `Failed to read ${file.name}`,
      });
    }
  };

  const handleTraceBitmap = (
    width: number,
    height: number,
    rgbaBuffer: ArrayBuffer,
    params: Partial<BitmapTraceParams>,
    filename: string
  ) => {
    if (!workerRef.current) return;
    bitmapReqIdRef.current += 1;
    pushToast({
      id: 'import-bitmap',
      severity: 'info',
      title: `Tracing ${filename}...`,
      durationMs: null,
    });
    const msg: WorkerRequest = {
      type: 'trace_bitmap',
      requestId: bitmapReqIdRef.current,
      width,
      height,
      rgbaBuffer,
      params,
      stockWidthMm: job.stockWidthMm,
      stockHeightMm: job.stockHeightMm,
    };
    workerRef.current.postMessage(msg, [rgbaBuffer]);
  };

  const handleImportHeightmap = (
    fileBuffer: ArrayBuffer,
    options: HeightmapLoadOptions,
    filename: string
  ) => {
    if (!workerRef.current) return;
    heightmapReqIdRef.current += 1;
    lastHeightmapFilenameRef.current = filename;
    pushToast({
      id: 'import-heightmap',
      severity: 'info',
      title: `Decoding ${filename}...`,
      durationMs: null,
    });
    const msg: WorkerRequest = {
      type: 'import_heightmap',
      requestId: heightmapReqIdRef.current,
      fileBuffer,
      options,
    };
    workerRef.current.postMessage(msg, [fileBuffer]);
  };

  const handleFontFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !workerRef.current) return;

    try {
      fontReqIdRef.current += 1;
      pushToast({
        id: 'load-font',
        severity: 'info',
        title: `Loading font ${file.name}...`,
        durationMs: null,
      });
      if (file.name.toLowerCase().endsWith('.cxf')) {
        const cxfText = await file.text();
        const msg: WorkerRequest = {
          type: 'load_font',
          requestId: fontReqIdRef.current,
          cxfText,
          cxfFilename: file.name,
        };
        workerRef.current.postMessage(msg);
      } else {
        const fontBuffer = await file.arrayBuffer();
        const msg: WorkerRequest = {
          type: 'load_font',
          requestId: fontReqIdRef.current,
          fontBuffer,
        };
        workerRef.current.postMessage(msg, [fontBuffer]);
      }
    } catch {
      pushToast({
        id: 'load-font',
        severity: 'error',
        title: `Failed to load ${file.name}`,
      });
    }
  };

  const handleSelectBuiltinFont = (builtinPreset: 'block' | 'hershey_stick') => {
    if (!workerRef.current) return;
    fontReqIdRef.current += 1;
    const msg: WorkerRequest = {
      type: 'load_font',
      requestId: fontReqIdRef.current,
      builtinPreset,
    };
    workerRef.current.postMessage(msg);
  };

  const handleApplyText = () => {
    if (!workerRef.current) return;
    textReqIdRef.current += 1;
    const msg: WorkerRequest = {
      type: 'render_text',
      requestId: textReqIdRef.current,
      params: textParams,
      stockWidthMm: job.stockWidthMm,
      stockHeightMm: job.stockHeightMm,
    };
    workerRef.current.postMessage(msg);
  };

  const handleExportProject = async () => {
    const json = exportProjectJson();
    const suggestedName = buildProjectFilename(projectName);
    const result = await saveTextFileWithDialog({
      suggestedName,
      content: json,
      mimeType: 'application/json',
      description: 'OpenCarveForge Project (.ocf)',
      extensions: [PROJECT_FILE_EXTENSION],
    });
    if (result.status === 'cancelled') {
      pushToast({ severity: 'info', title: 'Project save cancelled' });
      return;
    }
    pushToast({ severity: 'success', title: `Saved ${result.filename}` });
  };
  handleExportProjectRef.current = handleExportProject;

  const handleImportProjectFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const json = await file.text();
      const snapshot = importProjectJson(json);
      setHighlightedGcodeMove(null);
      if (!snapshot.job.heightmap) {
        setLastHeightmapMeta(null);
      }
      pushToast({ severity: 'success', title: `Opened project: ${snapshot.name}` });
      const customPost = countCustomPostGcodeLines(snapshot.job.postProcessor);
      if (customPost.totalLines > 0) {
        const parts: string[] = [];
        if (customPost.preambleLines > 0) {
          parts.push(
            `${customPost.preambleLines} preamble line${customPost.preambleLines === 1 ? '' : 's'}`
          );
        }
        if (customPost.postambleLines > 0) {
          parts.push(
            `${customPost.postambleLines} postamble line${customPost.postambleLines === 1 ? '' : 's'}`
          );
        }
        pushToast({
          id: 'imported-custom-gcode',
          severity: 'warning',
          title: 'Imported project contains custom G-code',
          description: `Includes ${parts.join(' and ')}. Review before exporting or cutting.`,
          durationMs: null,
          action: {
            label: 'Review Post-Processor',
            onClick: () => {
              setLayoutPrefs((prev) => ({
                ...prev,
                sidebarCollapsed: false,
                sidebarTab: 'export',
                collapsedSections: {
                  ...prev.collapsedSections,
                  post: false,
                },
              }));
            },
          },
        });
      } else {
        dismissToast('imported-custom-gcode');
      }
      const ok = await saveProjectToIndexedDb(useProjectStore.getState().getProjectSnapshot());
      setAutosaveMeta(ok ? 'saved' : 'error', ok ? snapshot.savedAt : undefined);
      if (!ok) {
        pushToast({
          id: 'autosave-error',
          severity: 'error',
          title: 'Browser autosave failed',
          description: 'Project opened, but IndexedDB autosave could not persist it.',
          action: { label: 'Save .ocf', onClick: () => void handleExportProjectRef.current() },
        });
      }
    } catch (err) {
      pushToast({
        severity: 'error',
        title: err instanceof Error ? `Project import failed: ${err.message}` : 'Invalid .ocf project file',
        description: 'Verify that the selected file is a valid OpenCarveForge (.ocf) JSON file.',
      });
    }
  };

  const handleResetProject = () => {
    resetProject();
    dismissToast('imported-custom-gcode');
    setHighlightedGcodeMove(null);
    setLastHeightmapMeta(null);
    setShowSaveToolForm(false);
    void clearProjectFromIndexedDb();
    pushToast({ severity: 'info', title: 'Started new project' });
  };

  const handleLoadExampleProject = async (example: ExampleProjectMeta) => {
    try {
      const snapshot = await loadExampleProjectSnapshot(example.id);
      loadProjectSnapshot(snapshot);
      dismissToast('imported-custom-gcode');
      setHighlightedGcodeMove(null);
      setLastHeightmapMeta(null);
      setShowSaveToolForm(false);
      setActiveView(example.defaultView);
      const ok = await saveProjectToIndexedDb(useProjectStore.getState().getProjectSnapshot());
      setAutosaveMeta(ok ? 'saved' : 'error', ok ? snapshot.savedAt : undefined);
      pushToast({
        severity: 'success',
        title: `Loaded example: ${example.title}`,
        description: `${example.modeLabel} · ${example.recommendedTools}`,
        action: { label: 'Open Guide', href: getDocsUrl(example.docsPath) },
      });
    } catch (err) {
      pushToast({
        severity: 'error',
        title:
          err instanceof Error
            ? `Failed to load example: ${err.message}`
            : `Failed to load ${example.filename}`,
      });
    }
  };

  const handleDownloadExampleProject = async (example: ExampleProjectMeta) => {
    try {
      const rawJson = await loadExampleProjectRawJson(example.id);
      const result = await saveTextFileWithDialog({
        suggestedName: example.filename,
        content: rawJson,
        mimeType: 'application/json',
        description: 'OpenCarveForge Example Project (.ocf)',
        extensions: [PROJECT_FILE_EXTENSION],
      });
      if (result.status === 'cancelled') {
        pushToast({ severity: 'info', title: 'Example download cancelled' });
        return;
      }
      pushToast({ severity: 'success', title: `Downloaded ${result.filename}` });
    } catch (err) {
      pushToast({
        severity: 'error',
        title:
          err instanceof Error
            ? `Failed to download example: ${err.message}`
            : `Failed to download ${example.filename}`,
      });
    }
  };

  const handleSaveCustomTool = () => {
    const cleanName = customToolName.trim() || `${job.tool.name} Custom`;
    const newTool = {
      ...job.tool,
      id: `custom-${Date.now().toString(36)}`,
      name: cleanName,
    };
    upsertTool(newTool);
    setShowSaveToolForm(false);
    setCustomToolName('');
    pushToast({
      severity: 'success',
      title: `Saved custom tool: ${cleanName}`,
      description: 'Added to your default tool library for future projects.',
    });
  };

  const handleSaveToolAsDefault = () => {
    saveToolAsDefault(job.tool);
    pushToast({
      severity: 'success',
      title: `Saved default settings: ${job.tool.name}`,
      description: 'New projects will start with these bit parameters.',
    });
  };

  const handleResetToolDefault = () => {
    const toolName = job.tool.name;
    resetToolToFactoryDefault(job.tool.id);
    pushToast({
      severity: 'info',
      title: `Reset to factory defaults: ${toolName}`,
    });
  };

  const handleExportToolLibrary = async () => {
    try {
      const json = exportToolLibraryJson();
      const result = await saveTextFileWithDialog({
        suggestedName: 'opencarveforge-tools.json',
        content: json,
        mimeType: 'application/json',
        description: 'OpenCarveForge Tool Library (.json)',
        extensions: ['.json'],
      });
      if (result.status === 'cancelled') return;
      pushToast({
        severity: 'success',
        title: `Exported tool library (${tools.length} bits)`,
        description: result.filename,
      });
    } catch (err) {
      pushToast({
        severity: 'error',
        title: err instanceof Error ? err.message : 'Failed to export tool library.',
      });
    }
  };

  const handleImportToolLibraryChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      if (file.size > MAX_TOOL_LIBRARY_JSON_BYTES) {
        throw new Error(
          `Tool library file exceeds maximum allowed size (${Math.round(MAX_TOOL_LIBRARY_JSON_BYTES / (1024 * 1024))} MiB).`
        );
      }
      const raw = await file.text();
      const imported = importToolLibraryJson(raw);
      pushToast({
        severity: 'success',
        title: `Imported ${imported.length} tool preset(s)`,
        description: `${file.name} — saved as your default tool library.`,
      });
    } catch (err) {
      pushToast({
        severity: 'error',
        title: err instanceof Error ? err.message : 'Failed to import tool library.',
        description: file.name,
      });
    }
  };

  const handleSaveSingleNc = async (suggestedName: string, content: string) => {
    const result = await saveTextFileWithDialog({
      suggestedName,
      content,
      mimeType: 'text/plain',
      description: 'GRBL G-Code (.nc)',
      extensions: ['.nc'],
    });
    if (result.status === 'cancelled') {
      pushToast({ severity: 'info', title: 'G-code export cancelled' });
      return;
    }
    pushToast({
      severity: 'success',
      title: `Saved ${result.filename}`,
      action: { label: 'Inspect G-Code', onClick: () => setShowGcodeModal(true) },
    });
  };

  const handleDownloadNc = async () => {
    if (job.multiToolOutputMode === 'separate' && stepFiles.length > 0) {
      const result = await saveMultipleTextFilesWithDialog({
        files: stepFiles.map((sf) => ({
          filename: applyProjectNameToStepFilename(sf.filename, projectName),
          content: sf.gcode,
        })),
        mimeType: 'text/plain',
        description: 'GRBL G-Code (.nc)',
        extensions: ['.nc'],
      });
      if (result.status === 'cancelled') {
        pushToast({ severity: 'info', title: 'G-code export cancelled' });
        return;
      }
      pushToast({
        severity: 'success',
        title: result.directoryName
          ? `Saved ${result.savedCount} .nc file(s) to ${result.directoryName}`
          : `Saved ${result.savedCount} .nc file(s)`,
        action: { label: 'Inspect G-Code', onClick: () => setShowGcodeModal(true) },
      });
      return;
    }
    await handleSaveSingleNc(
      buildSingleNcFilename(activeTemplateId ?? job.mode, projectName),
      gcode
    );
  };

  const uLabel = unitLabel(displayUnit);
  const fLabel = feedUnitLabel(displayUnit);
  const lenStep = displayUnit === 'in' ? 0.01 : 0.5;
  const fineStep = displayUnit === 'in' ? 0.005 : 0.1;
  const feedStep = displayUnit === 'in' ? 2 : 50;

  const toDisp = (mm: number) => mmToDisplay(mm, displayUnit);
  const fromDisp = (val: string, minMm = 0) =>
    Math.max(minMm, displayToMm(Number(val) || 0, displayUnit));

  const tabsEnabled = Boolean(
    job.profileTabs &&
      (job.profileTabs.tabCount > 0 || (job.profileTabs.manualTabs?.length ?? 0) > 0)
  );
  const hasMultiOpStack = Boolean(job.operations && job.operations.length > 0);
  const activeModes: OperationMode[] = hasMultiOpStack
    ? job.operations!.filter((op) => op.enabled !== false).map((op) => op.mode)
    : [job.mode];
  const isSingleInlay = !hasMultiOpStack && job.mode.startsWith('inlay_');
  const usesVectors = activeModes.some((m) => m !== 'relief');
  const usesArcFitting = activeModes.some((m) => m !== 'relief');
  const usesHelicalEntry = activeModes.some((m) => m === 'pocket' || m === 'profile');
  const showStockMaxDepth = !hasMultiOpStack && !isSingleInlay;
  const showStepover = job.mode !== 'profile';

  const isCustomTool = !isBuiltinToolId(job.tool.id);
  const savedDefaultTool = useMemo(
    () => defaultTools.find((t) => t.id === job.tool.id),
    [defaultTools, job.tool.id]
  );
  const isToolModifiedFromDefault =
    !savedDefaultTool || !areToolsEquivalent(job.tool, savedDefaultTool);
  const isBuiltinModifiedFromFactory =
    !isCustomTool &&
    (isToolModifiedFromFactoryDefault(job.tool) ||
      (savedDefaultTool ? isToolModifiedFromFactoryDefault(savedDefaultTool) : false));
  const { recommendedTools, otherTools } = useMemo(() => {
    const rec: typeof tools = [];
    const other: typeof tools = [];
    for (const t of tools) {
      if (isToolRecommendedForMode(t.type, job.mode)) rec.push(t);
      else other.push(t);
    }
    return { recommendedTools: rec, otherTools: other };
  }, [tools, job.mode]);
  const isCurrentToolRecommended = isToolRecommendedForMode(job.tool.type, job.mode);
  const savedTimeLabel = formatSavedTime(lastSavedAt);

  const visibleContours = useMemo(
    () => getVisibleContours(job.contours, job.layers),
    [job.contours, job.layers]
  );
  const preview3DContours = useMemo(() => {
    if (
      !hasMultiOpStack &&
      (job.mode === 'vcarve' || job.mode === 'pocket') &&
      job.invertRaised?.enabled
    ) {
      const frame = buildInvertFrameContour(visibleContours, job.invertRaised);
      return frame ? [frame, ...visibleContours] : visibleContours;
    }
    return visibleContours;
  }, [hasMultiOpStack, job.mode, job.invertRaised, visibleContours]);
  const hasClosedVisibleContours = useMemo(
    () => visibleContours.some((c) => c.closed !== false && c.points.length >= 3),
    [visibleContours]
  );
  const isVOrTapered = job.tool.type === 'vbit' || job.tool.type === 'tapered_ballnose';
  const gcodeLineCount = gcode ? gcode.trim().split('\n').length : 0;
  const resolvedPost = resolvePostProcessorConfig(job.postProcessor);
  const isPostCustomized =
    resolvedPost.preamble.trim().length > 0 ||
    resolvedPost.postamble.trim().length > 0 ||
    resolvedPost.spindleDwellSec > 0 ||
    resolvedPost.coolantMode !== 'none' ||
    resolvedPost.rapidRateXMmMin !== DEFAULT_POST_PROCESSOR.rapidRateXMmMin ||
    resolvedPost.rapidRateYMmMin !== DEFAULT_POST_PROCESSOR.rapidRateYMmMin ||
    resolvedPost.rapidRateZMmMin !== DEFAULT_POST_PROCESSOR.rapidRateZMmMin;
  const postBadge = (() => {
    const parts: string[] = [];
    if (resolvedPost.coolantMode === 'm7') parts.push('M7');
    else if (resolvedPost.coolantMode === 'm8') parts.push('M8');
    else if (resolvedPost.coolantMode === 'both') parts.push('M7+M8');
    if (resolvedPost.spindleDwellSec > 0) parts.push(`${resolvedPost.spindleDwellSec}s`);
    if (resolvedPost.preamble.trim() || resolvedPost.postamble.trim()) parts.push('Custom');
    if (parts.length > 0) return parts.join(' · ');
    return isPostCustomized ? 'Rapids' : 'Defaults';
  })();

  useEffect(() => {
    saveWorkspaceLayoutPrefs(layoutPrefs);
  }, [layoutPrefs]);

  const { sidebarCollapsed, sidebarTab, splitRatio, collapsedSections } = layoutPrefs;
  const isSectionCollapsed = (id: SidebarSectionId) => Boolean(collapsedSections[id]);
  const toggleSection = (id: SidebarSectionId) =>
    setLayoutPrefs((prev) => ({
      ...prev,
      collapsedSections: {
        ...prev.collapsedSections,
        [id]: !prev.collapsedSections[id],
      },
    }));
  const setSidebarCollapsed = (collapsed: boolean) =>
    setLayoutPrefs((prev) => ({ ...prev, sidebarCollapsed: collapsed }));
  const setSidebarTab = (tab: SidebarWorkflowTab) =>
    setLayoutPrefs((prev) => ({
      ...prev,
      sidebarTab: tab,
      collapsedSections:
        tab === 'export'
          ? { ...prev.collapsedSections, post: false }
          : prev.collapsedSections,
    }));
  const setSplitRatio = (ratio: number) =>
    setLayoutPrefs((prev) => ({ ...prev, splitRatio: ratio }));

  const accordionIds: SidebarSectionId[] = ['input', 'stock', 'tool', 'operationParams', 'post'];
  const allAccordionsCollapsed = accordionIds.every((id) => Boolean(collapsedSections[id]));
  const toggleAllAccordions = () => {
    const nextState = !allAccordionsCollapsed;
    setLayoutPrefs((prev) => ({
      ...prev,
      collapsedSections: {
        ...prev.collapsedSections,
        input: nextState,
        stock: nextState,
        tool: nextState,
        operationParams: nextState,
        post: nextState,
      },
    }));
  };

  const handleSplitPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsResizingSplit(true);
    const rect = splitContainerRef.current?.getBoundingClientRect();
    if (rect) {
      setSplitRatio(computeSplitRatioFromPointer(e.clientX, rect.left, rect.width));
    }
  };

  const handleSplitPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!isResizingSplit) return;
    const rect = splitContainerRef.current?.getBoundingClientRect();
    if (rect) {
      setSplitRatio(computeSplitRatioFromPointer(e.clientX, rect.left, rect.width));
    }
  };

  const handleSplitPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (!isResizingSplit) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsResizingSplit(false);
  };

  const handleSplitKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.01 : 0.05;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSplitRatio(nudgeSplitRatio(splitRatio, -step));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSplitRatio(nudgeSplitRatio(splitRatio, step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSplitRatio(MIN_SPLIT_RATIO);
    } else if (e.key === 'End') {
      e.preventDefault();
      setSplitRatio(MAX_SPLIT_RATIO);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSplitRatio(DEFAULT_SPLIT_RATIO);
    }
  };

  const handleToggleToolVisibility = (toolId: string) => {
    setHiddenToolIds((prev) => {
      const next = new Set(prev);
      if (next.has(toolId)) next.delete(toolId);
      else next.add(toolId);
      return next;
    });
  };

  const handleShowAllTools = () => {
    setHiddenToolIds((prev) => (prev.size === 0 ? prev : new Set()));
  };

  const handlePreFlightWarningClick = (warning: PreFlightWarning) => {
    setLayoutPrefs((prev) => ({
      ...prev,
      sidebarCollapsed: false,
      sidebarTab: warning.targetTab,
      collapsedSections: {
        ...prev.collapsedSections,
        [warning.targetSection]: false,
      },
    }));
  };

  const showSection = (id: SidebarSectionId) => isSectionVisibleInTab(id, sidebarTab);
  const inputSummaryBadge =
    job.mode === 'relief' && job.heightmap
      ? `${job.heightmap.width}×${job.heightmap.height}`
      : `${job.contours.length} contour${job.contours.length === 1 ? '' : 's'}`;
  const splitLeftPct = Math.round(splitRatio * 100);

  return (
    <div className={`flex h-full w-full overflow-hidden ${isResizingSplit ? 'select-none' : ''}`}>
      {/* Left Sidebar Controls */}
      {!sidebarCollapsed && (
      <aside className="w-[360px] shrink-0 border-r border-slate-800 bg-slate-900 p-3.5 flex flex-col gap-3 overflow-y-auto overflow-x-hidden">
        {/* Header + Unit Toggle + Collapse */}
        <div className="flex items-center justify-between gap-1.5 border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <Layers className="h-4 w-4 shrink-0 text-sky-400" />
            <h1 className="font-semibold text-sm tracking-tight whitespace-nowrap">OpenCarveForge</h1>
            <span
              className="shrink-0 rounded border border-slate-700 bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-400"
              title="OpenCarveForge release version"
            >
              {__APP_VERSION__}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <div className="flex rounded border border-slate-700 bg-slate-950 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setDisplayUnit('mm')}
                className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition ${
                  displayUnit === 'mm' ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                mm
              </button>
              <button
                type="button"
                onClick={() => setDisplayUnit('in')}
                className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition ${
                  displayUnit === 'in' ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                in
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar for full-screen viewport inspection"
              className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 p-1 text-slate-300 hover:text-white transition"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Project Persistence & Autosave Bar */}
        <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950/60 p-2">
          <input
            ref={projectFileInputRef}
            type="file"
            accept=".ocf,.ovc.json,.json,application/json"
            onChange={handleImportProjectFileChange}
            className="hidden"
          />
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              aria-label="Project name"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Project name"
              className="min-w-0 flex-1 rounded bg-slate-900 border border-slate-700/80 px-2 py-1 text-xs font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <span
              className={`shrink-0 text-[10px] font-mono ${
                autosaveStatus === 'error'
                  ? 'text-amber-400'
                  : autosaveStatus === 'saving'
                    ? 'text-sky-400'
                    : 'text-slate-500'
              }`}
              title="Browser IndexedDB autosave status"
            >
              {autosaveStatus === 'saving'
                ? 'Saving…'
                : autosaveStatus === 'error'
                  ? 'Unsaved'
                  : savedTimeLabel
                    ? `Saved ${savedTimeLabel}`
                    : 'Local'}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            <button
              type="button"
              onClick={() => void handleExportProject()}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1 text-[11px] font-medium text-slate-100 transition"
              title="Save full project (.ocf) via native Save dialog including contours, heightmaps, custom tools, and settings"
            >
              <Save className="h-3 w-3 text-sky-400" />
              Save
            </button>
            <button
              type="button"
              onClick={() => projectFileInputRef.current?.click()}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1 text-[11px] font-medium text-slate-100 transition"
              title="Open a saved .ocf project file"
            >
              <FolderOpen className="h-3 w-3 text-amber-400" />
              Open
            </button>
            <button
              type="button"
              onClick={() => setShowExamplesModal(true)}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1 text-[11px] font-medium text-sky-300 transition"
              title="Browse built-in starter example projects (.ocf)"
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              Demos
            </button>
            <button
              type="button"
              onClick={handleResetProject}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1 text-[11px] font-medium text-slate-300 transition"
              title="Start a fresh default project and clear IndexedDB autosave"
            >
              <RotateCcw className="h-3 w-3 text-slate-400" />
              Reset
            </button>
          </div>
        </div>

        {/* Workflow Stage Tabs + Collapse/Expand All */}
        <div className="flex items-center gap-1.5">
          <div
            role="tablist"
            aria-label="Sidebar workflow sections"
            className="grid flex-1 grid-cols-4 gap-0.5 rounded border border-slate-800 bg-slate-950 p-0.5"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'design', label: 'Design' },
                { id: 'toolpath', label: 'Toolpath' },
                { id: 'export', label: 'Export' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={sidebarTab === tab.id}
                onClick={() => setSidebarTab(tab.id)}
                className={`rounded px-1.5 py-1 text-[11px] font-medium transition ${
                  sidebarTab === tab.id
                    ? 'bg-sky-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {sidebarTab === 'all' && (
            <button
              type="button"
              onClick={toggleAllAccordions}
              aria-label={allAccordionsCollapsed ? 'Expand all sidebar sections' : 'Collapse all sidebar sections'}
              title={allAccordionsCollapsed ? 'Expand all sections' : 'Collapse all sections'}
              className="shrink-0 rounded border border-slate-800 bg-slate-950 hover:bg-slate-800 p-1.5 text-slate-400 hover:text-slate-200 transition"
            >
              {allAccordionsCollapsed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>

        {/* Geometry Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".svg,image/svg+xml"
          onChange={handleSvgFileChange}
          className="hidden"
        />
        <input
          ref={dxfInputRef}
          type="file"
          accept=".dxf,application/dxf,image/vnd.dxf"
          onChange={handleDxfFileChange}
          className="hidden"
        />
        <input
          ref={fontInputRef}
          type="file"
          accept=".ttf,.otf,.woff,.cxf"
          onChange={handleFontFileChange}
          className="hidden"
        />
        {showSection('input') && (
          <CollapsibleSection
            title="Geometry & Relief Input"
            icon={<Upload className="h-3.5 w-3.5 text-sky-400" />}
            collapsed={isSectionCollapsed('input')}
            onToggle={() => toggleSection('input')}
            badge={<span className="font-mono text-[10px] text-slate-400">{inputSummaryBadge}</span>}
          >
            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between">
                <label className="block text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                  2D Vectors
                </label>
                <label className="flex items-center gap-1 text-[11px] text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={appendImports}
                    onChange={(e) => setAppendImports(e.target.checked)}
                  />
                  <span>Append to stock</span>
                </label>
              </div>
          <div className="grid grid-cols-4 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setShowTextEditor((v) => !v);
                setShowBitmapTracer(false);
                setShowHeightmapLoader(false);
              }}
              className={`flex items-center justify-center gap-1 rounded border px-1.5 py-1.5 text-xs font-medium transition ${
                showTextEditor
                  ? 'bg-sky-600/30 border-sky-500 text-sky-200'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-100'
              }`}
            >
              <Type className="h-3.5 w-3.5 text-sky-400" />
              Text
            </button>
            <button
              type="button"
              onClick={handleImportSvgClick}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1.5 text-xs font-medium text-slate-100 transition"
            >
              <Upload className="h-3.5 w-3.5 text-sky-400" />
              SVG
            </button>
            <button
              type="button"
              onClick={() => dxfInputRef.current?.click()}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1.5 text-xs font-medium text-slate-100 transition"
              title="Import ASCII .dxf CAD vector drawing"
            >
              <FileCode2 className="h-3.5 w-3.5 text-amber-400" />
              DXF
            </button>
            <button
              type="button"
              onClick={() => {
                setShowBitmapTracer((v) => !v);
                setShowTextEditor(false);
                setShowHeightmapLoader(false);
              }}
              className={`flex items-center justify-center gap-1 rounded border px-1.5 py-1.5 text-xs font-medium transition ${
                showBitmapTracer
                  ? 'bg-emerald-600/30 border-emerald-500 text-emerald-200'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-100'
              }`}
              title="Trace PNG/JPG black-and-white artwork into closed CNC contours"
            >
              <ImageIcon className="h-3.5 w-3.5 text-emerald-400" />
              Trace
            </button>
          </div>
          <div className="space-y-1">
            <span className="block text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
              3D Relief Input
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setShowHeightmapLoader((v) => !v);
                  setShowTextEditor(false);
                  setShowBitmapTracer(false);
                }}
                className={`flex items-center justify-center gap-1 rounded border px-2 py-1.5 text-xs font-medium transition ${
                  showHeightmapLoader
                    ? 'bg-amber-600/30 border-amber-500 text-amber-200'
                    : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-100'
                }`}
                title="Load 16-bit grayscale PNG or 16/32-bit TIFF heightmap directly for 3D relief carving"
              >
                <Mountain className="h-3.5 w-3.5 text-amber-400" />
                16-bit PNG/TIFF
              </button>
              <StlHeightmapLoader
                stockWidthMm={job.stockWidthMm}
                stockHeightMm={job.stockHeightMm}
                reliefDepthMm={job.maxCutDepthMm}
                onHeightmapLoaded={(grid) => setHeightmap(grid)}
              />
            </div>
          </div>

          {showBitmapTracer && (
            <BitmapTracePanel
              displayUnit={displayUnit}
              stockWidthMm={job.stockWidthMm}
              onTrace={handleTraceBitmap}
            />
          )}

          {showHeightmapLoader && (
            <HeightmapLoaderPanel
              displayUnit={displayUnit}
              stockWidthMm={job.stockWidthMm}
              stockHeightMm={job.stockHeightMm}
              defaultReliefDepthMm={job.maxCutDepthMm}
              lastDecoded={lastHeightmapMeta}
              onImportHeightmap={handleImportHeightmap}
            />
          )}

          {showTextEditor && (
            <div className="space-y-2 rounded border border-sky-900/60 bg-slate-950/80 p-3">
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-medium text-sky-400">Text Engraving</span>
                <button
                  type="button"
                  onClick={() => fontInputRef.current?.click()}
                  className="rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-0.5 text-[11px] text-slate-200 transition"
                  title="Upload a TrueType (.ttf/.otf/.woff) outline font or a single-line stick font (.cxf)"
                >
                  Load .ttf/.cxf
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[10px]">
                <button
                  type="button"
                  onClick={() => handleSelectBuiltinFont('block')}
                  className={`rounded border px-1.5 py-1 font-medium transition ${
                    !isSingleLineFont
                      ? 'border-sky-500 bg-sky-600/30 text-sky-200'
                      : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  Outline (Block)
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectBuiltinFont('hershey_stick')}
                  className={`rounded border px-1.5 py-1 font-medium transition ${
                    isSingleLineFont
                      ? 'border-emerald-500 bg-emerald-600/30 text-emerald-200'
                      : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                  title="Single-line Hershey Simplex stick font for fast centerline scoring without double-wall outlines"
                >
                  Single-Line (Hershey)
                </button>
              </div>
              <div className="flex items-center justify-between gap-1.5 text-[11px] text-slate-400">
                <span className="truncate">Font: {fontFamily}</span>
                {isSingleLineFont && (
                  <span className="shrink-0 rounded border border-emerald-700/70 bg-emerald-950/50 px-1.5 py-0.2 text-[9px] font-medium text-emerald-300">
                    Single-Line
                  </span>
                )}
              </div>
              {isSingleLineFont && (
                <div className="text-[10px] text-emerald-300/80 leading-snug">
                  Centerline scoring (no double walls). Use V-Carve or Profile mode; groove depth is set by Max Depth.
                </div>
              )}
              <textarea
                rows={2}
                value={textParams.text}
                onChange={(e) => setTextParams({ text: e.target.value })}
                placeholder="Type text to engrave..."
                className="w-full rounded bg-slate-800 border border-slate-700 px-2 py-1 text-xs text-slate-100 font-mono"
              />
              <div className="grid grid-cols-3 gap-1.5">
                <label className="block text-[11px] text-slate-400">
                  <span>Height ({uLabel})</span>
                  <input
                    type="number"
                    step={lenStep}
                    value={toDisp(textParams.fontHeightMm)}
                    onChange={(e) => setTextParams({ fontHeightMm: fromDisp(e.target.value, 2) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Line Sp.</span>
                  <input
                    type="number"
                    step="0.05"
                    value={textParams.lineSpacingRatio}
                    onChange={(e) =>
                      setTextParams({ lineSpacingRatio: Math.max(0.8, Number(e.target.value) || 1.35) })
                    }
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Char ({uLabel})</span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(textParams.charSpacingMm)}
                    onChange={(e) =>
                      setTextParams({
                        charSpacingMm: displayToMm(Number(e.target.value) || 0, displayUnit),
                      })
                    }
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-[11px] text-slate-400">
                  <span>Align</span>
                  <select
                    value={textParams.align}
                    onChange={(e) => setTextParams({ align: e.target.value as TextAlign })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-slate-100"
                  >
                    <option value="left">Left</option>
                    <option value="center">Center</option>
                    <option value="right">Right</option>
                  </select>
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Rotate (°)</span>
                  <input
                    type="number"
                    step="5"
                    value={textParams.rotationDeg ?? 0}
                    onChange={(e) => setTextParams({ rotationDeg: Number(e.target.value) || 0 })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-[11px] text-slate-400">
                  <span>Arc Radius ({uLabel})</span>
                  <input
                    type="number"
                    step={lenStep}
                    value={toDisp(textParams.arcRadiusMm ?? 0)}
                    onChange={(e) => setTextParams({ arcRadiusMm: fromDisp(e.target.value, 0) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Arc Side</span>
                  <select
                    value={textParams.arcPlacement ?? 'top'}
                    onChange={(e) =>
                      setTextParams({ arcPlacement: e.target.value as 'top' | 'bottom' })
                    }
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-slate-100"
                  >
                    <option value="top">Top Arch</option>
                    <option value="bottom">Bottom Bowl</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-[11px] text-slate-400">
                  <span>Border</span>
                  <select
                    value={textParams.borderShape ?? 'none'}
                    onChange={(e) =>
                      setTextParams({ borderShape: e.target.value as TextBorderShape })
                    }
                    title="Adds an engraved centerline border groove around the text without pocketing the interior or inverting letters"
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-slate-100"
                  >
                    <option value="none">None</option>
                    <option value="box">Box</option>
                    <option value="circle">Circle</option>
                  </select>
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Margin ({uLabel})</span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(textParams.borderMarginMm ?? 6)}
                    onChange={(e) => setTextParams({ borderMarginMm: fromDisp(e.target.value, 1) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={handleApplyText}
                className="w-full rounded bg-sky-600 hover:bg-sky-500 px-2.5 py-1.5 text-xs font-medium text-white transition"
              >
                Generate Text Contours
              </button>
            </div>
          )}
            </div>
          </CollapsibleSection>
        )}

        {/* Stock & Machine Setup */}
        {showSection('stock') && (
          <CollapsibleSection
            title={`Stock & Machine (${uLabel})`}
            icon={<Sliders className="h-3.5 w-3.5 text-sky-400" />}
            collapsed={isSectionCollapsed('stock')}
            onToggle={() => toggleSection('stock')}
            badge={
              isSectionCollapsed('stock') ? (
                <span className="font-mono text-[10px] text-slate-400">
                  {toDisp(job.stockWidthMm)}×{toDisp(job.stockHeightMm)}×{toDisp(job.stockThicknessMm)}
                </span>
              ) : undefined
            }
          >
            <>
              <div className="grid grid-cols-3 gap-2">
                <label className="block text-[11px] text-slate-400">
                  <span>Width</span>
                  <input
                    type="number"
                    step={lenStep}
                    value={toDisp(job.stockWidthMm)}
                    onChange={(e) => setJob({ ...job, stockWidthMm: fromDisp(e.target.value, 5) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Height</span>
                  <input
                    type="number"
                    step={lenStep}
                    value={toDisp(job.stockHeightMm)}
                    onChange={(e) => setJob({ ...job, stockHeightMm: fromDisp(e.target.value, 5) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
                <label className="block text-[11px] text-slate-400">
                  <span>Thick</span>
                  <input
                    type="number"
                    step={lenStep}
                    value={toDisp(job.stockThicknessMm)}
                    onChange={(e) => setJob({ ...job, stockThicknessMm: fromDisp(e.target.value, 1) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
              </div>
              <div className={`grid ${showStockMaxDepth ? 'grid-cols-2' : 'grid-cols-1'} gap-2`}>
                <label className="block text-[11px] text-slate-400">
                  <span className="inline-flex items-center">
                    Safe Z ({uLabel})
                    <ParamTooltip param="safeZ" />
                  </span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(job.safeZMm)}
                    onChange={(e) => setJob({ ...job, safeZMm: fromDisp(e.target.value, 0.5) })}
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
                {showStockMaxDepth && (
                  <label className="block text-[11px] text-slate-400">
                    <span>Max Depth ({uLabel})</span>
                    <input
                      type="number"
                      step={fineStep}
                      value={toDisp(job.maxCutDepthMm)}
                      onChange={(e) => setJob({ ...job, maxCutDepthMm: fromDisp(e.target.value, 0.1) })}
                      className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                    />
                  </label>
                )}
              </div>
              <label className="flex justify-between items-center text-xs text-slate-300 pt-0.5">
                <span className="inline-flex items-center">
                  Work Origin (X0, Y0)
                  <ParamTooltip param="workOrigin" />
                </span>
                <select
                  value={job.origin ?? 'center'}
                  onChange={(e) => setJob({ ...job, origin: e.target.value as WorkOrigin })}
                  className="rounded bg-slate-800 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                >
                  <option value="bottom_left">Bottom-Left</option>
                  <option value="center">Center</option>
                  <option value="top_left">Top-Left</option>
                  <option value="bottom_right">Bottom-Right</option>
                  <option value="top_right">Top-Right</option>
                </select>
              </label>
              {(usesArcFitting || usesHelicalEntry) && (
                <div
                  className={`grid ${
                    usesArcFitting && usesHelicalEntry ? 'grid-cols-2' : 'grid-cols-1'
                  } gap-2 pt-1 border-t border-slate-800`}
                >
                  {usesArcFitting && (
                    <label
                      className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer"
                      title="Compress curved G1 chains into tangent G2/G3 circular arcs to shrink .nc files and smooth hardwood cuts"
                    >
                      <span>G2/G3 Arcs</span>
                      <input
                        type="checkbox"
                        checked={job.arcFitting?.enabled !== false}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            arcFitting: { ...job.arcFitting, enabled: e.target.checked },
                          })
                        }
                      />
                    </label>
                  )}
                  {usesHelicalEntry && (
                    <label
                      className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer"
                      title="Use 3D helical G2/G3 ramp entries for circular pockets and tight plunge zones"
                    >
                      <span className="inline-flex items-center">
                        Helical Entry
                        <ParamTooltip param="rampEntry" />
                      </span>
                      <input
                        type="checkbox"
                        checked={job.helicalEntry !== false}
                        onChange={(e) => setJob({ ...job, helicalEntry: e.target.checked })}
                      />
                    </label>
                  )}
                </div>
              )}

              {/* Two-Sided Job Flip & Alignment Dowel Pins */}
              <div className="space-y-2 pt-1.5 border-t border-slate-800">
                <label
                  className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer"
                  title="Enable symmetric dowel alignment pins and mirrored bottom-side machining for two-sided flips"
                >
                  <span className="font-medium">Two-Sided Job Flip</span>
                  <div className="flex items-center gap-1.5">
                    {job.twoSidedFlip?.enabled && (
                      <span className="rounded bg-sky-900/60 border border-sky-700/60 px-1.5 py-0.2 text-[9px] font-medium text-sky-200">
                        {job.twoSidedFlip.activeSide === 'bottom' ? 'Bottom (Mirrored)' : 'Top Side'}
                      </span>
                    )}
                    <input
                      type="checkbox"
                      checked={Boolean(job.twoSidedFlip?.enabled)}
                      onChange={(e) => {
                        const base = resolveTwoSidedFlipParams(job.twoSidedFlip ?? DEFAULT_TWO_SIDED_FLIP);
                        setJob({
                          ...job,
                          twoSidedFlip: { ...base, enabled: e.target.checked },
                        });
                      }}
                    />
                  </div>
                </label>

                {job.twoSidedFlip?.enabled && (() => {
                  const flip = resolveTwoSidedFlipParams(job.twoSidedFlip);
                  const updateFlip = (patch: Partial<typeof flip>) =>
                    setJob({ ...job, twoSidedFlip: { ...flip, ...patch } });
                  return (
                    <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950/60 p-2">
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="block text-[10px] text-slate-400">
                          <span>Flip Axis</span>
                          <select
                            value={flip.flipAxis}
                            onChange={(e) =>
                              updateFlip({ flipAxis: e.target.value as 'x' | 'y' })
                            }
                            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-100"
                          >
                            <option value="x">Left ↔ Right (X)</option>
                            <option value="y">Top ↔ Bottom (Y)</option>
                          </select>
                        </label>
                        <label className="block text-[10px] text-slate-400">
                          <span>Active Side</span>
                          <select
                            value={flip.activeSide}
                            onChange={(e) =>
                              updateFlip({ activeSide: e.target.value as 'top' | 'bottom' })
                            }
                            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-100"
                          >
                            <option value="top">Top Side</option>
                            <option value="bottom">Bottom (Mirrored)</option>
                          </select>
                        </label>
                      </div>
                      <label className="flex items-center justify-between text-[10px] text-slate-300 cursor-pointer">
                        <span>Emit Alignment Dowel Pin .nc Step</span>
                        <input
                          type="checkbox"
                          checked={flip.includeAlignmentPins}
                          onChange={(e) =>
                            updateFlip({ includeAlignmentPins: e.target.checked })
                          }
                        />
                      </label>
                      {flip.includeAlignmentPins && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="block text-[10px] text-slate-400">
                            <span>Pin Layout</span>
                            <select
                              value={flip.pinCount}
                              onChange={(e) =>
                                updateFlip({
                                  pinCount: Number(e.target.value) as 2 | 3 | 4,
                                })
                              }
                              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-100"
                            >
                              <option value={2}>2 Pins (Center)</option>
                              <option value={3}>3 Pins (Asymmetric)</option>
                              <option value={4}>4 Pins (Corners)</option>
                            </select>
                          </label>
                          <label className="block text-[10px] text-slate-400">
                            <span>Dowel Dia ({uLabel})</span>
                            <input
                              type="number"
                              step={fineStep}
                              value={toDisp(flip.pinDiameterMm)}
                              onChange={(e) =>
                                updateFlip({ pinDiameterMm: fromDisp(e.target.value, 1) })
                              }
                              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 tabular-nums"
                            />
                          </label>
                          <label className="block text-[10px] text-slate-400">
                            <span>Pin Depth ({uLabel})</span>
                            <input
                              type="number"
                              step={fineStep}
                              value={toDisp(flip.pinDepthMm)}
                              onChange={(e) =>
                                updateFlip({ pinDepthMm: fromDisp(e.target.value, 0.5) })
                              }
                              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 tabular-nums"
                            />
                          </label>
                          <label className="block text-[10px] text-slate-400">
                            <span>Edge Inset ({uLabel})</span>
                            <input
                              type="number"
                              step={fineStep}
                              value={toDisp(flip.pinInsetMm)}
                              onChange={(e) =>
                                updateFlip({ pinInsetMm: fromDisp(e.target.value, 2) })
                              }
                              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 tabular-nums"
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* XY Job Tiling for Oversized Stock */}
              <div className="space-y-2 pt-1.5 border-t border-slate-800">
                {(() => {
                  const tiling = resolveJobTilingParams(job.tiling ?? DEFAULT_JOB_TILING);
                  const tileCols = Math.max(
                    1,
                    Math.ceil((job.stockWidthMm - 1e-6) / tiling.tileWidthMm)
                  );
                  const tileRows = Math.max(
                    1,
                    Math.ceil((job.stockHeightMm - 1e-6) / tiling.tileHeightMm)
                  );
                  const updateTiling = (patch: Partial<typeof tiling>) =>
                    setJob({ ...job, tiling: { ...tiling, ...patch } });

                  return (
                    <>
                      <label
                        className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer"
                        title="Split oversized toolpaths into indexed XY tile .nc files for boards larger than your CNC bed"
                      >
                        <span className="font-medium">XY Job Tiling</span>
                        <div className="flex items-center gap-1.5">
                          {tiling.enabled && (
                            <span className="rounded bg-amber-900/50 border border-amber-700/60 px-1.5 py-0.2 font-mono text-[9px] text-amber-200 tabular-nums">
                              {tileCols}×{tileRows} tile{tileCols * tileRows === 1 ? '' : 's'}
                            </span>
                          )}
                          <input
                            type="checkbox"
                            checked={tiling.enabled}
                            onChange={(e) => updateTiling({ enabled: e.target.checked })}
                          />
                        </div>
                      </label>

                      {tiling.enabled && (
                        <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950/60 p-2">
                          <div className="grid grid-cols-3 gap-1.5">
                            <label className="block text-[10px] text-slate-400">
                              <span>Tile W ({uLabel})</span>
                              <input
                                type="number"
                                step={lenStep}
                                value={toDisp(tiling.tileWidthMm)}
                                onChange={(e) =>
                                  updateTiling({ tileWidthMm: fromDisp(e.target.value, 10) })
                                }
                                className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 tabular-nums"
                              />
                            </label>
                            <label className="block text-[10px] text-slate-400">
                              <span>Tile H ({uLabel})</span>
                              <input
                                type="number"
                                step={lenStep}
                                value={toDisp(tiling.tileHeightMm)}
                                onChange={(e) =>
                                  updateTiling({ tileHeightMm: fromDisp(e.target.value, 10) })
                                }
                                className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 tabular-nums"
                              />
                            </label>
                            <label className="block text-[10px] text-slate-400">
                              <span>Overlap ({uLabel})</span>
                              <input
                                type="number"
                                step={fineStep}
                                value={toDisp(tiling.overlapMm)}
                                onChange={(e) =>
                                  updateTiling({ overlapMm: fromDisp(e.target.value, 0) })
                                }
                                className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 tabular-nums"
                              />
                            </label>
                          </div>
                          <label className="flex items-center justify-between text-[10px] text-slate-300">
                            <span>Tile Origin</span>
                            <select
                              value={tiling.originMode}
                              onChange={(e) =>
                                updateTiling({
                                  originMode: e.target.value as 'per_tile' | 'stock',
                                })
                              }
                              className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100"
                            >
                              <option value="per_tile">Per-Tile (Slide Fence)</option>
                              <option value="stock">Global Stock Origin</option>
                            </select>
                          </label>
                          {tileCols === 1 && tileRows === 1 && (
                            <p className="text-[10px] text-slate-400">
                              Stock fits inside a single tile — reduce Tile W/H or enlarge Stock to split into multiple `.nc` tile files.
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </>
          </CollapsibleSection>
        )}

        {/* Layers & Contours Visibility / Grouping (2D/2.5D modes only) */}
        {usesVectors && showSection('layers') && <LayersPanel />}

        {/* Multi-Op Stack & Per-Operation Contour Subset Assignment */}
        {showSection('operations') && <OperationsStackPanel stepCount={stepFiles.length} />}

        {/* Single-Operation Controls */}
        {!hasMultiOpStack && (
          <>
            {showSection('operations') && (
              <div className="space-y-1.5">
                <label className="block text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Operation Mode
                </label>
                <select
                  value={job.mode}
                  onChange={(e) => setJob({ ...job, mode: e.target.value as OperationMode })}
                  className="w-full rounded bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="vcarve">V-Carve (Medial Axis)</option>
                  <option value="inlay_female_pocket">V-Carve Inlay (Female Pocket)</option>
                  <option value="inlay_male_plug">V-Carve Inlay (Mirrored Male Plug)</option>
                  <option value="pocket">2D Pocket (+ Rest Machining)</option>
                  <option value="profile">2D Profile Cutout (+ Tabs)</option>
                  <option value="relief">3D Relief Carving</option>
                </select>
              </div>
            )}

            {/* Full Tool Editor */}
            {showSection('tool') && (
              <CollapsibleSection
                title="Tool Geometry & Feeds"
                icon={<Wrench className="h-3.5 w-3.5 text-sky-400" />}
                collapsed={isSectionCollapsed('tool')}
                onToggle={() => toggleSection('tool')}
                badge={
                  isSectionCollapsed('tool') ? (
                    <span className="truncate max-w-[130px] text-[10px] text-slate-400">
                      {job.tool.name}
                    </span>
                  ) : undefined
                }
              >
                <>
                  <select
                    value={job.tool.id}
                    onChange={(e) => {
                      const selected = tools.find((t) => t.id === e.target.value);
                      if (selected) setJob({ ...job, tool: { ...selected } });
                    }}
                    className="w-full rounded bg-slate-800 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                  >
                    {recommendedTools.length > 0 && (
                      <optgroup label="Recommended for this mode">
                        {recommendedTools.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {otherTools.length > 0 && (
                      <optgroup label="Other Tools">
                        {otherTools.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>

                  {!isCurrentToolRecommended && recommendedTools[0] && (
                    <div className="flex items-center justify-between gap-2 rounded border border-amber-800/60 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-200">
                      <span className="truncate">
                        Tip: {recommendedTools[0].name} fits this mode better
                      </span>
                      <button
                        type="button"
                        onClick={() => setJob({ ...job, tool: { ...recommendedTools[0] } })}
                        className="shrink-0 rounded bg-amber-700/70 hover:bg-amber-600 px-1.5 py-0.5 font-medium text-white"
                      >
                        Switch
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-[11px] text-slate-400">
                      <span>Bit Type</span>
                      <select
                        value={job.tool.type}
                        onChange={(e) => updateTool({ type: e.target.value as ToolType })}
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-slate-100"
                      >
                        <option value="vbit">V-Bit</option>
                        <option value="endmill">End Mill</option>
                        <option value="tapered_ballnose">Tapered Ball</option>
                        <option value="surfacing">Surfacing</option>
                      </select>
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      <span>Diameter ({uLabel})</span>
                      <input
                        type="number"
                        step={fineStep}
                        value={toDisp(job.tool.diameterMm)}
                        onChange={(e) => updateTool({ diameterMm: fromDisp(e.target.value, 0.2) })}
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                  </div>

                  {isVOrTapered && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-[11px] text-slate-400">
                        <span>Angle (°)</span>
                        <input
                          type="number"
                          step="1"
                          value={job.tool.angleDeg ?? 60}
                          onChange={(e) =>
                            updateTool({ angleDeg: Math.max(1, Number(e.target.value) || 60) })
                          }
                          className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                        />
                      </label>
                      <label className="block text-[11px] text-slate-400">
                        <span>Tip Dia ({uLabel})</span>
                        <input
                          type="number"
                          step={fineStep}
                          value={toDisp(job.tool.tipDiameterMm ?? 0.1)}
                          onChange={(e) => updateTool({ tipDiameterMm: fromDisp(e.target.value, 0) })}
                          className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                        />
                      </label>
                    </div>
                  )}

                  <div className={`grid ${showStepover ? 'grid-cols-2' : 'grid-cols-1'} gap-2`}>
                    <label className="block text-[11px] text-slate-400">
                      <span>Stepdown ({uLabel})</span>
                      <input
                        type="number"
                        step={fineStep}
                        value={toDisp(job.tool.stepdownMm)}
                        onChange={(e) => updateTool({ stepdownMm: fromDisp(e.target.value, 0.1) })}
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                    {showStepover && (
                      <label className="block text-[11px] text-slate-400">
                        <span className="inline-flex items-center">
                          Stepover (%)
                          <ParamTooltip param="stepover" />
                        </span>
                        <input
                          type="number"
                          step="5"
                          min="5"
                          max="95"
                          value={Math.round(job.tool.stepoverRatio * 100)}
                          onChange={(e) =>
                            updateTool({
                              stepoverRatio: Math.max(0.05, Math.min(0.95, (Number(e.target.value) || 15) / 100)),
                            })
                          }
                          className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                        />
                      </label>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <label className="block text-[11px] text-slate-400">
                      <span>Feed ({fLabel})</span>
                      <input
                        type="number"
                        step={feedStep}
                        value={Math.round(toDisp(job.tool.feedRateMmMin))}
                        onChange={(e) => updateTool({ feedRateMmMin: fromDisp(e.target.value, 50) })}
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      <span>Plunge</span>
                      <input
                        type="number"
                        step={feedStep}
                        value={Math.round(toDisp(job.tool.plungeRateMmMin))}
                        onChange={(e) => updateTool({ plungeRateMmMin: fromDisp(e.target.value, 25) })}
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      <span>RPM</span>
                      <input
                        type="number"
                        step="500"
                        value={job.tool.spindleRpm}
                        onChange={(e) =>
                          updateTool({ spindleRpm: Math.max(1000, Number(e.target.value) || 16000) })
                        }
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                  </div>

                  {/* Tool Default & Custom Library Controls */}
                  <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                    {showSaveToolForm ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          value={customToolName}
                          onChange={(e) => setCustomToolName(e.target.value)}
                          placeholder="Custom tool name"
                          className="min-w-0 flex-1 rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-100"
                        />
                        <button
                          type="button"
                          onClick={handleSaveCustomTool}
                          className="rounded bg-sky-600 hover:bg-sky-500 px-2 py-1 text-[11px] font-medium text-white"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSaveToolForm(false)}
                          className="rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-300"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleSaveToolAsDefault}
                          title="Save these bit settings as the default for this tool across new projects"
                          className={`flex-1 flex items-center justify-center gap-1 rounded px-2 py-1 text-[11px] font-medium border transition ${
                            isToolModifiedFromDefault
                              ? 'bg-sky-950/70 hover:bg-sky-900/80 border-sky-700/80 text-sky-200'
                              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300'
                          }`}
                        >
                          <Save className="h-3 w-3" />
                          Save Default
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomToolName(`${job.tool.name} Custom`);
                            setShowSaveToolForm(true);
                          }}
                          title="Save current bit settings as a new custom tool preset"
                          className="flex-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-200 transition"
                        >
                          Save As New
                        </button>
                        {!isCustomTool && isBuiltinModifiedFromFactory && (
                          <button
                            type="button"
                            onClick={handleResetToolDefault}
                            className="rounded bg-slate-800 hover:bg-amber-950/60 border border-slate-700 hover:border-amber-700/70 p-1 text-slate-400 hover:text-amber-300 transition"
                            title="Reset this built-in bit to factory defaults"
                            aria-label="Reset bit to factory defaults"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {isCustomTool && (
                          <button
                            type="button"
                            onClick={() => {
                              const removedName = job.tool.name;
                              deleteTool(job.tool.id);
                              pushToast({
                                severity: 'info',
                                title: `Deleted custom tool: ${removedName}`,
                              });
                            }}
                            className="rounded bg-slate-800 hover:bg-red-950/60 border border-slate-700 hover:border-red-800/70 p-1 text-slate-400 hover:text-red-300 transition"
                            title="Delete selected custom tool preset"
                            aria-label="Delete custom tool preset"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span className="truncate">
                        {isToolModifiedFromDefault
                          ? 'Project override (click Save Default to keep)'
                          : 'Matches saved default'}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <input
                          ref={toolLibraryInputRef}
                          type="file"
                          accept=".json,application/json"
                          onChange={handleImportToolLibraryChange}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={handleExportToolLibrary}
                          title="Export tool library as JSON"
                          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-slate-800 hover:text-slate-200 transition"
                        >
                          <Download className="h-2.5 w-2.5" />
                          Export
                        </button>
                        <button
                          type="button"
                          onClick={() => toolLibraryInputRef.current?.click()}
                          title="Import tool library from JSON"
                          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-slate-800 hover:text-slate-200 transition"
                        >
                          <Upload className="h-2.5 w-2.5" />
                          Import
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              </CollapsibleSection>
            )}

            {/* Rest-Machining / Flat Clearance Bit Selector (Pocket & V-Carve) */}
            {showSection('operationParams') && (job.mode === 'pocket' || job.mode === 'vcarve') && (
              <CollapsibleSection
                title={
                  job.mode === 'pocket'
                    ? 'Rest Machining & Raised Artwork'
                    : 'Flat Clearance & Raised Artwork'
                }
                titleClassName="text-emerald-400"
                icon={<Sparkles className="h-3.5 w-3.5 text-emerald-400" />}
                collapsed={isSectionCollapsed('operationParams')}
                onToggle={() => toggleSection('operationParams')}
                badge={
                  isSectionCollapsed('operationParams') ? (
                    <span className="font-mono text-[10px] text-slate-400">
                      {job.invertRaised?.enabled ? 'Raised' : job.clearanceTool ? '2-Bit' : 'Single'}
                    </span>
                  ) : undefined
                }
              >
                <select
                  value={job.clearanceTool?.id ?? ''}
                  onChange={(e) => {
                    const selected = tools.find((t) => t.id === e.target.value);
                    setJob({ ...job, clearanceTool: selected ? { ...selected } : undefined });
                  }}
                  className="w-full rounded bg-slate-800 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                >
                  <option value="">
                    {job.mode === 'pocket'
                      ? 'None (Full Pocket Clear)'
                      : 'Same Active V-Bit'}
                  </option>
                  {tools
                    .filter((t) => t.type === 'endmill' || t.type === 'surfacing')
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
                {job.mode === 'vcarve' && (
                  <label className="flex justify-between items-center text-xs text-slate-300 pt-1">
                    <span className="inline-flex items-center">
                      Cleanup Pass Direction
                      <ParamTooltip param="cleanupDirection" />
                    </span>
                    <select
                      value={job.cleanupDirection ?? 'concentric'}
                      onChange={(e) =>
                        setJob({
                          ...job,
                          cleanupDirection: e.target.value as CleanupPassDirection,
                        })
                      }
                      className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-xs text-slate-100"
                    >
                      <option value="concentric">Concentric Rings</option>
                      <option value="linear_x">Linear X (Horizontal)</option>
                      <option value="linear_y">Linear Y (Vertical)</option>
                      <option value="crosshatch">Crosshatch (X + Y)</option>
                    </select>
                  </label>
                )}

                {/* One-Click Invert / Raised Text & Artwork Mode */}
                <div className="pt-2 mt-1 border-t border-slate-800 space-y-2">
                  <label
                    className="flex justify-between items-center text-xs font-medium cursor-pointer"
                    title="Automatically frame and invert closed contours so letters and artwork stand proud above a recessed pocketed background"
                  >
                    <span className="flex items-center gap-1.5 text-sky-300">
                      <span>Invert / Raised Artwork</span>
                      {job.invertRaised?.enabled && (
                        <span className="rounded border border-sky-600/70 bg-sky-950/60 px-1 py-0.2 text-[9px] font-semibold text-sky-300">
                          PROUD
                        </span>
                      )}
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(job.invertRaised?.enabled)}
                      onChange={(e) =>
                        setJob({
                          ...job,
                          invertRaised: {
                            ...DEFAULT_INVERT_RAISED,
                            ...job.invertRaised,
                            enabled: e.target.checked,
                          },
                        })
                      }
                    />
                  </label>

                  {job.invertRaised?.enabled && (
                    <div className="space-y-1.5 pl-1">
                      <label className="flex justify-between items-center text-xs text-slate-300">
                        <span>Frame Shape</span>
                        <select
                          value={job.invertRaised.frameShape ?? 'rounded_box'}
                          onChange={(e) =>
                            setJob({
                              ...job,
                              invertRaised: {
                                ...DEFAULT_INVERT_RAISED,
                                ...job.invertRaised,
                                enabled: true,
                                frameShape: e.target.value as InvertFrameShape,
                              },
                            })
                          }
                          className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-xs text-slate-100"
                        >
                          <option value="rounded_box">Rounded Box</option>
                          <option value="box">Rectangle Box</option>
                          <option value="circle">Circle</option>
                        </select>
                      </label>
                      <div
                        className={`grid ${
                          (job.invertRaised.frameShape ?? 'rounded_box') === 'rounded_box'
                            ? 'grid-cols-2'
                            : 'grid-cols-1'
                        } gap-2`}
                      >
                        <label className="block text-[11px] text-slate-400">
                          <span>Margin ({uLabel})</span>
                          <input
                            type="number"
                            step={lenStep}
                            value={toDisp(job.invertRaised.marginMm ?? 8.0)}
                            onChange={(e) =>
                              setJob({
                                ...job,
                                invertRaised: {
                                  ...DEFAULT_INVERT_RAISED,
                                  ...job.invertRaised,
                                  enabled: true,
                                  marginMm: fromDisp(e.target.value, 0.5),
                                },
                              })
                            }
                            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                          />
                        </label>
                        {(job.invertRaised.frameShape ?? 'rounded_box') === 'rounded_box' && (
                          <label className="block text-[11px] text-slate-400">
                            <span>Corner R ({uLabel})</span>
                            <input
                              type="number"
                              step={fineStep}
                              value={toDisp(job.invertRaised.cornerRadiusMm ?? 4.0)}
                              onChange={(e) =>
                                setJob({
                                  ...job,
                                  invertRaised: {
                                    ...DEFAULT_INVERT_RAISED,
                                    ...job.invertRaised,
                                    enabled: true,
                                    cornerRadiusMm: fromDisp(e.target.value, 0),
                                  },
                                })
                              }
                              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                            />
                          </label>
                        )}
                      </div>
                      {!hasClosedVisibleContours && (
                        <p className="text-[10px] text-amber-300/90 leading-snug">
                          Requires closed outline contours (switch from Single-Line stick font to Outline Block/TTF).
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </CollapsibleSection>
            )}

            {/* Holding Tabs (Profile Cutout Mode) */}
            {showSection('operationParams') && job.mode === 'profile' && (
              <CollapsibleSection
                title="Holding Tabs"
                titleClassName="text-emerald-400"
                icon={<Pin className="h-3.5 w-3.5 text-emerald-400" />}
                collapsed={isSectionCollapsed('operationParams')}
                onToggle={() => toggleSection('operationParams')}
                badge={
                  <span className="font-mono text-[10px] text-slate-400">
                    {tabsEnabled
                      ? `${(job.profileTabs?.manualTabs?.length ?? 0) || job.profileTabs?.tabCount || 0} tabs`
                      : 'Off'}
                  </span>
                }
              >
                <label className="flex justify-between items-center text-xs font-medium text-slate-200">
                  <span className="inline-flex items-center">
                    Enable Holding Tabs
                    <ParamTooltip param="holdingTabs" />
                  </span>
                  <input
                    type="checkbox"
                    checked={tabsEnabled}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        profileTabs: e.target.checked
                          ? { tabWidthMm: 8.0, tabHeightMm: 2.0, tabCount: 4 }
                          : undefined,
                      })
                    }
                  />
                </label>
                {tabsEnabled && job.profileTabs && (
                  <div className="grid grid-cols-3 gap-2">
                    <label className="block text-[11px] text-slate-400">
                      <span>Count</span>
                      <input
                        type="number"
                        min="1"
                        max="24"
                        value={job.profileTabs.tabCount}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            profileTabs: {
                              ...job.profileTabs!,
                              tabCount: Math.max(1, Number(e.target.value) || 1),
                            },
                          })
                        }
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      <span>Width ({uLabel})</span>
                      <input
                        type="number"
                        step={fineStep}
                        value={toDisp(job.profileTabs.tabWidthMm)}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            profileTabs: {
                              ...job.profileTabs!,
                              tabWidthMm: fromDisp(e.target.value, 1),
                            },
                          })
                        }
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      <span>Height ({uLabel})</span>
                      <input
                        type="number"
                        step={fineStep}
                        value={toDisp(job.profileTabs.tabHeightMm)}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            profileTabs: {
                              ...job.profileTabs!,
                              tabHeightMm: fromDisp(e.target.value, 0.2),
                            },
                          })
                        }
                        className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                      />
                    </label>
                  </div>
                )}
                {tabsEnabled && job.profileTabs && (
                  <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        {(job.profileTabs.manualTabs?.length ?? 0) > 0
                          ? `${job.profileTabs.manualTabs!.length} manual tab(s) placed`
                          : `${job.profileTabs.tabCount} auto-spaced tab(s)`}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (activeView === '3d') setActiveView('split');
                          setCanvasTool('tabs');
                        }}
                        className="flex items-center gap-1 rounded bg-emerald-700/80 hover:bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white"
                      >
                        <Pin className="h-3 w-3" />
                        Edit on Canvas
                      </button>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => autoPopulateManualTabs()}
                        className="flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700"
                      >
                        Auto-Place Draggable Tabs
                      </button>
                      {(job.profileTabs.manualTabs?.length ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => clearManualTabs()}
                          className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-700"
                        >
                          Reset Auto
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </CollapsibleSection>
            )}

            {/* 3D Relief Controls */}
            {showSection('operationParams') && job.mode === 'relief' && job.relief && (
              <CollapsibleSection
                title="3D Relief Strategy"
                titleClassName="text-amber-400"
                icon={<Mountain className="h-3.5 w-3.5 text-amber-400" />}
                collapsed={isSectionCollapsed('operationParams')}
                onToggle={() => toggleSection('operationParams')}
                badge={
                  isSectionCollapsed('operationParams') ? (
                    <span className="font-mono text-[10px] text-slate-400">
                      {job.relief.strategy.replace('raster_', '').toUpperCase()}
                    </span>
                  ) : undefined
                }
              >
                <label className="flex justify-between items-center text-xs text-slate-300">
                  <span>Raster Direction</span>
                  <select
                    value={job.relief.strategy}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        relief: {
                          ...job.relief!,
                          strategy: e.target.value as ReliefParams['strategy'],
                        },
                      })
                    }
                    className="rounded bg-slate-800 px-1.5 py-0.5 text-xs"
                  >
                    <option value="raster_x">Raster X</option>
                    <option value="raster_y">Raster Y</option>
                    <option value="raster_45">Raster 45°</option>
                  </select>
                </label>
                <label className="flex justify-between items-center text-xs text-slate-300">
                  <span>Include Roughing</span>
                  <input
                    type="checkbox"
                    checked={job.relief.includeRoughing}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        relief: { ...job.relief!, includeRoughing: e.target.checked },
                      })
                    }
                  />
                </label>
                {job.relief.includeRoughing && (
                  <>
                    <label className="flex justify-between items-center text-xs text-slate-300">
                      <span>Roughing Bit</span>
                      <select
                        value={job.relief.roughingTool?.id ?? ''}
                        onChange={(e) => {
                          const selected = tools.find((t) => t.id === e.target.value);
                          setJob({
                            ...job,
                            relief: {
                              ...job.relief!,
                              roughingTool: selected ? { ...selected } : undefined,
                            },
                          });
                        }}
                        className="w-36 rounded bg-slate-800 px-1.5 py-0.5 text-xs"
                      >
                        {tools
                          .filter((t) => t.type === 'endmill' || t.type === 'surfacing')
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="flex justify-between text-xs text-slate-300">
                      <span>Allowance ({uLabel})</span>
                      <input
                        type="number"
                        step={fineStep}
                        value={toDisp(job.relief.roughingAllowanceMm)}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            relief: {
                              ...job.relief!,
                              roughingAllowanceMm: fromDisp(e.target.value, 0),
                            },
                          })
                        }
                        className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                      />
                    </label>
                  </>
                )}
              </CollapsibleSection>
            )}

            {/* Prismatic Inlay Allowances + Medial Axis + Plug Border + Two-Bit Cleanup */}
            {showSection('operationParams') && job.mode.startsWith('inlay_') && job.inlay && (
              <CollapsibleSection
                title="Prismatic Inlay Allowances"
                titleClassName="text-sky-400"
                icon={<Sparkles className="h-3.5 w-3.5 text-sky-400" />}
                collapsed={isSectionCollapsed('operationParams')}
                onToggle={() => toggleSection('operationParams')}
                badge={
                  isSectionCollapsed('operationParams') ? (
                    <span className="font-mono text-[10px] text-slate-400">
                      {toDisp(job.inlay.inlayDepthMm)} {uLabel}
                    </span>
                  ) : undefined
                }
              >
                <label className="flex justify-between text-xs text-slate-300">
                  <span>Inlay Depth ({uLabel})</span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(job.inlay.inlayDepthMm)}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        inlay: { ...job.inlay!, inlayDepthMm: fromDisp(e.target.value, 0.2) },
                      })
                    }
                    className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                  />
                </label>
                <label className="flex justify-between items-center text-xs text-slate-300">
                  <span className="inline-flex items-center">
                    Glue Gap ({uLabel})
                    <ParamTooltip param="glueGap" />
                  </span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(job.inlay.glueGapMm)}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        inlay: { ...job.inlay!, glueGapMm: fromDisp(e.target.value, 0) },
                      })
                    }
                    className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                  />
                </label>
                <label className="flex justify-between items-center text-xs text-slate-300">
                  <span className="inline-flex items-center">
                    Top Air Gap ({uLabel})
                    <ParamTooltip param="topAirGap" />
                  </span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(job.inlay.topAirGapMm)}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        inlay: { ...job.inlay!, topAirGapMm: fromDisp(e.target.value, 0) },
                      })
                    }
                    className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                  />
                </label>
                <label
                  className="flex justify-between text-xs text-slate-300"
                  title="Maximum safety cut depth clamp across all inlay passes"
                >
                  <span>Max Depth Clamp ({uLabel})</span>
                  <input
                    type="number"
                    step={fineStep}
                    value={toDisp(job.maxCutDepthMm)}
                    onChange={(e) =>
                      setJob({ ...job, maxCutDepthMm: fromDisp(e.target.value, 0.2) })
                    }
                    className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                  />
                </label>
                <label className="flex justify-between items-center text-xs text-slate-300">
                  <span>Medial-Axis Corner Ramps</span>
                  <input
                    type="checkbox"
                    checked={job.inlay.useMedialAxis !== false}
                    onChange={(e) =>
                      setJob({
                        ...job,
                        inlay: { ...job.inlay!, useMedialAxis: e.target.checked },
                      })
                    }
                  />
                </label>
                {job.mode === 'inlay_male_plug' && (
                  <>
                    <label className="flex justify-between items-center text-xs text-slate-300">
                      <span>Mirror Axis</span>
                      <select
                        value={job.inlay.mirrorAxis}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            inlay: { ...job.inlay!, mirrorAxis: e.target.value as 'x' | 'y' },
                          })
                        }
                        className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                      >
                        <option value="x">X</option>
                        <option value="y">Y</option>
                      </select>
                    </label>
                    <label className="flex justify-between items-center text-xs text-slate-300">
                      <span>Plug Relief Border</span>
                      <select
                        value={job.inlay.plugBorderShape ?? 'none'}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            inlay: {
                              ...job.inlay!,
                              plugBorderShape: e.target.value as PlugBorderShape,
                            },
                          })
                        }
                        className="w-28 rounded bg-slate-800 px-1.5 py-0.5 text-xs"
                      >
                        <option value="none">Contour Trench</option>
                        <option value="box">Bounding Box</option>
                        <option value="circle">Bounding Circle</option>
                      </select>
                    </label>
                    <label className="flex justify-between text-xs text-slate-300">
                      <span>Border Margin ({uLabel})</span>
                      <input
                        type="number"
                        step={fineStep}
                        value={toDisp(
                          job.inlay.plugBorderMarginMm ?? Math.max(job.tool.diameterMm, 6.0)
                        )}
                        onChange={(e) =>
                          setJob({
                            ...job,
                            inlay: {
                              ...job.inlay!,
                              plugBorderMarginMm: fromDisp(e.target.value, 1.0),
                            },
                          })
                        }
                        className="w-20 rounded bg-slate-800 px-1.5 py-0.5 text-right"
                      />
                    </label>
                  </>
                )}
                <div className="pt-1 border-t border-slate-800 space-y-1">
                  <div className="text-[11px] font-medium text-emerald-400">
                    Two-Bit Flat Cleanup Bit
                  </div>
                  <select
                    value={job.clearanceTool?.id ?? ''}
                    onChange={(e) => {
                      const selected = tools.find((t) => t.id === e.target.value);
                      setJob({ ...job, clearanceTool: selected ? { ...selected } : undefined });
                    }}
                    className="w-full rounded bg-slate-800 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                  >
                    <option value="">None (V-Bit Only)</option>
                    {tools
                      .filter((t) => t.type === 'endmill' || t.type === 'surfacing')
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                  <label className="flex justify-between items-center text-xs text-slate-300 pt-1">
                    <span className="inline-flex items-center">
                      Cleanup Pass Direction
                      <ParamTooltip param="cleanupDirection" />
                    </span>
                    <select
                      value={job.cleanupDirection ?? 'concentric'}
                      onChange={(e) =>
                        setJob({
                          ...job,
                          cleanupDirection: e.target.value as CleanupPassDirection,
                        })
                      }
                      className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-xs text-slate-100"
                    >
                      <option value="concentric">Concentric Rings</option>
                      <option value="linear_x">Linear X (Horizontal)</option>
                      <option value="linear_y">Linear Y (Vertical)</option>
                      <option value="crosshatch">Crosshatch (X + Y)</option>
                    </select>
                  </label>
                </div>

                {/* Live Interactive 2D Mating Cross-Section Preview */}
                <InlayCrossSectionDiagram
                  job={job}
                  displayUnit={displayUnit}
                  onToggleExpand={() => setShowInlayDiagramModal(true)}
                />
              </CollapsibleSection>
            )}
          </>
        )}

        {/* GRBL Post-Processor Customization */}
        {showSection('post') && (
          <CollapsibleSection
            title="GRBL Post-Processor"
            icon={<Code2 className="h-3.5 w-3.5 text-sky-400" />}
            collapsed={isSectionCollapsed('post')}
            onToggle={() => toggleSection('post')}
            badge={
              <span
                className={`font-mono text-[10px] ${
                  isPostCustomized ? 'text-sky-400' : 'text-slate-500'
                }`}
              >
                {postBadge}
              </span>
            }
          >
            <div className="space-y-2 pt-0.5">
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-[11px] text-slate-400">
                  <span>Coolant / Vacuum</span>
                  <select
                    value={resolvedPost.coolantMode}
                    onChange={(e) =>
                      updatePostProcessor({ coolantMode: e.target.value as CoolantMode })
                    }
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-slate-100"
                    title="Emit M7/M8 on spindle start and M9 on spindle stop / tool change"
                  >
                    <option value="none">None</option>
                    <option value="m7">M7 (Mist / Aux)</option>
                    <option value="m8">M8 (Flood / Vac)</option>
                    <option value="both">M7 + M8 (Both)</option>
                  </select>
                </label>
                <label
                  className="block text-[11px] text-slate-400"
                  title="Emits G4 P<sec> after every M3 spindle start so spindle reaches full RPM before plunging"
                >
                  <span>Spin-Up Dwell (s)</span>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={resolvedPost.spindleDwellSec}
                    onChange={(e) =>
                      updatePostProcessor({
                        spindleDwellSec: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                  />
                </label>
              </div>

              <div className="space-y-1">
                <span className="block text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                  Rapid Speed Estimation ({fLabel})
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  <label className="block text-[11px] text-slate-400">
                    <span>X Rapid</span>
                    <input
                      type="number"
                      step={feedStep}
                      value={Math.round(toDisp(resolvedPost.rapidRateXMmMin))}
                      onChange={(e) =>
                        updatePostProcessor({
                          rapidRateXMmMin: fromDisp(e.target.value, 100),
                        })
                      }
                      className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                    />
                  </label>
                  <label className="block text-[11px] text-slate-400">
                    <span>Y Rapid</span>
                    <input
                      type="number"
                      step={feedStep}
                      value={Math.round(toDisp(resolvedPost.rapidRateYMmMin))}
                      onChange={(e) =>
                        updatePostProcessor({
                          rapidRateYMmMin: fromDisp(e.target.value, 100),
                        })
                      }
                      className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                    />
                  </label>
                  <label className="block text-[11px] text-slate-400">
                    <span>Z Rapid</span>
                    <input
                      type="number"
                      step={feedStep}
                      value={Math.round(toDisp(resolvedPost.rapidRateZMmMin))}
                      onChange={(e) =>
                        updatePostProcessor({
                          rapidRateZMmMin: fromDisp(e.target.value, 50),
                        })
                      }
                      className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-1 text-xs text-right text-slate-100"
                    />
                  </label>
                </div>
              </div>

              <label className="block text-[11px] text-slate-400">
                <span>Header Preamble (after G21/G90/G17 &amp; Safe Z)</span>
                <textarea
                  rows={2}
                  value={resolvedPost.preamble}
                  onChange={(e) => updatePostProcessor({ preamble: e.target.value })}
                  placeholder="e.g. G54 ; Work offset"
                  className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-2 py-1 text-[11px] font-mono text-slate-100"
                />
              </label>

              <label className="block text-[11px] text-slate-400">
                <span>Footer Postamble (before M2)</span>
                <textarea
                  rows={2}
                  value={resolvedPost.postamble}
                  onChange={(e) => updatePostProcessor({ postamble: e.target.value })}
                  placeholder="e.g. G53 G0 Z-2 ; Park Z"
                  className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-2 py-1 text-[11px] font-mono text-slate-100"
                />
              </label>

              {isPostCustomized && (
                <button
                  type="button"
                  onClick={() => updatePostProcessor({ ...DEFAULT_POST_PROCESSOR })}
                  className="w-full rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition"
                >
                  Reset Post-Processor Defaults
                </button>
              )}
            </div>
          </CollapsibleSection>
        )}

        {/* Footer: Pre-Flight Safety Check, Per-Tool Downloads, G-code Preview, Export */}
        <div className="mt-auto space-y-2 border-t border-slate-800 pt-3">
          <PreFlightSummaryCard
            preflight={preflight}
            stockWidthMm={job.stockWidthMm}
            stockHeightMm={job.stockHeightMm}
            displayUnit={displayUnit}
            onWarningClick={handlePreFlightWarningClick}
          />
          {stepFiles.length > 1 && (
            <div className="space-y-1 rounded border border-slate-800 bg-slate-950/60 p-2">
              <div className="text-[11px] font-medium text-slate-400">
                Separate Per-Tool Files (.nc)
              </div>
              {stepFiles.map((sf) => (
                <button
                  key={sf.stepId}
                  type="button"
                  onClick={() =>
                    void handleSaveSingleNc(
                      applyProjectNameToStepFilename(sf.filename, projectName),
                      sf.gcode
                    )
                  }
                  className="w-full flex items-center justify-between gap-2 rounded bg-slate-800/80 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-200 transition"
                >
                  <span className="truncate">{sf.stepName}</span>
                  <Download className="h-3 w-3 shrink-0 text-sky-400" />
                </button>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1">
              <Play className="h-3.5 w-3.5 text-emerald-400" /> Est. Runtime
            </span>
            <span className="font-mono text-slate-200">
              {estSeconds.toFixed(1)}s · {gcodeLineCount} lines
            </span>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setShowGcodeModal((v) => !v)}
              className="flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2.5 py-2 text-xs font-medium text-slate-200 transition"
              title="Inspect GRBL G-code"
            >
              <Code2 className="h-4 w-4 text-sky-400" />
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadNc()}
              className="flex-1 flex items-center justify-center gap-2 rounded bg-sky-600 hover:bg-sky-500 px-3 py-2 text-sm font-medium text-white transition"
            >
              <Download className="h-4 w-4" />
              {job.multiToolOutputMode === 'separate' && stepFiles.length > 0
                ? `Export ${stepFiles.length} Files (.nc)`
                : 'Export GRBL (.nc)'}
            </button>
          </div>
        </div>
      </aside>
      )}

      {/* Main Workspace: 2D CAD Layout Canvas + 3D Toolpath Preview */}
      <main className="flex-1 relative flex flex-col min-w-0 overflow-hidden">
        {/* Top Workspace View Switcher */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-950 px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="Expand sidebar"
                title="Show sidebar controls"
                className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:text-white transition shrink-0"
              >
                <PanelLeftOpen className="h-3.5 w-3.5 text-sky-400" />
                <span>Sidebar</span>
              </button>
            )}
            <div className="flex items-center gap-1 rounded border border-slate-800 bg-slate-900 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setActiveView('2d')}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  activeView === '2d'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <PenTool className="h-3.5 w-3.5" />
                2D Layout
              </button>
              <button
                type="button"
                onClick={() => setActiveView('split')}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  activeView === 'split'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                Split 2D / 3D
              </button>
              <button
                type="button"
                onClick={() => setActiveView('3d')}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  activeView === '3d'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Box className="h-3.5 w-3.5" />
                3D Preview
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400 truncate">
            {activeView === 'split' && (
              <span
                className={`hidden sm:inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  isResizingSplit
                    ? 'border-sky-500/70 bg-sky-950/60 text-sky-300'
                    : 'border-slate-800 bg-slate-900 text-slate-500'
                }`}
                title="Current 2D / 3D split pane ratio (double-click divider to reset 50/50)"
              >
                {splitLeftPct}% / {100 - splitLeftPct}%
              </span>
            )}
            <span className="truncate">
              {visibleContours.length}/{job.contours.length} visible contour(s) ·{' '}
              {hasMultiOpStack
                ? `${job.operations!.filter((o) => o.enabled !== false).length} active op(s)`
                : job.mode.replace(/_/g, ' ')}
            </span>
            <button
              type="button"
              onClick={() => setShowExamplesModal(true)}
              title="Open Built-In Example Projects & Quick-Start Picker (.ocf)"
              aria-label="Open example projects"
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:text-sky-300 transition shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5 text-sky-400" />
              <span>Examples</span>
            </button>
            <button
              type="button"
              aria-pressed={workshopTheme === 'bright'}
              aria-label={
                workshopTheme === 'bright'
                  ? 'Switch to Dark Workshop theme'
                  : 'Switch to High-Contrast Bright-Workshop theme'
              }
              title={
                workshopTheme === 'bright'
                  ? 'Bright-Workshop theme active — click for Dark Workshop'
                  : 'Switch to High-Contrast Bright-Workshop theme for sunlit shops'
              }
              onClick={() =>
                setWorkshopTheme((prev) => (prev === 'bright' ? 'dark' : 'bright'))
              }
              className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition shrink-0 ${
                workshopTheme === 'bright'
                  ? 'border-amber-500/60 bg-amber-950/50 text-amber-200 hover:bg-amber-900/50'
                  : 'border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 hover:text-amber-300'
              }`}
            >
              {workshopTheme === 'bright' ? (
                <>
                  <Moon className="h-3.5 w-3.5 text-amber-300" />
                  <span>Dark</span>
                </>
              ) : (
                <>
                  <Sun className="h-3.5 w-3.5 text-amber-400" />
                  <span>Bright</span>
                </>
              )}
            </button>
            <a
              href={getDocsUrl(DOCS_ANCHORS.home)}
              target="_blank"
              rel="noopener noreferrer"
              title="Open OpenCarveForge User Manual & CAM Parameter Reference"
              aria-label="Open documentation"
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:text-sky-300 transition shrink-0"
            >
              <BookOpen className="h-3.5 w-3.5 text-sky-400" />
              <span>Docs</span>
            </a>
          </div>
        </div>

        <div
          ref={splitContainerRef}
          className="flex-1 flex min-h-0 min-w-0 overflow-hidden relative"
        >
          {(activeView === '2d' || activeView === 'split') && (
            <div
              style={activeView === 'split' ? { width: `${splitRatio * 100}%` } : undefined}
              className={`${activeView === 'split' ? 'shrink-0' : 'w-full'} h-full min-w-0 relative`}
            >
              <Canvas2D
                vertexBuffer={vertexBuffer}
                moveTypeBuffer={moveTypeBuffer}
                toolIndexBuffer={toolIndexBuffer}
                toolPalette={toolPalette}
                hiddenToolIds={hiddenToolIds}
                onToggleToolVisibility={handleToggleToolVisibility}
                onShowAllTools={handleShowAllTools}
                theme={workshopTheme}
              />
              {isResizingSplit && <div className="absolute inset-0 z-20 cursor-col-resize" />}
            </div>
          )}

          {activeView === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize 2D and 3D split panes"
              aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
              aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
              aria-valuenow={splitLeftPct}
              tabIndex={0}
              title="Drag to resize 2D / 3D panes · Double-click or press Enter to reset 50/50"
              onPointerDown={handleSplitPointerDown}
              onPointerMove={handleSplitPointerMove}
              onPointerUp={handleSplitPointerEnd}
              onPointerCancel={handleSplitPointerEnd}
              onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
              onKeyDown={handleSplitKeyDown}
              className={`group relative z-10 w-1.5 shrink-0 cursor-col-resize border-x border-slate-800 flex items-center justify-center transition-colors focus:outline-none focus:ring-1 focus:ring-sky-400 ${
                isResizingSplit
                  ? 'bg-sky-500/80'
                  : 'bg-slate-900 hover:bg-sky-500/60'
              }`}
            >
              <GripVertical
                className={`h-4 w-3 pointer-events-none transition-colors ${
                  isResizingSplit
                    ? 'text-white'
                    : 'text-slate-600 group-hover:text-sky-100'
                }`}
              />
            </div>
          )}

          {(activeView === '3d' || activeView === 'split') && (
            <div className={`${activeView === 'split' ? 'flex-1' : 'w-full'} h-full min-w-0 relative`}>
              <Viewport3D
                stockWidthMm={job.stockWidthMm}
                stockHeightMm={job.stockHeightMm}
                stockThicknessMm={job.stockThicknessMm}
                maxCutDepthMm={job.maxCutDepthMm}
                origin={job.origin ?? 'center'}
                contours={preview3DContours}
                vertexBuffer={vertexBuffer}
                moveTypeBuffer={moveTypeBuffer}
                toolIndexBuffer={toolIndexBuffer}
                toolPalette={toolPalette}
                hiddenToolIds={hiddenToolIds}
                onToggleToolVisibility={handleToggleToolVisibility}
                onShowAllTools={handleShowAllTools}
                simWidth={simWidth}
                simHeight={simHeight}
                simHeights={simHeights}
                perToolSimHeights={perToolSimHeights}
                tool={job.tool}
                displayUnit={displayUnit}
                highlightedMove={highlightedGcodeMove}
                theme={workshopTheme}
              />
              {isResizingSplit && <div className="absolute inset-0 z-20 cursor-col-resize" />}
            </div>
          )}
        </div>

        {showInlayDiagramModal && job.mode.startsWith('inlay_') && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-6">
            <div className="w-full max-w-2xl rounded-lg border border-slate-700 bg-slate-900 shadow-2xl p-3">
              <InlayCrossSectionDiagram
                job={job}
                displayUnit={displayUnit}
                expanded
                onToggleExpand={() => setShowInlayDiagramModal(false)}
              />
            </div>
          </div>
        )}

        {showGcodeModal && (
          <GCodeInspectorPanel
            combinedGcode={gcode}
            stepFiles={stepFiles}
            multiToolOutputMode={job.multiToolOutputMode ?? 'combined'}
            stockWidthMm={job.stockWidthMm}
            stockHeightMm={job.stockHeightMm}
            safeZMm={job.safeZMm}
            origin={job.origin ?? 'center'}
            onSelectMove={setHighlightedGcodeMove}
            onClose={() => {
              setShowGcodeModal(false);
              setHighlightedGcodeMove(null);
            }}
          />
        )}
      </main>
      {showExamplesModal && (
        <ExampleProjectsModal
          displayUnit={displayUnit}
          hasUnsavedChanges={isProjectModifiedFromDefault({ projectName, job })}
          onLoadExample={handleLoadExampleProject}
          onDownloadExample={handleDownloadExampleProject}
          onSaveCurrentProject={handleExportProject}
          onClose={() => setShowExamplesModal(false)}
        />
      )}
      <ToastContainer />
    </div>
  );
}
