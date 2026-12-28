import { applyInvertRaisedContours, resolveOperationContours } from './cad';
import { DEFAULT_TOOLS } from './presets';
import {
  CleanupPassDirection,
  HoldingTabParams,
  InlayParams,
  InvertFrameShape,
  InvertRaisedParams,
  JobConfig,
  OperationMode,
  OperationStep,
  PlugBorderShape,
  ReliefParams,
  ToolBit,
  ToolpathTemplate,
  ToolType,
} from './types';

const MAX_TEMPLATE_STEPS = 32;
/** Maximum allowed raw `.ocf-template.json` payload size (256 KB) to guard against accidental binary/oversized imports. */
export const MAX_TEMPLATE_JSON_BYTES = 256 * 1024;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_OPERATION_MODES = new Set<OperationMode>([
  'vcarve',
  'inlay_female_pocket',
  'inlay_male_plug',
  'pocket',
  'profile',
  'relief',
]);
const VALID_TOOL_TYPES = new Set<ToolType>([
  'vbit',
  'endmill',
  'tapered_ballnose',
  'surfacing',
]);
const VALID_CLEANUP_DIRECTIONS = new Set<CleanupPassDirection>([
  'concentric',
  'linear_x',
  'linear_y',
  'crosshatch',
]);
const VALID_RELIEF_STRATEGIES = new Set<ReliefParams['strategy']>([
  'raster_x',
  'raster_y',
  'raster_45',
]);
const VALID_INVERT_SHAPES = new Set<InvertFrameShape>(['box', 'rounded_box', 'circle']);
const VALID_PLUG_BORDERS = new Set<PlugBorderShape>(['none', 'box', 'circle']);

function requirePreset(id: string): ToolBit {
  const found = DEFAULT_TOOLS.find((t) => t.id === id);
  return found ? { ...found } : { ...DEFAULT_TOOLS[0] };
}

/**
 * Built-in reusable multi-operation toolpath templates for batch woodworking jobs.
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export const BUILTIN_TEMPLATES: ToolpathTemplate[] = [
  {
    id: 'pocket-vcarve-cutout',
    name: 'Pocket + V-Carve + Cutout with Tabs',
    description:
      '1/4" pocket clearing, 60° V-carve detail pass, and 1/4" outer profile cutout with holding tabs.',
    steps: [
      {
        id: 'step-pocket',
        name: '1/4" Pocket Clearing',
        enabled: true,
        mode: 'pocket',
        tool: requirePreset('endmill-6.35'),
        maxCutDepthMm: 3.0,
      },
      {
        id: 'step-vcarve',
        name: '60° V-Carve Detail',
        enabled: true,
        mode: 'vcarve',
        tool: requirePreset('vbit-60'),
        maxCutDepthMm: 4.5,
      },
      {
        id: 'step-profile',
        name: '1/4" Profile Cutout (Tabs)',
        enabled: true,
        mode: 'profile',
        tool: requirePreset('endmill-6.35'),
        maxCutDepthMm: 6.0,
        profileTabs: {
          tabWidthMm: 8.0,
          tabHeightMm: 2.0,
          tabCount: 4,
        },
      },
    ],
  },
  {
    id: 'rest-pocket-sign',
    name: 'Rough + Rest Pocket + Cutout',
    description:
      '1/4" roughing pocket, 1/16" corner rest-machining pass, and 1/4" profile cutout with tabs.',
    steps: [
      {
        id: 'step-rough-pocket',
        name: '1/4" Roughing Pocket',
        enabled: true,
        mode: 'pocket',
        tool: requirePreset('endmill-6.35'),
        maxCutDepthMm: 4.0,
      },
      {
        id: 'step-rest-pocket',
        name: '1/16" Rest Corner Cleanup',
        enabled: true,
        mode: 'pocket',
        tool: requirePreset('endmill-1.5875'),
        clearanceTool: requirePreset('endmill-6.35'),
        maxCutDepthMm: 4.0,
      },
      {
        id: 'step-cutout',
        name: '1/4" Profile Cutout',
        enabled: true,
        mode: 'profile',
        tool: requirePreset('endmill-6.35'),
        maxCutDepthMm: 6.0,
        profileTabs: {
          tabWidthMm: 8.0,
          tabHeightMm: 2.0,
          tabCount: 4,
        },
      },
    ],
  },
  {
    id: 'relief-rough-finish',
    name: '3D Relief (1/4" Rough + 0.5mm TBN Finish)',
    description:
      'Z-level roughing with a 1/4" upcut end mill followed by a 0.5 mm tapered ball-nose finishing raster.',
    steps: [
      {
        id: 'step-relief',
        name: '3D Relief Rough & Finish',
        enabled: true,
        mode: 'relief',
        tool: requirePreset('tbn-0.5'),
        maxCutDepthMm: 8.0,
        relief: {
          strategy: 'raster_x',
          includeRoughing: true,
          roughingAllowanceMm: 0.5,
          roughingTool: requirePreset('endmill-6.35'),
        },
      },
    ],
  },
];

/**
 * Resolves a single `OperationStep` against a base `JobConfig` into an executable job,
 * filtering contours by layer visibility and any per-step `contourIds` / `layerIds` subset.
 */
