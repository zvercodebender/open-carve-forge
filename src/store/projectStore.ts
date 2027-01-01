import { create } from 'zustand';
import {
  AlignAction,
  AlignReference,
  alignContours,
  DEFAULT_LAYER_ID,
  DistributeAction,
  distributeContours,
  generateAutoTabsForContours,
  getContoursBounds,
  getVisibleContours,
  LAYER_COLOR_PALETTE,
  mapManualTabsForContours,
  mirrorContours,
  resolveOperationContours,
  rotateContours,
  scaleContours,
  syncLayersWithContours,
  translateContours,
} from '../cam/cad';
import { DEFAULT_POST_PROCESSOR, resolvePostProcessorConfig } from '../cam/post/grbl';
import {
  DEFAULT_TOOLS,
  getFactoryDefaultTool,
  isBuiltinToolId,
  MAX_USER_TOOLS,
  mergeToolsWithFactoryDefaults,
  parseToolLibraryFromJson,
  restoreToolsFromStorage,
  sanitizeToolBit,
  serializeToolLibraryToJson,
} from '../cam/presets';
import {
  parseProjectFromJson,
  ProjectSnapshot,
  serializeProjectToJson,
} from '../cam/project';
import {
  BUILTIN_TEMPLATES,
  cloneTemplate,
  isBuiltinTemplateId,
  parseTemplateFromJson,
  restoreTemplatesFromStorage,
  sanitizeTemplate,
  serializeTemplateToJson,
} from '../cam/templates';
import {
  Contour2D,
  HeightmapGrid,
  HoldingTabParams,
  JobConfig,
  ManualHoldingTab,
  MultiToolOutputMode,
  OperationMode,
  OperationStep,
  Point2D,
  PostProcessorConfig,
  TextEngravingParams,
  ToolBit,
  ToolpathTemplate,
  VectorLayer,
} from '../cam/types';
import { DisplayUnit } from '../utils/units';

const TEMPLATES_STORAGE_KEY = 'open-carve-forge:templates:v1';
const TOOLS_STORAGE_KEY = 'open-carve-forge:tools:v1';

export type WorkspaceView = '2d' | 'split' | '3d';
export type CanvasTool = 'select' | 'tabs';
export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const INITIAL_LAYERS: VectorLayer[] = [
  {
    id: DEFAULT_LAYER_ID,
    name: 'Default',
    visible: true,
    locked: false,
    color: LAYER_COLOR_PALETTE[0],
  },
];

function loadSavedDefaultTools(): ToolBit[] {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return DEFAULT_TOOLS.map((t) => ({ ...t }));
    }
    return restoreToolsFromStorage(globalThis.localStorage.getItem(TOOLS_STORAGE_KEY));
  } catch {
    return DEFAULT_TOOLS.map((t) => ({ ...t }));
  }
}

function persistDefaultTools(tools: ToolBit[]): void {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(
        TOOLS_STORAGE_KEY,
        JSON.stringify(mergeToolsWithFactoryDefaults(tools))
      );
    }
  } catch {
    // Ignore quota/storage errors in restricted environments
  }
}

const INITIAL_DEFAULT_TOOLS = loadSavedDefaultTools();

const INITIAL_JOB: JobConfig = {
  stockWidthMm: 100,
  stockHeightMm: 100,
  stockThicknessMm: 19,
  safeZMm: 5,
  maxCutDepthMm: 6,
  origin: 'center',
  tool: { ...INITIAL_DEFAULT_TOOLS[0] },
  mode: 'inlay_female_pocket',
  inlay: {
    inlayDepthMm: 4.0,
    glueGapMm: 0.5,
    topAirGapMm: 1.0,
    mirrorAxis: 'x',
  },
  profileTabs: {
    tabWidthMm: 8.0,
    tabHeightMm: 2.0,
    tabCount: 4,
  },
  relief: {
    strategy: 'raster_x',
    includeRoughing: true,
    roughingAllowanceMm: 0.5,
    roughingTool: {
      ...(INITIAL_DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35') ??
        INITIAL_DEFAULT_TOOLS[2] ??
        INITIAL_DEFAULT_TOOLS[0]),
    },
  },
  multiToolOutputMode: 'combined',
  postProcessor: { ...DEFAULT_POST_PROCESSOR },
  layers: INITIAL_LAYERS,
  contours: [
    {
      id: 'star-shield',
      name: 'Shield Crest',
      layerId: DEFAULT_LAYER_ID,
      closed: true,
      points: [
        { x: 50, y: 82 },
        { x: 78, y: 65 },
        { x: 70, y: 24 },
        { x: 50, y: 15 },
        { x: 30, y: 24 },
        { x: 22, y: 65 },
      ],
    },
  ],
};

function loadSavedTemplates(): ToolpathTemplate[] {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return BUILTIN_TEMPLATES;
    }
    return restoreTemplatesFromStorage(
      globalThis.localStorage.getItem(TEMPLATES_STORAGE_KEY)
    );
  } catch {
    return BUILTIN_TEMPLATES;
  }
}

function persistTemplates(templates: ToolpathTemplate[]): void {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
    }
  } catch {
    // Ignore quota/storage errors in restricted environments
  }
}

const INITIAL_TEXT_PARAMS: TextEngravingParams = {
  text: 'OPEN\nCARVE\nFORGE',
  fontHeightMm: 16,
  lineSpacingRatio: 1.35,
  charSpacingMm: 0.5,
  align: 'center',
  arcRadiusMm: 0,
  arcPlacement: 'top',
  rotationDeg: 0,
  borderShape: 'none',
  borderMarginMm: 6,
  curveToleranceMm: 0.05,
};

function transformJobTabs(
  job: JobConfig,
  targetIds: string[],
  transformPt: (pt: Point2D, contourId: string) => Point2D
): Pick<JobConfig, 'profileTabs' | 'operations'> {
  const nextProfileTabs = job.profileTabs?.manualTabs
    ? {
        ...job.profileTabs,
        manualTabs: mapManualTabsForContours(
          job.profileTabs.manualTabs,
          targetIds,
          transformPt
        ),
      }
    : job.profileTabs;

  const nextOps = job.operations?.map((op) =>
    op.profileTabs?.manualTabs
      ? {
          ...op,
          profileTabs: {
            ...op.profileTabs,
            manualTabs: mapManualTabsForContours(
              op.profileTabs.manualTabs,
              targetIds,
              transformPt
            ),
          },
        }
      : op
  );

  return { profileTabs: nextProfileTabs, operations: nextOps };
}

