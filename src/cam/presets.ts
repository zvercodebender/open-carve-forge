import { ToolBit, ToolType } from './types';

/** Canonical format identifier for portable OpenCarveForge tool library JSON files. */
export const TOOL_LIBRARY_FILE_FORMAT = 'open-carve-forge-tools' as const;

/** Schema version for portable OpenCarveForge tool library JSON files. */
export const TOOL_LIBRARY_FILE_VERSION = 1 as const;

/** Maximum number of tools retained in a saved or imported tool library. */
export const MAX_USER_TOOLS = 256;

/** Maximum allowed tool library JSON text payload size (`5 MiB`). */
export const MAX_TOOL_LIBRARY_JSON_BYTES = 5 * 1024 * 1024;

const VALID_TOOL_TYPES = new Set<ToolType>([
  'vbit',
  'endmill',
  'tapered_ballnose',
  'surfacing',
]);

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Factory default tool presets tuned for desktop CNC routers (e.g., FoxAlien Masuter 3S).
 * All linear dimensions are in millimeters (`mm`) and feeds in `mm/min`.
 */
export const DEFAULT_TOOLS: ToolBit[] = [
  {
    id: 'vbit-60',
    name: '60° V-Bit (0.1mm tip)',
    type: 'vbit',
    diameterMm: 12.7,
    angleDeg: 60,
    tipDiameterMm: 0.1,
    stepdownMm: 2.0,
    stepoverRatio: 0.15,
    feedRateMmMin: 1200,
    plungeRateMmMin: 400,
    spindleRpm: 16000,
  },
  {
    id: 'vbit-30',
    name: '30° V-Bit (0.1mm tip)',
    type: 'vbit',
    diameterMm: 6.35,
    angleDeg: 30,
    tipDiameterMm: 0.1,
    stepdownMm: 1.5,
    stepoverRatio: 0.12,
    feedRateMmMin: 1000,
    plungeRateMmMin: 350,
    spindleRpm: 18000,
  },
  {
    id: 'endmill-6.35',
    name: '1/4" (6.35mm) Upcut End Mill',
    type: 'endmill',
    diameterMm: 6.35,
    stepdownMm: 2.5,
    stepoverRatio: 0.4,
    feedRateMmMin: 1800,
    plungeRateMmMin: 500,
    spindleRpm: 16000,
  },
  {
    id: 'endmill-1.5875',
    name: '1/16" (1.59mm) Upcut End Mill',
    type: 'endmill',
    diameterMm: 1.5875,
    stepdownMm: 1.0,
    stepoverRatio: 0.35,
    feedRateMmMin: 900,
    plungeRateMmMin: 300,
    spindleRpm: 18000,
  },
  {
    id: 'tbn-0.5',
    name: '0.5mm Tapered Ball Nose',
    type: 'tapered_ballnose',
    diameterMm: 6.35,
    angleDeg: 10,
    tipDiameterMm: 0.5,
    stepdownMm: 3.0,
    stepoverRatio: 0.1,
    feedRateMmMin: 2000,
    plungeRateMmMin: 600,
    spindleRpm: 18000,
  },
  {
    id: 'surfacing-24',
    name: '24mm Spoilboard Surfacing Bit',
    type: 'surfacing',
    diameterMm: 24.0,
    stepdownMm: 1.0,
    stepoverRatio: 0.65,
    feedRateMmMin: 2400,
    plungeRateMmMin: 400,
    spindleRpm: 14000,
  },
];

const BUILTIN_TOOL_MAP = new Map<string, ToolBit>(
  DEFAULT_TOOLS.map((tool) => [tool.id, tool])
);

/**
 * Returns `true` when `toolId` matches one of the 6 built-in factory presets in `DEFAULT_TOOLS`.
 * @param toolId Unique tool preset identifier.
 * @returns Whether `toolId` is a built-in factory tool ID.
 */
export function isBuiltinToolId(toolId: string): boolean {
  return BUILTIN_TOOL_MAP.has(toolId);
}

/**
 * Returns a fresh clone of the factory `DEFAULT_TOOLS` preset for `toolId`, or `undefined`
 * if `toolId` is a custom tool.
 * @param toolId Unique tool preset identifier.
 * @returns Cloned factory `ToolBit` (mm units) or `undefined`.
 */
export function getFactoryDefaultTool(toolId: string): ToolBit | undefined {
  const found = BUILTIN_TOOL_MAP.get(toolId);
  return found ? { ...found } : undefined;
}

function approxEq(a: number | undefined, b: number | undefined, eps = 1e-6): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return Math.abs(a - b) <= eps;
}

/**
 * Compares two `ToolBit` definitions for functional equivalence across geometry, feeds,
 * speeds, and type (in millimeters / mm/min / RPM) using a small floating-point tolerance.
 * @param a First `ToolBit` (mm).
 * @param b Second `ToolBit` (mm).
 * @param eps Floating-point tolerance in mm / ratio units (default `1e-6`).
 * @returns `true` if all geometry and feed/speed parameters match within `eps`.
 */