export function createJobForStep(baseJob: JobConfig, step: OperationStep): JobConfig {
  const resolvedContours = resolveOperationContours(
    baseJob.contours,
    baseJob.layers,
    step.contourIds,
    step.layerIds
  );
  const invertRaised = step.invertRaised ?? baseJob.invertRaised;
  const stepContours =
    (step.mode === 'vcarve' || step.mode === 'pocket') && invertRaised?.enabled
      ? applyInvertRaisedContours(resolvedContours, invertRaised)
      : resolvedContours;
  return {
    ...baseJob,
    mode: step.mode,
    tool: step.tool,
    maxCutDepthMm: step.maxCutDepthMm ?? baseJob.maxCutDepthMm,
    inlay: step.inlay ?? baseJob.inlay,
    profileTabs: step.profileTabs ?? baseJob.profileTabs,
    clearanceTool: step.clearanceTool ?? baseJob.clearanceTool,
    cleanupDirection: step.cleanupDirection ?? baseJob.cleanupDirection,
    invertRaised,
    relief: step.relief ?? baseJob.relief,
    contours: stepContours,
    targetContourIds: undefined,
    // Prevent recursive multi-step expansion when running an individual step
    operations: undefined,
  };
}

/**
 * Normalizes a human-readable project name into a lowercase filename slug.
 * Returns an empty string when unset, blank, or still set to the default `"Untitled Project"`.
 * @param projectName Optional project title.
 * @returns URL/filesystem-safe slug or `""` when no custom project name is set.
 */