function defaultToolForMode(mode: OperationMode, tools: ToolBit[]): ToolBit {
  const pick = (id: string) => tools.find((t) => t.id === id) ?? tools[0];
  switch (mode) {
    case 'vcarve':
    case 'inlay_female_pocket':
    case 'inlay_male_plug':
      return { ...pick('vbit-60') };
    case 'relief':
      return { ...pick('tbn-0.5') };
    case 'pocket':
    case 'profile':
    default:
      return { ...pick('endmill-6.35') };
  }
}

function defaultOpLabel(mode: OperationMode): string {
  switch (mode) {
    case 'vcarve':
      return 'V-Carve';
    case 'inlay_female_pocket':
      return 'Inlay Female Pocket';
    case 'inlay_male_plug':
      return 'Inlay Male Plug';
    case 'pocket':
      return '2D Pocket';
    case 'profile':
      return 'Profile Cutout';
    case 'relief':
      return '3D Relief';
  }
}

function updateTargetProfileTabs(
  job: JobConfig,
  operationStepId: string | undefined,
  updater: (prev: HoldingTabParams) => HoldingTabParams
): JobConfig {
  const fallback: HoldingTabParams = job.profileTabs ?? {
    tabWidthMm: 8.0,
    tabHeightMm: 2.0,
    tabCount: 4,
  };

  if (operationStepId && job.operations) {
    const idx = job.operations.findIndex((op) => op.id === operationStepId);
    if (idx >= 0) {
      const nextOps = job.operations.map((op, i) =>
        i === idx
          ? {
              ...op,
              profileTabs: updater(op.profileTabs ?? { ...fallback }),
            }
          : op
      );
      return { ...job, operations: nextOps };
    }
  }

  return {
    ...job,
    profileTabs: updater(fallback),
  };
}

function resolveTabTargetStepId(
  job: JobConfig,
  selectedOperationId: string | null,
  explicitStepId?: string
): string | undefined {
  if (explicitStepId) return explicitStepId;
  if (!job.operations || job.operations.length === 0) return undefined;
  if (selectedOperationId) {
    const selected = job.operations.find((op) => op.id === selectedOperationId);
    if (selected?.mode === 'profile') return selected.id;
  }
  const firstProfile = job.operations.find(
    (op) => op.enabled !== false && op.mode === 'profile'
  );
  return firstProfile?.id;
}

function ensureUniqueContourIds(
  existing: Contour2D[],
  incoming: Contour2D[]
): Contour2D[] {
  const used = new Set(existing.map((c) => c.id));
  return incoming.map((c) => {
    let id = c.id;
    let suffix = 2;
    while (used.has(id)) {
      id = `${c.id}-${suffix}`;
      suffix++;
    }
    used.add(id);
    return id === c.id ? c : { ...c, id };
  });
}

export interface ProjectState {
  projectName: string;
  lastSavedAt: string | null;
  autosaveStatus: AutosaveStatus;
  job: JobConfig;
  tools: ToolBit[];
  /** User-saved default tool library persisted in localStorage for New projects. */
  defaultTools: ToolBit[];
  templates: ToolpathTemplate[];
  activeTemplateId: string | null;
  displayUnit: DisplayUnit;
  textParams: TextEngravingParams;
  fontFamily: string;

  // Interactive 2D CAD workspace state
  activeView: WorkspaceView;
  canvasTool: CanvasTool;
  selectedContourIds: string[];
  selectedOperationId: string | null;

  setProjectName: (name: string) => void;
  setAutosaveMeta: (status: AutosaveStatus, savedAt?: string | null) => void;
  upsertTool: (tool: ToolBit) => void;
  saveToolAsDefault: (tool?: ToolBit) => void;
  resetToolToFactoryDefault: (toolId: string) => void;
  resetAllDefaultTools: () => void;
  exportToolLibraryJson: () => string;
  importToolLibraryJson: (json: string) => ToolBit[];
  deleteTool: (toolId: string) => void;
  getProjectSnapshot: () => ProjectSnapshot;
  loadProjectSnapshot: (snapshot: ProjectSnapshot) => void;
  exportProjectJson: () => string;
  importProjectJson: (json: string) => ProjectSnapshot;
  resetProject: () => void;

  setActiveView: (view: WorkspaceView) => void;
  setCanvasTool: (tool: CanvasTool) => void;
  setSelectedContourIds: (ids: string[]) => void;
  setSelectedOperationId: (id: string | null) => void;
  selectAllVisibleContours: () => void;
  clearSelection: () => void;

  setDisplayUnit: (unit: DisplayUnit) => void;
  setTextParams: (patch: Partial<TextEngravingParams>) => void;
  setFontFamily: (name: string) => void;
  setJob: (updater: JobConfig | ((prev: JobConfig) => JobConfig)) => void;
  updateTool: (patch: Partial<ToolBit>) => void;
  updatePostProcessor: (patch: Partial<PostProcessorConfig>) => void;
  setContours: (
    contours: Contour2D[],
    options?: { append?: boolean; layerId?: string }
  ) => void;
  setHeightmap: (heightmap: HeightmapGrid) => void;
  setMultiToolOutputMode: (mode: MultiToolOutputMode) => void;
  setOperations: (operations: OperationStep[] | undefined) => void;

  // Layer actions
  addLayer: (name?: string) => string;
  renameLayer: (layerId: string, name: string) => void;
  toggleLayerVisibility: (layerId: string) => void;
  toggleLayerLock: (layerId: string) => void;
  deleteLayer: (layerId: string) => void;
  assignContoursToLayer: (contourIds: string[], layerId: string) => void;
  selectLayerContours: (layerId: string) => void;

  // CAD contour transforms & layout
  translateSelected: (dxMm: number, dyMm: number, contourIds?: string[]) => void;
  scaleSelected: (
    sx: number,
    sy: number,
    pivot?: Point2D,
    contourIds?: string[]
  ) => void;
  rotateSelected: (angleDeg: number, pivot?: Point2D, contourIds?: string[]) => void;
  mirrorSelected: (axis: 'x' | 'y', pivot?: Point2D, contourIds?: string[]) => void;
  alignSelected: (
    action: AlignAction,
    reference?: AlignReference,
    contourIds?: string[]
  ) => void;
  distributeSelected: (axis: DistributeAction, contourIds?: string[]) => void;
  duplicateSelectedContours: () => void;
  deleteSelectedContours: () => void;
  addStockBorderContour: (marginMm?: number) => void;