export function areToolsEquivalent(a: ToolBit, b: ToolBit, eps = 1e-6): boolean {
  if (a.id !== b.id || a.name.trim() !== b.name.trim() || a.type !== b.type) {
    return false;
  }
  const hasAngle = a.type === 'vbit' || a.type === 'tapered_ballnose';
  return (
    approxEq(a.diameterMm, b.diameterMm, eps) &&
    approxEq(a.stepdownMm, b.stepdownMm, eps) &&
    approxEq(a.stepoverRatio, b.stepoverRatio, eps) &&
    approxEq(a.feedRateMmMin, b.feedRateMmMin, eps) &&
    approxEq(a.plungeRateMmMin, b.plungeRateMmMin, eps) &&
    approxEq(a.spindleRpm, b.spindleRpm, eps) &&
    (!hasAngle ||
      (approxEq(a.angleDeg, b.angleDeg, eps) &&
        approxEq(a.tipDiameterMm ?? 0, b.tipDiameterMm ?? 0, eps)))
  );
}

/**
 * Returns `true` when `tool` is a built-in preset whose parameters currently differ
 * from its factory `DEFAULT_TOOLS` definition.
 * @param tool Active or saved `ToolBit` (mm).
 * @returns Whether the built-in tool has been customized from factory defaults.
 */
export function isToolModifiedFromFactoryDefault(tool: ToolBit): boolean {
  const factory = BUILTIN_TOOL_MAP.get(tool.id);
  if (!factory) return false;
  return !areToolsEquivalent(tool, factory);
}

function clampFinite(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(min, Math.min(max, value));
}

/**
 * Validates and clamps an untrusted object into a safe `ToolBit` (mm, mm/min, RPM),
 * returning `null` if required fields are missing or invalid.
 * @param raw Untrusted JSON-parsed tool object.
 * @returns Sanitized `ToolBit` or `null` when malformed.
 */
export function sanitizeToolBit(raw: unknown): ToolBit | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) return null;
  const id = obj.id.trim().slice(0, 80);
  if (FORBIDDEN_JSON_KEYS.has(id.toLowerCase())) return null;

  if (typeof obj.type !== 'string' || !VALID_TOOL_TYPES.has(obj.type as ToolType)) {
    return null;
  }
  const type = obj.type as ToolType;

  const diameterMm = clampFinite(obj.diameterMm, 0.05, 250);
  const stepdownMm = clampFinite(obj.stepdownMm, 0.05, 100);
  const stepoverRatio = clampFinite(obj.stepoverRatio, 0.01, 1.0);
  const feedRateMmMin = clampFinite(obj.feedRateMmMin, 10, 25000);
  const plungeRateMmMin = clampFinite(obj.plungeRateMmMin, 10, 10000);
  const spindleRpmRaw = clampFinite(obj.spindleRpm, 1000, 60000);

  if (
    diameterMm === null ||
    stepdownMm === null ||
    stepoverRatio === null ||
    feedRateMmMin === null ||
    plungeRateMmMin === null ||
    spindleRpmRaw === null
  ) {
    return null;
  }

  const factoryFallback = BUILTIN_TOOL_MAP.get(id);
  const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
  const name = (rawName || factoryFallback?.name || 'Custom Tool').slice(0, 120);

  const sanitized: ToolBit = {
    id,
    name,
    type,
    diameterMm,
    stepdownMm,
    stepoverRatio,
    feedRateMmMin,
    plungeRateMmMin,
    spindleRpm: Math.round(spindleRpmRaw),
  };

  if (type === 'vbit' || type === 'tapered_ballnose') {
    const angle = clampFinite(obj.angleDeg, 1, 179);
    if (angle !== null) {
      sanitized.angleDeg = angle;
    } else if (factoryFallback?.angleDeg !== undefined) {
      sanitized.angleDeg = factoryFallback.angleDeg;
    } else {
      sanitized.angleDeg = type === 'vbit' ? 60 : 10;
    }

    const tip = clampFinite(obj.tipDiameterMm, 0, diameterMm);
    if (tip !== null) {
      sanitized.tipDiameterMm = tip;
    } else if (factoryFallback?.tipDiameterMm !== undefined) {
      sanitized.tipDiameterMm = factoryFallback.tipDiameterMm;
    }
  } else {
    const angle = clampFinite(obj.angleDeg, 1, 179);
    if (angle !== null) sanitized.angleDeg = angle;
    const tip = clampFinite(obj.tipDiameterMm, 0, diameterMm);
    if (tip !== null) sanitized.tipDiameterMm = tip;
  }

  return sanitized;
}

/**
 * Merges saved or imported tools with the 6 factory `DEFAULT_TOOLS` so every built-in
 * tool ID is always present (with any user overrides applied) followed by unique custom
 * tools up to `MAX_USER_TOOLS`.
 * @param incoming Validated or raw tool list (mm units).
 * @returns Deduplicated, bounded `ToolBit[]` containing all built-in presets + custom tools.
 */