export function normalizeProjectSlug(projectName?: string): string {
  const trimmed = projectName?.trim() ?? '';
  if (!trimmed || trimmed.toLowerCase() === 'untitled project') {
    return '';
  }
  return trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Generates a deterministic CNCjs-friendly `.nc` filename for a step inside a multi-tool job.
 * When `projectName` is set (non-empty and not `"Untitled Project"`), inserts the project slug
 * between the numeric prefix (`01-`, `02-`, ...) and the step/tool slug.
 * @param stepIndex Zero-based step index.
 * @param step Operation step metadata.
 * @param projectName Optional project name.
 * @returns Numbered `.nc` filename (e.g. `01-my-sign-v-carve-vbit-60.nc`).
 */
export function buildStepFilename(
  stepIndex: number,
  step: OperationStep,
  projectName?: string
): string {
  const num = String(stepIndex + 1).padStart(2, '0');
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const projectSlug = normalizeProjectSlug(projectName);
  const stepSlug = slug(step.name || step.mode);
  const toolSlug = slug(step.tool.id || step.tool.name);
  return projectSlug
    ? `${num}-${projectSlug}-${stepSlug}-${toolSlug}.nc`
    : `${num}-${stepSlug}-${toolSlug}.nc`;
}

/**
 * Inserts a project name slug between the leading numeric prefix (`01-`, `02-`, ...)
 * and the rest of a numbered step `.nc` filename, avoiding duplicate insertion.
 * @param stepFilename Base numbered step filename (e.g. `01-flat-clearance-endmill.nc`).
 * @param projectName Optional project name.
 * @returns Updated `.nc` filename with the project slug inserted after the number prefix.
 */
export function applyProjectNameToStepFilename(
  stepFilename: string,
  projectName?: string
): string {
  const projectSlug = normalizeProjectSlug(projectName);
  if (!projectSlug) return stepFilename;
  const match = /^(\d+-)(.+)$/.exec(stepFilename);
  if (!match) {
    return stepFilename.startsWith(`${projectSlug}-`)
      ? stepFilename
      : `${projectSlug}-${stepFilename}`;
  }
  const [, prefix, rest] = match;
  if (rest.startsWith(`${projectSlug}-`)) return stepFilename;
  return `${prefix}${projectSlug}-${rest}`;
}

/**
 * Generates a deterministic `.nc` filename for single-file / combined GRBL export.
 * Uses the project slug prefix when a custom project name is set, otherwise `open-carve-forge-`.
 * @param modeOrTemplateId Active template ID or operation mode.
 * @param projectName Optional project name.
 * @returns `.nc` filename.
 */
export function buildSingleNcFilename(
  modeOrTemplateId: string,
  projectName?: string
): string {
  const projectSlug = normalizeProjectSlug(projectName);
  return `${projectSlug || 'open-carve-forge'}-${modeOrTemplateId}.nc`;
}

export function serializeTemplateToJson(template: ToolpathTemplate): string {
  return JSON.stringify(sanitizeTemplate(template), null, 2);
}

/**
 * Returns `true` when `templateId` matches one of OpenCarveForge's built-in templates.
 * @param templateId Template identifier string.
 */
export function isBuiltinTemplateId(templateId: string): boolean {
  return BUILTIN_TEMPLATES.some((t) => t.id === templateId);
}

/**
 * Generates a sanitized `.ocf-template.json` filename for exporting a toolpath template.
 * Strips path separators, traversal sequences, and control characters.
 * @param template Toolpath template to export.
 * @returns Safe download filename ending in `.ocf-template.json`.
 */
export function buildTemplateFilename(template: Pick<ToolpathTemplate, 'id' | 'name'>): string {
  const base = (template.name || template.id || 'custom-template')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${base || 'custom-template'}.ocf-template.json`;
}

function generateCustomTemplateId(prefix = 'custom-tpl'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function sanitizeShortText(raw: unknown, fallback: string, maxLen = 120): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function requireFiniteInRange(
  raw: unknown,
  label: string,
  min: number,
  max: number
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`Invalid template JSON: "${label}" must be a finite number.`);
  }
  if (raw < min || raw > max) {
    throw new Error(
      `Invalid template JSON: "${label}" (${raw}) must be between ${min} and ${max}.`
    );
  }
  return raw;
}

function optionalFiniteInRange(
  raw: unknown,
  label: string,
  min: number,
  max: number
): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  return requireFiniteInRange(raw, label, min, max);
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function sanitizeToolBit(raw: unknown, label: string): ToolBit {
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid template JSON: "${label}" must be an object.`);
  }
  const typeRaw = ownProp(raw, 'type');
  if (typeof typeRaw !== 'string' || !VALID_TOOL_TYPES.has(typeRaw as ToolType)) {
    throw new Error(`Invalid template JSON: "${label}.type" is not a supported tool type.`);
  }

  const tool: ToolBit = {
    id: sanitizeShortText(ownProp(raw, 'id'), 'custom-tool', 80),
    name: sanitizeShortText(ownProp(raw, 'name'), 'Custom Tool', 120),
    type: typeRaw as ToolType,
    diameterMm: requireFiniteInRange(ownProp(raw, 'diameterMm'), `${label}.diameterMm`, 0.05, 150),
    stepdownMm: requireFiniteInRange(ownProp(raw, 'stepdownMm'), `${label}.stepdownMm`, 0.05, 50),
    stepoverRatio: requireFiniteInRange(
      ownProp(raw, 'stepoverRatio'),
      `${label}.stepoverRatio`,
      0.05,
      1.0
    ),
    feedRateMmMin: requireFiniteInRange(
      ownProp(raw, 'feedRateMmMin'),
      `${label}.feedRateMmMin`,
      10,
      20000
    ),
    plungeRateMmMin: requireFiniteInRange(
      ownProp(raw, 'plungeRateMmMin'),
      `${label}.plungeRateMmMin`,
      10,
      10000
    ),
    spindleRpm: Math.round(
      requireFiniteInRange(ownProp(raw, 'spindleRpm'), `${label}.spindleRpm`, 0, 60000)
    ),
  };

  const angleDeg = optionalFiniteInRange(ownProp(raw, 'angleDeg'), `${label}.angleDeg`, 5, 175);
  if (angleDeg !== undefined) tool.angleDeg = angleDeg;

  const tipDiameterMm = optionalFiniteInRange(
    ownProp(raw, 'tipDiameterMm'),
    `${label}.tipDiameterMm`,
    0,
    50
  );
  if (tipDiameterMm !== undefined) tool.tipDiameterMm = tipDiameterMm;

  return tool;
}