  // Per-operation contour subset assignment & stack editing
  assignSelectedToSingleOp: () => void;
  clearSingleOpContourFilter: () => void;
  addOperation: (mode?: OperationMode, assignCurrentSelection?: boolean) => string;
  updateOperation: (stepId: string, patch: Partial<OperationStep>) => void;
  removeOperation: (stepId: string) => void;
  moveOperation: (stepId: string, direction: 'up' | 'down') => void;
  assignContoursToOperation: (stepId: string, contourIds: string[] | undefined) => void;
  assignLayersToOperation: (stepId: string, layerIds: string[] | undefined) => void;

  // Interactive holding tabs
  addManualTab: (
    tab: Omit<ManualHoldingTab, 'id'> & { id?: string },
    operationStepId?: string
  ) => void;
  moveManualTab: (
    tabId: string,
    x: number,
    y: number,
    contourId?: string,
    operationStepId?: string
  ) => void;
  removeManualTab: (tabId: string, operationStepId?: string) => void;
  autoPopulateManualTabs: (operationStepId?: string) => void;
  clearManualTabs: (operationStepId?: string) => void;

  // Templates
  applyTemplate: (templateId: string | null) => void;
  saveTemplate: (template: ToolpathTemplate) => void;
  deleteTemplate: (templateId: string) => void;
  importTemplateJson: (json: string) => ToolpathTemplate;
  exportTemplateJson: (templateId: string) => string | null;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projectName: 'Untitled Project',
  lastSavedAt: null,
  autosaveStatus: 'idle',
  job: INITIAL_JOB,
  tools: INITIAL_DEFAULT_TOOLS.map((t) => ({ ...t })),
  defaultTools: INITIAL_DEFAULT_TOOLS.map((t) => ({ ...t })),
  templates: loadSavedTemplates(),
  activeTemplateId: null,
  displayUnit: 'mm',
  textParams: INITIAL_TEXT_PARAMS,
  fontFamily: 'OpenCarveForge Block',

  activeView: 'split',
  canvasTool: 'select',
  selectedContourIds: ['star-shield'],
  selectedOperationId: null,

  setProjectName: (projectName) => set({ projectName }),

  setAutosaveMeta: (autosaveStatus, savedAt) =>
    set((state) => ({
      autosaveStatus,
      lastSavedAt: savedAt !== undefined ? savedAt : state.lastSavedAt,
    })),

  upsertTool: (tool) =>
    set((state) => {
      const normalized: ToolBit =
        sanitizeToolBit({
          ...tool,
          name: tool.name.trim() || 'Custom Tool',
        }) ?? {
          ...tool,
          name: tool.name.trim() || 'Custom Tool',
        };
      const exists = state.tools.some((t) => t.id === normalized.id);
      if (!exists && state.tools.length >= MAX_USER_TOOLS) {
        return state;
      }
      const nextTools = exists
        ? state.tools.map((t) => (t.id === normalized.id ? { ...normalized } : t))
        : [...state.tools, { ...normalized }];

      const nextDefaults = mergeToolsWithFactoryDefaults(
        state.defaultTools.some((t) => t.id === normalized.id)
          ? state.defaultTools.map((t) =>
              t.id === normalized.id ? { ...normalized } : t
            )
          : [...state.defaultTools, { ...normalized }]
      );
      persistDefaultTools(nextDefaults);

      return {
        tools: nextTools,
        defaultTools: nextDefaults,
        job: {
          ...state.job,
          tool: { ...normalized },
        },
      };
    }),

  saveToolAsDefault: (tool) => {
    const target = tool ?? get().job.tool;
    get().upsertTool(target);
  },

  resetToolToFactoryDefault: (toolId) =>
    set((state) => {
      const factory = getFactoryDefaultTool(toolId);
      if (!factory) return state;

      const nextTools = state.tools.some((t) => t.id === toolId)
        ? state.tools.map((t) => (t.id === toolId ? { ...factory } : t))
        : [...state.tools, { ...factory }];
      const nextDefaults = mergeToolsWithFactoryDefaults(
        state.defaultTools.map((t) => (t.id === toolId ? { ...factory } : t))
      );
      persistDefaultTools(nextDefaults);

      return {
        tools: nextTools,
        defaultTools: nextDefaults,
        job: {
          ...state.job,
          tool: state.job.tool.id === toolId ? { ...factory } : state.job.tool,
          clearanceTool:
            state.job.clearanceTool?.id === toolId
              ? { ...factory }
              : state.job.clearanceTool,
          relief:
            state.job.relief?.roughingTool?.id === toolId
              ? { ...state.job.relief, roughingTool: { ...factory } }
              : state.job.relief,
        },
      };
    }),

  resetAllDefaultTools: () =>
    set((state) => {
      const factoryDefaults = DEFAULT_TOOLS.map((t) => ({ ...t }));
      persistDefaultTools(factoryDefaults);
      const factoryById = new Map(factoryDefaults.map((t) => [t.id, t]));
      const nextTools = state.tools.map((t) =>
        factoryById.has(t.id) ? { ...factoryById.get(t.id)! } : t
      );
      const activeFactory = factoryById.get(state.job.tool.id);
      const clearanceFactory = state.job.clearanceTool
        ? factoryById.get(state.job.clearanceTool.id)
        : undefined;
      const roughingFactory = state.job.relief?.roughingTool
        ? factoryById.get(state.job.relief.roughingTool.id)
        : undefined;

      return {
        tools: nextTools,
        defaultTools: factoryDefaults,
        job: {
          ...state.job,
          tool: activeFactory ? { ...activeFactory } : state.job.tool,
          clearanceTool: clearanceFactory
            ? { ...clearanceFactory }
            : state.job.clearanceTool,
          relief:
            state.job.relief && roughingFactory
              ? { ...state.job.relief, roughingTool: { ...roughingFactory } }
              : state.job.relief,
        },
      };
    }),

