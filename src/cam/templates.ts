import { resolveOperationContours } from './cad';
import { DEFAULT_TOOLS } from './presets';
import { JobConfig, OperationStep, ToolBit, ToolpathTemplate } from './types';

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
  const stepContours = resolveOperationContours(
    baseJob.contours,
    baseJob.layers,
    step.contourIds,
    step.layerIds
  );
  return {
    ...baseJob,
    mode: step.mode,
    tool: step.tool,
    maxCutDepthMm: step.maxCutDepthMm ?? baseJob.maxCutDepthMm,
    inlay: step.inlay ?? baseJob.inlay,
    profileTabs: step.profileTabs ?? baseJob.profileTabs,
    clearanceTool: step.clearanceTool ?? baseJob.clearanceTool,
    relief: step.relief ?? baseJob.relief,
    contours: stepContours,
    targetContourIds: undefined,
    // Prevent recursive multi-step expansion when running an individual step
    operations: undefined,
  };
}

/**
 * Generates a deterministic CNCjs-friendly `.nc` filename for a step inside a multi-tool job.
 */
export function buildStepFilename(stepIndex: number, step: OperationStep): string {
  const num = String(stepIndex + 1).padStart(2, '0');
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const stepSlug = slug(step.name || step.mode);
  const toolSlug = slug(step.tool.id || step.tool.name);
  return `${num}-${stepSlug}-${toolSlug}.nc`;
}

export function serializeTemplateToJson(template: ToolpathTemplate): string {
  return JSON.stringify(template, null, 2);
}

export function parseTemplateFromJson(json: string): ToolpathTemplate {
  const parsed: unknown = JSON.parse(json);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid template JSON: expected an object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) {
    throw new Error('Invalid template JSON: missing "id".');
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('Invalid template JSON: missing "name".');
  }
  if (!Array.isArray(obj.steps) || obj.steps.length === 0) {
    throw new Error('Invalid template JSON: "steps" must be a non-empty array.');
  }

  for (const step of obj.steps) {
    if (!step || typeof step !== 'object') {
      throw new Error('Invalid template JSON: step entry must be an object.');
    }
    const s = step as Record<string, unknown>;
    if (typeof s.mode !== 'string' || !s.tool || typeof s.tool !== 'object') {
      throw new Error('Invalid template JSON: each step requires "mode" and "tool".');
    }
  }

  return {
    id: obj.id,
    name: obj.name,
    description: typeof obj.description === 'string' ? obj.description : '',
    steps: obj.steps as OperationStep[],
  };
}