function sanitizeProfileTabs(raw: unknown, label: string): HoldingTabParams | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid template JSON: "${label}" must be an object.`);
  }
  return {
    tabWidthMm: requireFiniteInRange(ownProp(raw, 'tabWidthMm'), `${label}.tabWidthMm`, 0.5, 100),
    tabHeightMm: requireFiniteInRange(ownProp(raw, 'tabHeightMm'), `${label}.tabHeightMm`, 0.1, 50),
    tabCount: Math.round(requireFiniteInRange(ownProp(raw, 'tabCount'), `${label}.tabCount`, 0, 64)),
  };
}

function sanitizeInlay(raw: unknown, label: string): InlayParams | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid template JSON: "${label}" must be an object.`);
  }
  const mirrorAxis = ownProp(raw, 'mirrorAxis') === 'y' ? 'y' : 'x';
  const inlay: InlayParams = {
    inlayDepthMm: requireFiniteInRange(
      ownProp(raw, 'inlayDepthMm'),
      `${label}.inlayDepthMm`,
      0.1,
      50
    ),
    glueGapMm: requireFiniteInRange(ownProp(raw, 'glueGapMm'), `${label}.glueGapMm`, 0, 20),
    topAirGapMm: requireFiniteInRange(ownProp(raw, 'topAirGapMm'), `${label}.topAirGapMm`, 0, 20),
    mirrorAxis,
  };
  const borderRaw = ownProp(raw, 'plugBorderShape');
  if (typeof borderRaw === 'string' && VALID_PLUG_BORDERS.has(borderRaw as PlugBorderShape)) {
    inlay.plugBorderShape = borderRaw as PlugBorderShape;
  }
  const margin = optionalFiniteInRange(
    ownProp(raw, 'plugBorderMarginMm'),
    `${label}.plugBorderMarginMm`,
    0,
    100
  );
  if (margin !== undefined) inlay.plugBorderMarginMm = margin;
  const useMedial = ownProp(raw, 'useMedialAxis');
  if (typeof useMedial === 'boolean') inlay.useMedialAxis = useMedial;
  return inlay;
}