  exportToolLibraryJson: () => serializeToolLibraryToJson(get().tools),

  importToolLibraryJson: (json) => {
    const imported = parseToolLibraryFromJson(json);
    persistDefaultTools(imported);
    set((state) => {
      const byId = new Map(imported.map((t) => [t.id, t]));
      const nextActiveTool = byId.get(state.job.tool.id) ?? imported[0];
      const nextClearance = state.job.clearanceTool
        ? (byId.get(state.job.clearanceTool.id) ?? state.job.clearanceTool)
        : undefined;
      const nextRoughing = state.job.relief?.roughingTool
        ? (byId.get(state.job.relief.roughingTool.id) ?? state.job.relief.roughingTool)
        : undefined;
      return {
        tools: imported.map((t) => ({ ...t })),
        defaultTools: imported.map((t) => ({ ...t })),
        job: {
          ...state.job,
          tool: { ...nextActiveTool },
          clearanceTool: nextClearance ? { ...nextClearance } : undefined,
          relief: state.job.relief
            ? { ...state.job.relief, roughingTool: nextRoughing ? { ...nextRoughing } : undefined }
            : undefined,
        },
      };
    });
    return imported;
  },

  deleteTool: (toolId) =>
    set((state) => {
      if (state.tools.length <= 1) return state;
      const nextTools = state.tools.filter((t) => t.id !== toolId);
      if (nextTools.length === 0) return state;

      // Remove custom tools from persisted user defaults too (built-in IDs stay in defaults)
      let nextDefaults = state.defaultTools;
      if (!isBuiltinToolId(toolId)) {
        nextDefaults = state.defaultTools.filter((t) => t.id !== toolId);
        persistDefaultTools(nextDefaults);
      }

      const nextJobTool =
        state.job.tool.id === toolId ? { ...nextTools[0] } : state.job.tool;
      const nextClearance =
        state.job.clearanceTool?.id === toolId ? undefined : state.job.clearanceTool;
      return {
        tools: nextTools,
        defaultTools: nextDefaults,
        job: {
          ...state.job,
          tool: nextJobTool,
          clearanceTool: nextClearance,
        },
      };
    }),

  getProjectSnapshot: () => {
    const state = get();
    return {
      name: state.projectName.trim() || 'Untitled Project',
      savedAt: new Date().toISOString(),
      job: state.job,
      tools: state.tools,
      templates: state.templates,
      activeTemplateId: state.activeTemplateId,
      displayUnit: state.displayUnit,
      textParams: state.textParams,
      fontFamily: state.fontFamily,
      selectedContourIds: state.selectedContourIds,
    };
  },

  loadProjectSnapshot: (snapshot) => {
    persistTemplates(snapshot.templates);
    const validIds = new Set(snapshot.job.contours.map((c) => c.id));
    const safeSelected = snapshot.selectedContourIds.filter((id) => validIds.has(id));
    set({
      projectName: snapshot.name,
      lastSavedAt: snapshot.savedAt,
      job: {
        ...snapshot.job,
        layers: syncLayersWithContours(snapshot.job.layers, snapshot.job.contours),
      },
      tools: snapshot.tools.map((t) => ({ ...t })),
      templates: snapshot.templates,
      activeTemplateId: snapshot.activeTemplateId,
      displayUnit: snapshot.displayUnit,
      textParams: { ...snapshot.textParams },
      fontFamily: snapshot.fontFamily,
      selectedContourIds:
        safeSelected.length > 0
          ? safeSelected
          : snapshot.job.contours.slice(0, 1).map((c) => c.id),
      selectedOperationId: snapshot.job.operations?.[0]?.id ?? null,
    });
  },

  exportProjectJson: () => serializeProjectToJson(get().getProjectSnapshot()),

  importProjectJson: (json) => {
    const snapshot = parseProjectFromJson(json);
    get().loadProjectSnapshot(snapshot);
    return snapshot;
  },

  resetProject: () => {
    const freshTools = loadSavedDefaultTools();
    const freshTemplates = BUILTIN_TEMPLATES.map((tpl) => ({
      ...tpl,
      steps: tpl.steps.map((s) => ({ ...s, tool: { ...s.tool } })),
    }));
    const defaultRoughing =
      freshTools.find((t) => t.id === 'endmill-6.35') ?? freshTools[2] ?? freshTools[0];
    persistTemplates(freshTemplates);
    set({
      projectName: 'Untitled Project',
      lastSavedAt: null,
      autosaveStatus: 'idle',
      job: {
        ...INITIAL_JOB,
        tool: { ...freshTools[0] },
        inlay: INITIAL_JOB.inlay ? { ...INITIAL_JOB.inlay } : undefined,
        profileTabs: INITIAL_JOB.profileTabs ? { ...INITIAL_JOB.profileTabs } : undefined,
        relief: INITIAL_JOB.relief
          ? {
              ...INITIAL_JOB.relief,
              roughingTool: defaultRoughing ? { ...defaultRoughing } : undefined,
            }
          : undefined,
        layers: INITIAL_LAYERS.map((l) => ({ ...l })),
        postProcessor: { ...DEFAULT_POST_PROCESSOR },
        contours: INITIAL_JOB.contours.map((c) => ({
          ...c,
          points: c.points.map((p) => ({ ...p })),
        })),
      },
      tools: freshTools.map((t) => ({ ...t })),
      defaultTools: freshTools.map((t) => ({ ...t })),
      templates: freshTemplates,
      activeTemplateId: null,
      displayUnit: 'mm',
      textParams: { ...INITIAL_TEXT_PARAMS },
      fontFamily: 'OpenCarveForge Block',
      selectedContourIds: ['star-shield'],
      selectedOperationId: null,
    });
  },

  setActiveView: (activeView) => set({ activeView }),
  setCanvasTool: (canvasTool) => set({ canvasTool }),
  setSelectedContourIds: (ids) => set({ selectedContourIds: Array.from(new Set(ids)) }),
  setSelectedOperationId: (selectedOperationId) => set({ selectedOperationId }),

  selectAllVisibleContours: () => {
    const { job } = get();
    const lockedIds = new Set(
      (job.layers ?? []).filter((l) => l.locked).map((l) => l.id)
    );
    const selectable = getVisibleContours(job.contours, job.layers).filter(
      (c) => !lockedIds.has(c.layerId ?? DEFAULT_LAYER_ID)
    );
    set({ selectedContourIds: selectable.map((c) => c.id) });
  },