export function mergeToolsWithFactoryDefaults(incoming: readonly ToolBit[]): ToolBit[] {
  const byId = new Map<string, ToolBit>();
  for (const raw of incoming) {
    const clean = sanitizeToolBit(raw);
    if (clean) {
      byId.set(clean.id, clean);
    }
  }

  const merged: ToolBit[] = DEFAULT_TOOLS.map((factory) => {
    const override = byId.get(factory.id);
    return override ? { ...override } : { ...factory };
  });

  for (const [id, tool] of byId.entries()) {
    if (BUILTIN_TOOL_MAP.has(id)) continue;
    if (merged.length >= MAX_USER_TOOLS) break;
    merged.push({ ...tool });
  }

  return merged;
}

function safeJsonParse(rawJson: string): unknown {
  return JSON.parse(rawJson, (key, value) => {
    if (FORBIDDEN_JSON_KEYS.has(key)) return undefined;
    return value;
  });
}

/**
 * Restores the user's saved default tool library from a `localStorage` JSON payload while
 * guaranteeing all 6 built-in factory presets remain present and valid.
 * @param rawJson Raw `localStorage` string (or `null` when unset).
 * @returns Sanitized `ToolBit[]` (mm units) ready for Zustand store initialization.
 */
export function restoreToolsFromStorage(rawJson: string | null): ToolBit[] {
  if (!rawJson || rawJson.length > MAX_TOOL_LIBRARY_JSON_BYTES) {
    return DEFAULT_TOOLS.map((t) => ({ ...t }));
  }
  try {
    const parsed = safeJsonParse(rawJson);
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as Record<string, unknown>).tools)
        ? ((parsed as Record<string, unknown>).tools as unknown[])
        : null;
    if (!rawList) {
      return DEFAULT_TOOLS.map((t) => ({ ...t }));
    }
    const valid: ToolBit[] = [];
    for (const item of rawList) {
      if (valid.length >= MAX_USER_TOOLS) break;
      const clean = sanitizeToolBit(item);
      if (clean) valid.push(clean);
    }
    return mergeToolsWithFactoryDefaults(valid);
  } catch {
    return DEFAULT_TOOLS.map((t) => ({ ...t }));
  }
}

/**
 * Serializes a tool library to a portable JSON string for backup or transfer across machines.
 * @param tools Tool presets to serialize (mm units).
 * @returns Pretty-printed JSON string with `format: 'open-carve-forge-tools'`.
 */
export function serializeToolLibraryToJson(tools: readonly ToolBit[]): string {
  const sanitized = mergeToolsWithFactoryDefaults(tools);
  return JSON.stringify(
    {
      format: TOOL_LIBRARY_FILE_FORMAT,
      version: TOOL_LIBRARY_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      tools: sanitized,
    },
    null,
    2
  );
}

/**
 * Parses and validates an imported OpenCarveForge tool library JSON string (accepting
 * either the `{ format: 'open-carve-forge-tools', tools: [...] }` envelope or a plain
 * `ToolBit[]` array), stripping prototype-pollution keys and clamping numeric bounds.
 * @param json Raw JSON text from an uploaded `.json` file.
 * @returns Merged `ToolBit[]` (mm units) containing all built-in presets + imported overrides/custom bits.
 */
export function parseToolLibraryFromJson(json: string): ToolBit[] {
  if (!json || json.trim().length === 0) {
    throw new Error('Tool library file is empty.');
  }
  if (json.length > MAX_TOOL_LIBRARY_JSON_BYTES) {
    throw new Error(
      `Tool library file exceeds maximum allowed size (${Math.round(MAX_TOOL_LIBRARY_JSON_BYTES / (1024 * 1024))} MiB).`
    );
  }

  let parsed: unknown;
  try {
    parsed = safeJsonParse(json);
  } catch {
    throw new Error('Invalid JSON in tool library file.');
  }

  let rawList: unknown[];
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (obj.format !== undefined && obj.format !== TOOL_LIBRARY_FILE_FORMAT) {
      throw new Error(
        `Unsupported tool library format "${String(obj.format)}" (expected "${TOOL_LIBRARY_FILE_FORMAT}").`
      );
    }
    if (!Array.isArray(obj.tools)) {
      throw new Error('Tool library JSON is missing a valid "tools" array.');
    }
    rawList = obj.tools;
  } else {
    throw new Error('Tool library JSON must be an object or array of tools.');
  }

  if (rawList.length > MAX_USER_TOOLS) {
    throw new Error(
      `Tool library contains ${rawList.length.toLocaleString()} entries, exceeding the maximum allowed limit of ${MAX_USER_TOOLS} tool presets.`
    );
  }

  const valid: ToolBit[] = [];
  for (const item of rawList) {
    const clean = sanitizeToolBit(item);
    if (clean) valid.push(clean);
  }

  if (valid.length === 0) {
    throw new Error('No valid tool definitions found in the imported file.');
  }

  return mergeToolsWithFactoryDefaults(valid);
}