function sanitizeRelief(raw: unknown, label: string): ReliefParams | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid template JSON: "${label}" must be an object.`);
  }
  const stratRaw = ownProp(raw, 'strategy');
  const strategy =
    typeof stratRaw === 'string' &&
    VALID_RELIEF_STRATEGIES.has(stratRaw as ReliefParams['strategy'])
      ? (stratRaw as ReliefParams['strategy'])
      : 'raster_x';
  const relief: ReliefParams = {
    strategy,
    includeRoughing: Boolean(ownProp(raw, 'includeRoughing')),
    roughingAllowanceMm: requireFiniteInRange(
      ownProp(raw, 'roughingAllowanceMm') ?? 0.5,
      `${label}.roughingAllowanceMm`,
      0,
      20
    ),
  };
  const roughingToolRaw = ownProp(raw, 'roughingTool');
  if (roughingToolRaw !== undefined && roughingToolRaw !== null) {
    relief.roughingTool = sanitizeToolBit(roughingToolRaw, `${label}.roughingTool`);
  }
  return relief;
}

function sanitizeInvertRaised(raw: unknown, label: string): InvertRaisedParams | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid template JSON: "${label}" must be an object.`);
  }
  const out: InvertRaisedParams = {
    enabled: Boolean(ownProp(raw, 'enabled')),
  };
  const shapeRaw = ownProp(raw, 'frameShape');
  if (typeof shapeRaw === 'string' && VALID_INVERT_SHAPES.has(shapeRaw as InvertFrameShape)) {
    out.frameShape = shapeRaw as InvertFrameShape;
  }
  const marginMm = optionalFiniteInRange(ownProp(raw, 'marginMm'), `${label}.marginMm`, 0, 200);
  if (marginMm !== undefined) out.marginMm = marginMm;
  const cornerRadiusMm = optionalFiniteInRange(
    ownProp(raw, 'cornerRadiusMm'),
    `${label}.cornerRadiusMm`,
    0,
    100
  );
  if (cornerRadiusMm !== undefined) out.cornerRadiusMm = cornerRadiusMm;
  return out;
}