  clearSelection: () => set({ selectedContourIds: [] }),

  setDisplayUnit: (displayUnit) => set({ displayUnit }),

  setTextParams: (patch) =>
    set((state) => ({
      textParams: { ...state.textParams, ...patch },
    })),

  setFontFamily: (fontFamily) => set({ fontFamily }),

  setJob: (updater) =>
    set((state) => {
      const nextJob = typeof updater === 'function' ? updater(state.job) : updater;
      const syncedLayers = syncLayersWithContours(nextJob.layers, nextJob.contours);
      return {
        job: { ...nextJob, layers: syncedLayers },
      };
    }),

  updateTool: (patch) =>
    set((state) => {
      const updatedTool: ToolBit = { ...state.job.tool, ...patch };
      const nextTools = state.tools.some((t) => t.id === updatedTool.id)
        ? state.tools.map((t) => (t.id === updatedTool.id ? { ...updatedTool } : t))
        : state.tools;
      return {
        tools: nextTools,
        job: {
          ...state.job,
          tool: updatedTool,
        },
      };
    }),

  updatePostProcessor: (patch) =>
    set((state) => ({
      job: {
        ...state.job,
        postProcessor: {
          ...resolvePostProcessorConfig(state.job.postProcessor),
          ...patch,
        },
      },
    })),

  setContours: (incoming, options) =>
    set((state) => {
      const normalizedIncoming = incoming.map((c) => ({
        ...c,
        layerId: options?.layerId ?? c.layerId ?? DEFAULT_LAYER_ID,
      }));

      let nextContours: Contour2D[];
      let nextSelectedIds: string[];

      if (options?.append) {
        const deduped = ensureUniqueContourIds(state.job.contours, normalizedIncoming);
        nextContours = [...state.job.contours, ...deduped];
        nextSelectedIds = deduped.map((c) => c.id);
      } else {
        nextContours = ensureUniqueContourIds([], normalizedIncoming);
        nextSelectedIds = nextContours.map((c) => c.id);
      }

      const nextLayers = syncLayersWithContours(
        options?.append ? state.job.layers : undefined,
        nextContours
      );

      // Clean stale contour references on replace
      const validIds = new Set(nextContours.map((c) => c.id));
      const cleanIds = (ids: string[] | undefined) => {
        if (ids === undefined) return undefined;
        const kept = ids.filter((id) => validIds.has(id));
        return kept.length > 0 ? kept : undefined;
      };

      const nextOps = state.job.operations?.map((op) => ({
        ...op,
        contourIds: options?.append ? op.contourIds : cleanIds(op.contourIds),
        profileTabs:
          !options?.append && op.profileTabs?.manualTabs
            ? { ...op.profileTabs, manualTabs: undefined }
            : op.profileTabs,
      }));

      const nextProfileTabs =
        !options?.append && state.job.profileTabs?.manualTabs
          ? { ...state.job.profileTabs, manualTabs: undefined }
          : state.job.profileTabs;

      return {
        selectedContourIds: nextSelectedIds,
        job: {
          ...state.job,
          contours: nextContours,
          layers: nextLayers,
          targetContourIds: options?.append
            ? state.job.targetContourIds
            : cleanIds(state.job.targetContourIds),
          operations: nextOps,
          profileTabs: nextProfileTabs,
        },
      };
    }),

  setHeightmap: (heightmap) =>
    set((state) => ({
      job: {
        ...state.job,
        mode: 'relief',
        heightmap,
        operations: undefined,
      },
      activeTemplateId: null,
      selectedOperationId: null,
    })),

  setMultiToolOutputMode: (multiToolOutputMode) =>
    set((state) => ({
      job: { ...state.job, multiToolOutputMode },
    })),

  setOperations: (operations) =>
    set((state) => ({
      job: { ...state.job, operations },
      selectedOperationId:
        operations && operations.length > 0 ? operations[0].id : null,
    })),

  // ---- Layers ----
  addLayer: (name) => {
    const existing = get().job.layers ?? INITIAL_LAYERS;
    const id = `layer-${Date.now().toString(36)}-${existing.length + 1}`;
    const color = LAYER_COLOR_PALETTE[existing.length % LAYER_COLOR_PALETTE.length];
    const nextLayer: VectorLayer = {
      id,
      name: name?.trim() || `Layer ${existing.length + 1}`,
      visible: true,
      locked: false,
      color,
    };
    set((state) => ({
      job: {
        ...state.job,
        layers: [...(state.job.layers ?? INITIAL_LAYERS), nextLayer],
      },
    }));
    return id;
  },

  renameLayer: (layerId, name) =>
    set((state) => ({
      job: {
        ...state.job,
        layers: (state.job.layers ?? INITIAL_LAYERS).map((l) =>
          l.id === layerId ? { ...l, name: name.trim() || l.name } : l
        ),
      },
    })),

  toggleLayerVisibility: (layerId) =>
    set((state) => {
      const nextLayers = (state.job.layers ?? INITIAL_LAYERS).map((l) =>
        l.id === layerId ? { ...l, visible: !l.visible } : l
      );
      const hiddenIds = new Set(nextLayers.filter((l) => !l.visible).map((l) => l.id));
      const nextSelected = state.selectedContourIds.filter((cid) => {
        const c = state.job.contours.find((item) => item.id === cid);
        return c && !hiddenIds.has(c.layerId ?? DEFAULT_LAYER_ID);
      });
      return {
        selectedContourIds: nextSelected,
        job: { ...state.job, layers: nextLayers },
      };
    }),

  toggleLayerLock: (layerId) =>
    set((state) => {
      const nextLayers = (state.job.layers ?? INITIAL_LAYERS).map((l) =>
        l.id === layerId ? { ...l, locked: !l.locked } : l
      );
      const lockedIds = new Set(nextLayers.filter((l) => l.locked).map((l) => l.id));
      const nextSelected = state.selectedContourIds.filter((cid) => {
        const c = state.job.contours.find((item) => item.id === cid);
        return c && !lockedIds.has(c.layerId ?? DEFAULT_LAYER_ID);
      });
      return {
        selectedContourIds: nextSelected,
        job: { ...state.job, layers: nextLayers },
      };
    }),

