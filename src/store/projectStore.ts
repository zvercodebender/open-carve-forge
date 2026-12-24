import { create } from 'zustand';
import { DEFAULT_TOOLS } from '../cam/presets';
import {
  BUILTIN_TEMPLATES,
  parseTemplateFromJson,
  serializeTemplateToJson,
} from '../cam/templates';
import {
  Contour2D,
  HeightmapGrid,
  JobConfig,
  MultiToolOutputMode,
  OperationStep,
  TextEngravingParams,
  ToolBit,
  ToolpathTemplate,
} from '../cam/types';
import { DisplayUnit } from '../utils/units';

const TEMPLATES_STORAGE_KEY = 'open-carve-forge:templates:v1';

const INITIAL_JOB: JobConfig = {
  stockWidthMm: 100,
  stockHeightMm: 100,
  stockThicknessMm: 19,
  safeZMm: 5,
  maxCutDepthMm: 6,
  origin: 'center',
  tool: DEFAULT_TOOLS[0],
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
    roughingTool: DEFAULT_TOOLS[2],
  },
  multiToolOutputMode: 'combined',
  contours: [
    {
      id: 'star-shield',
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
    const raw = globalThis.localStorage.getItem(TEMPLATES_STORAGE_KEY);
    if (!raw) return BUILTIN_TEMPLATES;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return BUILTIN_TEMPLATES;
    return parsed as ToolpathTemplate[];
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
  text: 'OPEN\nVCARVE',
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

export interface ProjectState {
  job: JobConfig;
  tools: ToolBit[];
  templates: ToolpathTemplate[];
  activeTemplateId: string | null;
  displayUnit: DisplayUnit;
  textParams: TextEngravingParams;
  fontFamily: string;

  setDisplayUnit: (unit: DisplayUnit) => void;
  setTextParams: (patch: Partial<TextEngravingParams>) => void;
  setFontFamily: (name: string) => void;
  setJob: (updater: JobConfig | ((prev: JobConfig) => JobConfig)) => void;
  updateTool: (patch: Partial<ToolBit>) => void;
  setContours: (contours: Contour2D[]) => void;
  setHeightmap: (heightmap: HeightmapGrid) => void;
  setMultiToolOutputMode: (mode: MultiToolOutputMode) => void;
  setOperations: (operations: OperationStep[] | undefined) => void;
  applyTemplate: (templateId: string | null) => void;
  saveTemplate: (template: ToolpathTemplate) => void;
  deleteTemplate: (templateId: string) => void;
  importTemplateJson: (json: string) => ToolpathTemplate;
  exportTemplateJson: (templateId: string) => string | null;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  job: INITIAL_JOB,
  tools: DEFAULT_TOOLS,
  templates: loadSavedTemplates(),
  activeTemplateId: null,
  displayUnit: 'mm',
  textParams: INITIAL_TEXT_PARAMS,
  fontFamily: 'OpenCarveForge Block',

  setDisplayUnit: (displayUnit) => set({ displayUnit }),

  setTextParams: (patch) =>
    set((state) => ({
      textParams: { ...state.textParams, ...patch },
    })),

  setFontFamily: (fontFamily) => set({ fontFamily }),

  setJob: (updater) =>
    set((state) => ({
      job: typeof updater === 'function' ? updater(state.job) : updater,
    })),

  updateTool: (patch) =>
    set((state) => ({
      job: {
        ...state.job,
        tool: { ...state.job.tool, ...patch },
      },
    })),

  setContours: (contours) =>
    set((state) => ({
      job: { ...state.job, contours },
    })),

  setHeightmap: (heightmap) =>
    set((state) => ({
      job: {
        ...state.job,
        mode: 'relief',
        heightmap,
        operations: undefined,
      },
      activeTemplateId: null,
    })),

  setMultiToolOutputMode: (multiToolOutputMode) =>
    set((state) => ({
      job: { ...state.job, multiToolOutputMode },
    })),

  setOperations: (operations) =>
    set((state) => ({
      job: { ...state.job, operations },
    })),

  applyTemplate: (templateId) => {
    if (!templateId) {
      set((state) => ({
        activeTemplateId: null,
        job: { ...state.job, operations: undefined },
      }));
      return;
    }
    const found = get().templates.find((t) => t.id === templateId);
    if (!found) return;
    set((state) => ({
      activeTemplateId: found.id,
      job: {
        ...state.job,
        operations: found.steps.map((s) => ({ ...s, tool: { ...s.tool } })),
      },
    }));
  },

  saveTemplate: (template) => {
    const existing = get().templates.filter((t) => t.id !== template.id);
    const next = [...existing, template];
    persistTemplates(next);
    set({ templates: next });
  },

  deleteTemplate: (templateId) => {
    const next = get().templates.filter((t) => t.id !== templateId);
    persistTemplates(next);
    set((state) => ({
      templates: next,
      activeTemplateId: state.activeTemplateId === templateId ? null : state.activeTemplateId,
      job:
        state.activeTemplateId === templateId
          ? { ...state.job, operations: undefined }
          : state.job,
    }));
  },

  importTemplateJson: (json) => {
    const parsed = parseTemplateFromJson(json);
    get().saveTemplate(parsed);
    return parsed;
  },

  exportTemplateJson: (templateId) => {
    const found = get().templates.find((t) => t.id === templateId);
    return found ? serializeTemplateToJson(found) : null;
  },
}));