function sanitizeOperationStep(raw: unknown, idx: number): OperationStep {
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid template JSON: step[${idx}] must be an object.`);
  }
  const modeRaw = ownProp(raw, 'mode');
  if (typeof modeRaw !== 'string' || !VALID_OPERATION_MODES.has(modeRaw as OperationMode)) {
    throw new Error(
      `Invalid template JSON: step[${idx}].mode ("${String(modeRaw)}") is not a valid OperationMode.`
    );
  }
  const step: OperationStep = {
    id: sanitizeShortText(ownProp(raw, 'id'), `step-${idx + 1}`, 80),
    name: sanitizeShortText(ownProp(raw, 'name'), `Step ${idx + 1}`, 120),
    enabled: ownProp(raw, 'enabled') !== false,
    mode: modeRaw as OperationMode,
    tool: sanitizeToolBit(ownProp(raw, 'tool'), `step[${idx}].tool`),
  };

  const maxCutDepthMm = optionalFiniteInRange(
    ownProp(raw, 'maxCutDepthMm'),
    `step[${idx}].maxCutDepthMm`,
    0.05,
    200
  );
  if (maxCutDepthMm !== undefined) step.maxCutDepthMm = maxCutDepthMm;

  const clearanceRaw = ownProp(raw, 'clearanceTool');
  if (clearanceRaw !== undefined && clearanceRaw !== null) {
    step.clearanceTool = sanitizeToolBit(clearanceRaw, `step[${idx}].clearanceTool`);
  }

  const cleanupDirRaw = ownProp(raw, 'cleanupDirection');
  if (
    typeof cleanupDirRaw === 'string' &&
    VALID_CLEANUP_DIRECTIONS.has(cleanupDirRaw as CleanupPassDirection)
  ) {
    step.cleanupDirection = cleanupDirRaw as CleanupPassDirection;
  }

  const profileTabs = sanitizeProfileTabs(ownProp(raw, 'profileTabs'), `step[${idx}].profileTabs`);
  if (profileTabs) step.profileTabs = profileTabs;

  const inlay = sanitizeInlay(ownProp(raw, 'inlay'), `step[${idx}].inlay`);
  if (inlay) step.inlay = inlay;

  const relief = sanitizeRelief(ownProp(raw, 'relief'), `step[${idx}].relief`);
  if (relief) step.relief = relief;

  const invertRaised = sanitizeInvertRaised(
    ownProp(raw, 'invertRaised'),
    `step[${idx}].invertRaised`
  );
  if (invertRaised) step.invertRaised = invertRaised;

  return step;
}

/**
 * Validates and constructs a clean, allowlisted `ToolpathTemplate` snapshot from untrusted
 * input, rejecting invalid modes, non-finite/out-of-range dimensions (`mm`), empty step lists,
 * and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 * @param raw Candidate template object.
 * @returns Sanitized `ToolpathTemplate` safe for store persistence and CAM execution.
 */
export function sanitizeTemplate(raw: unknown): ToolpathTemplate {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid template JSON: expected an object.');
  }
  const idRaw = ownProp(raw, 'id');
  const nameRaw = ownProp(raw, 'name');
  const stepsRaw = ownProp(raw, 'steps');

  if (typeof idRaw !== 'string' || !idRaw.trim()) {
    throw new Error('Invalid template JSON: missing "id".');
  }
  if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
    throw new Error('Invalid template JSON: missing "name".');
  }
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
    throw new Error('Invalid template JSON: "steps" must be a non-empty array.');
  }
  if (stepsRaw.length > MAX_TEMPLATE_STEPS) {
    throw new Error(
      `Invalid template JSON: too many steps (${stepsRaw.length}; max ${MAX_TEMPLATE_STEPS}).`
    );
  }

  return {
    id: sanitizeShortText(idRaw, generateCustomTemplateId(), 80),
    name: sanitizeShortText(nameRaw, 'Untitled Template', 120),
    description: sanitizeShortText(ownProp(raw, 'description'), '', 300),
    steps: stepsRaw.map((s, idx) => sanitizeOperationStep(s, idx)),
  };
}

function safeJsonParse(rawJson: string): unknown {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    throw new Error('Invalid template JSON: file is empty.');
  }
  if (rawJson.length > MAX_TEMPLATE_JSON_BYTES) {
    throw new Error(
      `Invalid template JSON: file exceeds maximum allowed size (${Math.round(MAX_TEMPLATE_JSON_BYTES / 1024)} KB).`
    );
  }
  try {
    return JSON.parse(rawJson, (key, value) =>
      FORBIDDEN_JSON_KEYS.has(key) ? undefined : value
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'malformed JSON syntax';
    throw new Error(`Invalid template JSON: could not parse JSON (${detail}).`);
  }
}

/**
 * Parses and strictly validates a `.ocf-template.json` string into a clean `ToolpathTemplate`.
 * Strips prototype-pollution keys during JSON parsing, caps payload size, and validates all
 * numeric parameters for finiteness and safe CNC bounds (`mm`, `deg`, `mm/min`).
 * @param json Raw JSON string.
 * @returns Sanitized `ToolpathTemplate`.
 */
export function parseTemplateFromJson(json: string): ToolpathTemplate {
  const parsed = safeJsonParse(json);
  return sanitizeTemplate(parsed);
}

/**
 * Restores saved templates from a serialized `localStorage` JSON payload while guaranteeing
 * that all current `BUILTIN_TEMPLATES` remain present and uncorrupted even if older storage
 * omitted newer defaults or contains malformed/corrupted entries.
 * @param rawJson Raw `localStorage` value (or `null` when unset).
 * @returns Sanitized array containing all built-in templates followed by valid custom templates.
 */
export function restoreTemplatesFromStorage(rawJson: string | null | undefined): ToolpathTemplate[] {
  const freshBuiltins = BUILTIN_TEMPLATES.map((b) => sanitizeTemplate(b));
  if (!rawJson || !rawJson.trim()) return freshBuiltins;

  let parsed: unknown;
  try {
    parsed = safeJsonParse(rawJson);
  } catch {
    return freshBuiltins;
  }
  if (!Array.isArray(parsed)) return freshBuiltins;

  const seenIds = new Set(freshBuiltins.map((b) => b.id));
  const customTemplates: ToolpathTemplate[] = [];
  for (const item of parsed) {
    try {
      const clean = sanitizeTemplate(item);
      if (!seenIds.has(clean.id)) {
        seenIds.add(clean.id);
        customTemplates.push(clean);
      }
    } catch {
      // Skip individual corrupted entries without losing built-in or other valid custom templates
    }
  }

  return [...freshBuiltins, ...customTemplates];
}

/**
 * Creates a fresh blank custom `ToolpathTemplate` pre-populated with one starter V-Carve step.
 * @param availableTools Tool preset library (`mm`) to pick starter tool from.
 * @returns New custom `ToolpathTemplate`.
 */
export function createBlankTemplate(availableTools: ToolBit[] = DEFAULT_TOOLS): ToolpathTemplate {
  const vbit = availableTools.find((t) => t.type === 'vbit') ?? availableTools[0] ?? DEFAULT_TOOLS[0];
  return {
    id: generateCustomTemplateId(),
    name: 'New Custom Template',
    description: '',
    steps: [
      {
        id: 'step-1',
        name: 'V-Carve Detail',
        enabled: true,
        mode: 'vcarve',
        tool: { ...vbit },
        maxCutDepthMm: 4.0,
      },
    ],
  };
}

/**
 * Builds a reusable custom `ToolpathTemplate` from an active project's multi-operation stack,
 * stripping project-specific `contourIds`, `layerIds`, and `manualTabs` so the template applies
 * cleanly to future jobs.
 * @param name Template display name.
 * @param description Optional template description.
 * @param operations Active `OperationStep[]` stack (all dimensions in `mm`).
 * @param fallbackMaxDepthMm Fallback `maxCutDepthMm` (`mm`) when a step omits its own depth.
 * @returns Sanitized reusable `ToolpathTemplate`.
 */
export function createTemplateFromOperations(
  name: string,
  description: string,
  operations: OperationStep[],
  fallbackMaxDepthMm = 6.0
): ToolpathTemplate {
  const steps: OperationStep[] = operations.map((op, idx) => ({
    id: `step-${idx + 1}`,
    name: op.name || `Step ${idx + 1}`,
    enabled: op.enabled !== false,
    mode: op.mode,
    tool: { ...op.tool },
    maxCutDepthMm: op.maxCutDepthMm ?? fallbackMaxDepthMm,
    clearanceTool: op.clearanceTool ? { ...op.clearanceTool } : undefined,
    cleanupDirection: op.cleanupDirection,
    profileTabs: op.profileTabs
      ? {
          tabWidthMm: op.profileTabs.tabWidthMm,
          tabHeightMm: op.profileTabs.tabHeightMm,
          tabCount: op.profileTabs.tabCount,
        }
      : undefined,
    inlay: op.inlay ? { ...op.inlay } : undefined,
    relief: op.relief
      ? {
          ...op.relief,
          roughingTool: op.relief.roughingTool ? { ...op.relief.roughingTool } : undefined,
        }
      : undefined,
    invertRaised: op.invertRaised ? { ...op.invertRaised } : undefined,
  }));

  return sanitizeTemplate({
    id: generateCustomTemplateId(),
    name: name.trim() || 'Custom Multi-Op Stack',
    description: description.trim(),
    steps,
  });
}

/**
 * Deep-clones an existing built-in or custom `ToolpathTemplate` under a new custom ID so it
 * can be edited without mutating the original.
 * @param template Source template to clone.
 * @param nextName Optional display name for the copy.
 * @returns Sanitized copy with a fresh custom `id`.
 */
export function cloneTemplate(template: ToolpathTemplate, nextName?: string): ToolpathTemplate {
  return sanitizeTemplate({
    ...template,
    id: generateCustomTemplateId(),
    name: nextName?.trim() || `${template.name} (Copy)`,
    steps: template.steps.map((step, idx) => ({
      ...step,
      id: `step-${idx + 1}`,
      tool: { ...step.tool },
      clearanceTool: step.clearanceTool ? { ...step.clearanceTool } : undefined,
      profileTabs: step.profileTabs ? { ...step.profileTabs } : undefined,
      inlay: step.inlay ? { ...step.inlay } : undefined,
      relief: step.relief
        ? {
            ...step.relief,
            roughingTool: step.relief.roughingTool
              ? { ...step.relief.roughingTool }
              : undefined,
          }
        : undefined,
      invertRaised: step.invertRaised ? { ...step.invertRaised } : undefined,
    })),
  });
}