  deleteLayer: (layerId) =>
    set((state) => {
      const layers = state.job.layers ?? INITIAL_LAYERS;
      if (layers.length <= 1) return state;
      const remaining = layers.filter((l) => l.id !== layerId);
      const fallbackLayerId = remaining[0].id;
      const nextContours = state.job.contours.map((c) =>
        (c.layerId ?? DEFAULT_LAYER_ID) === layerId
          ? { ...c, layerId: fallbackLayerId }
          : c
      );
      return {
        job: {
          ...state.job,
          layers: remaining,
          contours: nextContours,
        },
      };
    }),

  assignContoursToLayer: (contourIds, layerId) =>
    set((state) => {
      if (contourIds.length === 0) return state;
      const idSet = new Set(contourIds);
      const nextContours = state.job.contours.map((c) =>
        idSet.has(c.id) ? { ...c, layerId } : c
      );
      const nextLayers = syncLayersWithContours(state.job.layers, nextContours);
      return {
        job: {
          ...state.job,
          contours: nextContours,
          layers: nextLayers,
        },
      };
    }),

  selectLayerContours: (layerId) => {
    const { job } = get();
    const layer = (job.layers ?? []).find((l) => l.id === layerId);
    if (layer && (!layer.visible || layer.locked)) return;
    const ids = job.contours
      .filter((c) => (c.layerId ?? DEFAULT_LAYER_ID) === layerId)
      .map((c) => c.id);
    set({ selectedContourIds: ids });
  },

  // ---- CAD Transforms ----
  translateSelected: (dxMm, dyMm, contourIds) =>
    set((state) => {
      const ids = contourIds ?? state.selectedContourIds;
      if (ids.length === 0) return state;
      const nextContours = translateContours(state.job.contours, ids, dxMm, dyMm);
      const tabsPatch = transformJobTabs(state.job, ids, (p) => ({
        x: p.x + dxMm,
        y: p.y + dyMm,
      }));
      return {
        job: { ...state.job, contours: nextContours, ...tabsPatch },
      };
    }),

  scaleSelected: (sx, sy, pivot, contourIds) =>
    set((state) => {
      const ids = contourIds ?? state.selectedContourIds;
      if (ids.length === 0) return state;
      const idSet = new Set(ids);
      const selected = state.job.contours.filter((c) => idSet.has(c.id));
      const bounds = getContoursBounds(selected);
      if (!bounds) return state;
      const px = pivot?.x ?? bounds.cx;
      const py = pivot?.y ?? bounds.cy;
      const safeSx = Math.abs(sx) < 1e-6 ? (sx < 0 ? -1e-6 : 1e-6) : sx;
      const safeSy = Math.abs(sy) < 1e-6 ? (sy < 0 ? -1e-6 : 1e-6) : sy;

      const nextContours = scaleContours(state.job.contours, ids, safeSx, safeSy, {
        x: px,
        y: py,
      });
      const tabsPatch = transformJobTabs(state.job, ids, (p) => ({
        x: px + (p.x - px) * safeSx,
        y: py + (p.y - py) * safeSy,
      }));
      return {
        job: { ...state.job, contours: nextContours, ...tabsPatch },
      };
    }),

  rotateSelected: (angleDeg, pivot, contourIds) =>
    set((state) => {
      const ids = contourIds ?? state.selectedContourIds;
      if (ids.length === 0 || Math.abs(angleDeg) < 1e-9) return state;
      const idSet = new Set(ids);
      const selected = state.job.contours.filter((c) => idSet.has(c.id));
      const bounds = getContoursBounds(selected);
      if (!bounds) return state;
      const px = pivot?.x ?? bounds.cx;
      const py = pivot?.y ?? bounds.cy;
      const rad = (angleDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const nextContours = rotateContours(state.job.contours, ids, angleDeg, {
        x: px,
        y: py,
      });
      const tabsPatch = transformJobTabs(state.job, ids, (p) => {
        const dx = p.x - px;
        const dy = p.y - py;
        return {
          x: px + dx * cos - dy * sin,
          y: py + dx * sin + dy * cos,
        };
      });
      return {
        job: { ...state.job, contours: nextContours, ...tabsPatch },
      };
    }),

  mirrorSelected: (axis, pivot, contourIds) =>
    set((state) => {
      const ids = contourIds ?? state.selectedContourIds;
      if (ids.length === 0) return state;
      const idSet = new Set(ids);
      const selected = state.job.contours.filter((c) => idSet.has(c.id));
      const bounds = getContoursBounds(selected);
      if (!bounds) return state;
      const px = pivot?.x ?? bounds.cx;
      const py = pivot?.y ?? bounds.cy;

      const nextContours = mirrorContours(state.job.contours, ids, axis, {
        x: px,
        y: py,
      });
      const tabsPatch = transformJobTabs(state.job, ids, (p) =>
        axis === 'x' ? { x: 2 * px - p.x, y: p.y } : { x: p.x, y: 2 * py - p.y }
      );
      return {
        job: { ...state.job, contours: nextContours, ...tabsPatch },
      };
    }),

  alignSelected: (action, reference = 'auto', contourIds) =>
    set((state) => {
      const ids = contourIds ?? state.selectedContourIds;
      if (ids.length === 0) return state;
      const { contours: nextContours, deltas } = alignContours(
        state.job.contours,
        ids,
        action,
        state.job.stockWidthMm,
        state.job.stockHeightMm,
        reference
      );
      const tabsPatch = transformJobTabs(state.job, ids, (p, cid) => {
        const d = deltas.get(cid);
        return d ? { x: p.x + d.x, y: p.y + d.y } : p;
      });
      return {
        job: { ...state.job, contours: nextContours, ...tabsPatch },
      };
    }),

  distributeSelected: (axis, contourIds) =>
    set((state) => {
      const ids = contourIds ?? state.selectedContourIds;
      if (ids.length < 3) return state;
      const { contours: nextContours, deltas } = distributeContours(
        state.job.contours,
        ids,
        axis
      );
      const tabsPatch = transformJobTabs(state.job, ids, (p, cid) => {
        const d = deltas.get(cid);
        return d ? { x: p.x + d.x, y: p.y + d.y } : p;
      });
      return {
        job: { ...state.job, contours: nextContours, ...tabsPatch },
      };
    }),

  duplicateSelectedContours: () =>
    set((state) => {
      const idSet = new Set(state.selectedContourIds);
      const originals = state.job.contours.filter((c) => idSet.has(c.id));
      if (originals.length === 0) return state;

      const clones = ensureUniqueContourIds(
        state.job.contours,
        originals.map((c) => ({
          ...c,
          id: `${c.id}-copy`,
          name: c.name ? `${c.name} Copy` : undefined,
          points: c.points.map((p) => ({ x: p.x + 8, y: p.y - 8 })),
        }))
      );

      return {
        selectedContourIds: clones.map((c) => c.id),
        job: {
          ...state.job,
          contours: [...state.job.contours, ...clones],
        },
      };
    }),

  deleteSelectedContours: () =>
    set((state) => {
      const idSet = new Set(state.selectedContourIds);
      if (idSet.size === 0) return state;

      const nextContours = state.job.contours.filter((c) => !idSet.has(c.id));
      const cleanTabs = (tabs: HoldingTabParams | undefined) =>
        tabs?.manualTabs
          ? {
              ...tabs,
              manualTabs: tabs.manualTabs.filter(
                (t) => !t.contourId || !idSet.has(t.contourId)
              ),
            }
          : tabs;

      const cleanIdList = (ids: string[] | undefined) => {
        if (ids === undefined) return undefined;
        return ids.filter((id) => !idSet.has(id));
      };

      return {
        selectedContourIds: [],
        job: {
          ...state.job,
          contours: nextContours,
          targetContourIds: cleanIdList(state.job.targetContourIds),
          profileTabs: cleanTabs(state.job.profileTabs),
          operations: state.job.operations?.map((op) => ({
            ...op,
            contourIds: cleanIdList(op.contourIds),
            profileTabs: cleanTabs(op.profileTabs),
          })),
        },
      };
    }),

  addStockBorderContour: (marginMm = 8) =>
    set((state) => {
      const pad = Math.max(1, Math.min(marginMm, state.job.stockWidthMm / 4, state.job.stockHeightMm / 4));
      const w = state.job.stockWidthMm;
      const h = state.job.stockHeightMm;
      const layerId = 'layer-cutout';
      const candidate: Contour2D = {
        id: 'outer-cutout',
        name: 'Outer Cutout Frame',
        layerId,
        closed: true,
        points: [
          { x: pad, y: pad },
          { x: w - pad, y: pad },
          { x: w - pad, y: h - pad },
          { x: pad, y: h - pad },
        ],
      };
      const [unique] = ensureUniqueContourIds(state.job.contours, [candidate]);
      const nextContours = [...state.job.contours, unique];
      const nextLayers = syncLayersWithContours(state.job.layers, nextContours);
      return {
        selectedContourIds: [unique.id],
        job: {
          ...state.job,
          contours: nextContours,
          layers: nextLayers,
        },
      };
    }),

  // ---- Per-Operation Contour Subset Assignment ----
  assignSelectedToSingleOp: () =>
    set((state) => {
      if (state.selectedContourIds.length === 0) return state;
      return {
        job: {
          ...state.job,
          targetContourIds: [...state.selectedContourIds],
        },
      };
    }),

  clearSingleOpContourFilter: () =>
    set((state) => ({
      job: {
        ...state.job,
        targetContourIds: undefined,
      },
    })),

  addOperation: (mode = 'profile', assignCurrentSelection = true) => {
    const state = get();
    const id = `op-${Date.now().toString(36)}-${(state.job.operations?.length ?? 0) + 1}`;
    const tool = defaultToolForMode(mode, state.tools);
    const step: OperationStep = {
      id,
      name: `${defaultOpLabel(mode)} ${(state.job.operations?.length ?? 0) + 1}`,
      enabled: true,
      mode,
      tool,
      maxCutDepthMm: state.job.maxCutDepthMm,
      profileTabs:
        mode === 'profile'
          ? { tabWidthMm: 8.0, tabHeightMm: 2.0, tabCount: 4 }
          : undefined,
      inlay: mode.startsWith('inlay_') ? { ...(state.job.inlay ?? INITIAL_JOB.inlay!) } : undefined,
      relief: mode === 'relief' ? { ...(state.job.relief ?? INITIAL_JOB.relief!) } : undefined,
      contourIds:
        assignCurrentSelection && state.selectedContourIds.length > 0
          ? [...state.selectedContourIds]
          : undefined,
    };

    const existingOps = state.job.operations ?? [];
    set({
      activeTemplateId: null,
      selectedOperationId: id,
      job: {
        ...state.job,
        operations: [...existingOps, step],
      },
    });
    return id;
  },

  updateOperation: (stepId, patch) =>
    set((state) => {
      if (!state.job.operations) return state;
      return {
        job: {
          ...state.job,
          operations: state.job.operations.map((op) =>
            op.id === stepId ? { ...op, ...patch } : op
          ),
        },
      };
    }),

  removeOperation: (stepId) =>
    set((state) => {
      if (!state.job.operations) return state;
      const next = state.job.operations.filter((op) => op.id !== stepId);
      return {
        activeTemplateId: next.length === 0 ? null : state.activeTemplateId,
        selectedOperationId:
          state.selectedOperationId === stepId
            ? (next[0]?.id ?? null)
            : state.selectedOperationId,
        job: {
          ...state.job,
          operations: next.length > 0 ? next : undefined,
        },
      };
    }),

  moveOperation: (stepId, direction) =>
    set((state) => {
      const ops = state.job.operations;
      if (!ops) return state;
      const idx = ops.findIndex((o) => o.id === stepId);
      if (idx < 0) return state;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= ops.length) return state;
      const next = [...ops];
      [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
      return {
        job: { ...state.job, operations: next },
      };
    }),

  assignContoursToOperation: (stepId, contourIds) =>
    set((state) => {
      if (!state.job.operations) return state;
      return {
        job: {
          ...state.job,
          operations: state.job.operations.map((op) =>
            op.id === stepId
              ? {
                  ...op,
                  contourIds: contourIds ? Array.from(new Set(contourIds)) : undefined,
                  layerIds: contourIds ? undefined : op.layerIds,
                }
              : op
          ),
        },
      };
    }),

  assignLayersToOperation: (stepId, layerIds) =>
    set((state) => {
      if (!state.job.operations) return state;
      return {
        job: {
          ...state.job,
          operations: state.job.operations.map((op) =>
            op.id === stepId
              ? {
                  ...op,
                  layerIds: layerIds ? Array.from(new Set(layerIds)) : undefined,
                  contourIds: layerIds ? undefined : op.contourIds,
                }
              : op
          ),
        },
      };
    }),

  // ---- Interactive Holding Tabs ----
  addManualTab: (tabInput, operationStepId) =>
    set((state) => {
      const targetStepId = resolveTabTargetStepId(
        state.job,
        state.selectedOperationId,
        operationStepId
      );
      const nextJob = updateTargetProfileTabs(state.job, targetStepId, (prev) => {
        const existing = prev.manualTabs ?? [];
        const newTab: ManualHoldingTab = {
          id: tabInput.id ?? `tab-${Date.now().toString(36)}-${existing.length + 1}`,
          contourId: tabInput.contourId,
          x: tabInput.x,
          y: tabInput.y,
          widthMm: tabInput.widthMm ?? prev.tabWidthMm,
          heightMm: tabInput.heightMm ?? prev.tabHeightMm,
        };
        const nextTabs = [...existing, newTab];
        return {
          ...prev,
          tabCount: Math.max(prev.tabCount, nextTabs.length),
          manualTabs: nextTabs,
        };
      });
      return { job: nextJob };
    }),

  moveManualTab: (tabId, x, y, contourId, operationStepId) =>
    set((state) => {
      const targetStepId = resolveTabTargetStepId(
        state.job,
        state.selectedOperationId,
        operationStepId
      );
      const nextJob = updateTargetProfileTabs(state.job, targetStepId, (prev) => ({
        ...prev,
        manualTabs: (prev.manualTabs ?? []).map((t) =>
          t.id === tabId
            ? { ...t, x, y, contourId: contourId ?? t.contourId }
            : t
        ),
      }));
      return { job: nextJob };
    }),

  removeManualTab: (tabId, operationStepId) =>
    set((state) => {
      const targetStepId = resolveTabTargetStepId(
        state.job,
        state.selectedOperationId,
        operationStepId
      );
      const nextJob = updateTargetProfileTabs(state.job, targetStepId, (prev) => {
        const nextTabs = (prev.manualTabs ?? []).filter((t) => t.id !== tabId);
        return {
          ...prev,
          manualTabs: nextTabs.length > 0 ? nextTabs : undefined,
        };
      });
      return { job: nextJob };
    }),

  autoPopulateManualTabs: (operationStepId) =>
    set((state) => {
      const targetStepId = resolveTabTargetStepId(
        state.job,
        state.selectedOperationId,
        operationStepId
      );
      const op = targetStepId
        ? state.job.operations?.find((o) => o.id === targetStepId)
        : undefined;
      const targetContours = op
        ? resolveOperationContours(
            state.job.contours,
            state.job.layers,
            op.contourIds,
            op.layerIds
          )
        : resolveOperationContours(
            state.job.contours,
            state.job.layers,
            state.job.targetContourIds
          );

      const nextJob = updateTargetProfileTabs(state.job, targetStepId, (prev) => {
        const count = Math.max(1, prev.tabCount || 4);
        const generated = generateAutoTabsForContours(
          targetContours,
          count,
          prev.tabWidthMm,
          prev.tabHeightMm
        );
        return {
          ...prev,
          manualTabs: generated,
        };
      });
      return { job: nextJob };
    }),

  clearManualTabs: (operationStepId) =>
    set((state) => {
      const targetStepId = resolveTabTargetStepId(
        state.job,
        state.selectedOperationId,
        operationStepId
      );
      const nextJob = updateTargetProfileTabs(state.job, targetStepId, (prev) => ({
        ...prev,
        manualTabs: undefined,
      }));
      return { job: nextJob };
    }),

  // ---- Templates ----
  applyTemplate: (templateId) => {
    if (!templateId) {
      set((state) => ({
        activeTemplateId: null,
        selectedOperationId: null,
        job: { ...state.job, operations: undefined },
      }));
      return;
    }
    const found = get().templates.find((t) => t.id === templateId);
    if (!found) return;
    const ops = found.steps.map((s) => ({
      ...s,
      tool: { ...s.tool },
      clearanceTool: s.clearanceTool ? { ...s.clearanceTool } : undefined,
      profileTabs: s.profileTabs ? { ...s.profileTabs } : undefined,
      inlay: s.inlay ? { ...s.inlay } : undefined,
      relief: s.relief
        ? {
            ...s.relief,
            roughingTool: s.relief.roughingTool ? { ...s.relief.roughingTool } : undefined,
          }
        : undefined,
      invertRaised: s.invertRaised ? { ...s.invertRaised } : undefined,
    }));
    set((state) => ({
      activeTemplateId: found.id,
      selectedOperationId: ops[0]?.id ?? null,
      job: {
        ...state.job,
        operations: ops,
      },
    }));
  },

  saveTemplate: (template) => {
    const clean = sanitizeTemplate(template);
    const current = get().templates;
    const existingIdx = current.findIndex((t) => t.id === clean.id);
    const next =
      existingIdx >= 0
        ? current.map((t, idx) => (idx === existingIdx ? clean : t))
        : [...current, clean];
    persistTemplates(next);
    set({ templates: next });
  },

  deleteTemplate: (templateId) => {
    if (isBuiltinTemplateId(templateId)) return;
    const next = get().templates.filter((t) => t.id !== templateId);
    persistTemplates(next);
    set((state) => ({
      templates: next,
      activeTemplateId: state.activeTemplateId === templateId ? null : state.activeTemplateId,
      selectedOperationId:
        state.activeTemplateId === templateId ? null : state.selectedOperationId,
      job:
        state.activeTemplateId === templateId
          ? { ...state.job, operations: undefined }
          : state.job,
    }));
  },

  importTemplateJson: (json) => {
    const parsed = parseTemplateFromJson(json);
    const finalTemplate = isBuiltinTemplateId(parsed.id)
      ? cloneTemplate(parsed, parsed.name)
      : parsed;
    get().saveTemplate(finalTemplate);
    return finalTemplate;
  },

  exportTemplateJson: (templateId) => {
    const found = get().templates.find((t) => t.id === templateId);
    return found ? serializeTemplateToJson(found) : null;
  },
}));
