import { syncLayersWithContours } from './cad';
import { resolvePostProcessorConfig } from './post/grbl';
import { DEFAULT_TOOLS } from './presets';
import { BUILTIN_TEMPLATES } from './templates';
import { resolveJobTilingParams, resolveTwoSidedFlipParams } from './tiling';
import {
  CleanupPassDirection,
  Contour2D,
  HeightmapGrid,
  InvertFrameShape,
  InvertRaisedParams,
  JobConfig,
  JobTilingParams,
  OperationMode,
  PostProcessorConfig,
  TextEngravingParams,
  ToolBit,
  ToolpathTemplate,
  TwoSidedFlipParams,
  WorkOrigin,
} from './types';

/** Canonical format identifier stored inside `.ocf` JSON project files. */
export const PROJECT_FILE_FORMAT = 'open-carve-forge-project' as const;

/** Canonical file extension for OpenCarveForge JSON project files. */
export const PROJECT_FILE_EXTENSION = '.ocf' as const;

/** Schema version for `.ocf` project files. */
export const PROJECT_FILE_VERSION = 1 as const;

/**
 * JSON-safe representation of a `HeightmapGrid` storing exact IEEE-754 little-endian
 * `Float32Array` samples as Base64 (preserving full 16-bit and 32-bit relief precision).
 */
export interface SerializedHeightmapGrid {
  width: number;
  height: number;
  /** Physical spacing between adjacent heightmap samples in millimeters (mm). */
  pixelSizeMm: number;
  /** Deepest relief Z floor in millimeters (mm, <= 0, Z = 0.0 at top of stock). */
  minZMm: number;
  /** Top of relief surface in millimeters (mm, typically 0.0). */
  maxZMm: number;
  /** Base64-encoded little-endian Float32Array bytes (length = width * height * 4 bytes). */
  dataBase64: string;
}

/**
 * Complete in-memory OpenCarveForge project snapshot suitable for IndexedDB structured
 * cloning or `.ocf` JSON serialization. All geometric quantities are in millimeters (mm).
 */
export interface ProjectSnapshot {
  name: string;
  savedAt: string;
  job: JobConfig;
  tools: ToolBit[];
  templates: ToolpathTemplate[];
  activeTemplateId: string | null;
  displayUnit: 'mm' | 'in';
  textParams: TextEngravingParams;
  fontFamily: string;
  selectedContourIds: string[];
}

/**
 * On-disk JSON schema for `.ocf` portable project files.
 */
export interface SerializedProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  version: typeof PROJECT_FILE_VERSION;
  name: string;
  savedAt: string;
  job: Omit<JobConfig, 'heightmap'> & {
    heightmap?: SerializedHeightmapGrid;
  };
  tools: ToolBit[];
  templates: ToolpathTemplate[];
  activeTemplateId: string | null;
  displayUnit: 'mm' | 'in';
  textParams: TextEngravingParams;
  fontFamily: string;
  selectedContourIds: string[];
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const VALID_MODES = new Set<OperationMode>([
  'vcarve',
  'inlay_female_pocket',
  'inlay_male_plug',
  'pocket',
  'profile',
  'relief',
]);

const VALID_ORIGINS = new Set<WorkOrigin>([
  'bottom_left',
  'center',
  'top_left',
  'bottom_right',
  'top_right',
]);

const VALID_CLEANUP_DIRECTIONS = new Set<CleanupPassDirection>([
  'concentric',
  'linear_x',
  'linear_y',
  'crosshatch',
]);

const VALID_INVERT_SHAPES = new Set<InvertFrameShape>([
  'box',
  'rounded_box',
  'circle',
]);

/**
 * Pure TypeScript RFC 4648 Base64 encoder (zero DOM `btoa` or Node `Buffer` dependency).
 * @param bytes Raw byte sequence to encode.
 * @returns Standard Base64 string.
 */
export function encodeBytesBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const chunks: string[] = [];
  let i = 0;

  while (i < len) {
    const b0 = bytes[i++];
    const has1 = i < len;
    const b1 = has1 ? bytes[i++] : 0;
    const has2 = i < len;
    const b2 = has2 ? bytes[i++] : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;
    chunks.push(
      BASE64_ALPHABET[(triple >> 18) & 0x3f] +
        BASE64_ALPHABET[(triple >> 12) & 0x3f] +
        (has1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=') +
        (has2 ? BASE64_ALPHABET[triple & 0x3f] : '=')
    );
  }
  return chunks.join('');
}

/**
 * Pure TypeScript RFC 4648 Base64 decoder (zero DOM `atob` or Node `Buffer` dependency).
 * @param base64 Base64 string (ignores ASCII whitespace).
 * @returns Decoded `Uint8Array`.
 */
export function decodeBytesBase64(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64 heightmap payload length.');
  }

  let pad = 0;
  if (cleaned.endsWith('==')) pad = 2;
  else if (cleaned.endsWith('=')) pad = 1;

  const byteLen = (cleaned.length / 4) * 3 - pad;
  const out = new Uint8Array(byteLen);
  let outPos = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid Base64 character in heightmap payload.');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outPos < byteLen) out[outPos++] = (triple >> 16) & 0xff;
    if (outPos < byteLen) out[outPos++] = (triple >> 8) & 0xff;
    if (outPos < byteLen) out[outPos++] = triple & 0xff;
  }

  return out;
}

/**
 * Encodes a `Float32Array` losslessly into little-endian IEEE-754 Base64.
 * @param arr Normalized height samples (`Float32Array`).
 * @returns Base64 string encoding `arr.length * 4` little-endian bytes.
 */
export function encodeFloat32ArrayBase64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < arr.length; i++) {
    view.setFloat32(i * 4, arr[i], true);
  }
  return encodeBytesBase64(bytes);
}

/**
 * Decodes a little-endian IEEE-754 Base64 string back into a `Float32Array`.
 * @param base64 Base64-encoded little-endian Float32 bytes.
 * @param expectedCount Expected number of float32 samples (`width * height`).
 * @returns Reconstructed `Float32Array` of exact length `expectedCount`.
 */
export function decodeFloat32ArrayBase64(
  base64: string,
  expectedCount: number
): Float32Array {
  const bytes = decodeBytesBase64(base64);
  if (bytes.byteLength !== expectedCount * 4) {
    throw new Error(
      `Heightmap byte length mismatch: expected ${expectedCount * 4} bytes, got ${bytes.byteLength}.`
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(expectedCount);
  for (let i = 0; i < expectedCount; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

function serializeHeightmap(grid: HeightmapGrid): SerializedHeightmapGrid {
  return {
    width: grid.width,
    height: grid.height,
    pixelSizeMm: grid.pixelSizeMm,
    minZMm: grid.minZMm,
    maxZMm: grid.maxZMm,
    dataBase64: encodeFloat32ArrayBase64(grid.data),
  };
}

function deserializeHeightmap(raw: unknown): HeightmapGrid | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const width = Number(obj.width);
  const height = Number(obj.height);
  const pixelSizeMm = Number(obj.pixelSizeMm);
  const minZMm = Number(obj.minZMm);
  const maxZMm = Number(obj.maxZMm);

  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 2 ||
    height < 2 ||
    !Number.isFinite(pixelSizeMm) ||
    pixelSizeMm <= 0 ||
    !Number.isFinite(minZMm) ||
    !Number.isFinite(maxZMm)
  ) {
    throw new Error('Invalid heightmap dimensions or Z bounds in project file.');
  }

  const expectedCount = width * height;
  let data: Float32Array;

  if (typeof obj.dataBase64 === 'string') {
    data = decodeFloat32ArrayBase64(obj.dataBase64, expectedCount);
  } else if (obj.data instanceof Float32Array) {
    if (obj.data.length !== expectedCount) {
      throw new Error('Heightmap Float32Array length does not match width * height.');
    }
    data = new Float32Array(obj.data);
  } else if (Array.isArray(obj.data)) {
    if (obj.data.length !== expectedCount) {
      throw new Error('Heightmap data array length does not match width * height.');
    }
    data = Float32Array.from(obj.data.map((v) => Number(v) || 0));
  } else {
    throw new Error('Heightmap missing dataBase64 or Float32Array data.');
  }

  return { width, height, pixelSizeMm, minZMm, maxZMm, data };
}

function isValidTool(raw: unknown): raw is ToolBit {
  if (!raw || typeof raw !== 'object') return false;
  const t = raw as Record<string, unknown>;
  return (
    typeof t.id === 'string' &&
    typeof t.name === 'string' &&
    typeof t.type === 'string' &&
    typeof t.diameterMm === 'number' &&
    Number.isFinite(t.diameterMm) &&
    t.diameterMm > 0 &&
    typeof t.stepdownMm === 'number' &&
    typeof t.stepoverRatio === 'number' &&
    typeof t.feedRateMmMin === 'number' &&
    typeof t.plungeRateMmMin === 'number' &&
    typeof t.spindleRpm === 'number'
  );
}

function sanitizeContours(raw: unknown): Contour2D[] {
  if (!Array.isArray(raw)) return [];
  const out: Contour2D[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (!Array.isArray(c.points)) continue;
    const pts = c.points
      .filter(
        (p): p is { x: number; y: number } =>
          Boolean(p) &&
          typeof p === 'object' &&
          typeof (p as Record<string, unknown>).x === 'number' &&
          typeof (p as Record<string, unknown>).y === 'number' &&
          Number.isFinite((p as Record<string, unknown>).x) &&
          Number.isFinite((p as Record<string, unknown>).y)
      )
      .map((p) => ({ x: p.x, y: p.y }));
    if (pts.length < 2) continue;
    out.push({
      id: typeof c.id === 'string' && c.id.trim() ? c.id : `contour-${i + 1}`,
      closed: Boolean(c.closed),
      points: pts,
      layerId: typeof c.layerId === 'string' ? c.layerId : undefined,
      name: typeof c.name === 'string' ? c.name : undefined,
    });
  }
  return out;
}

/**
 * Converts an in-memory `ProjectSnapshot` into a JSON-serializable `.ocf` object,
 * encoding any `HeightmapGrid.data` (`Float32Array`) as lossless little-endian Base64.
 * @param snapshot Project snapshot with all geometry in millimeters (`mm`).
 * @returns Portable `SerializedProjectFile` object.
 */
export function serializeProjectToObject(
  snapshot: ProjectSnapshot
): SerializedProjectFile {
  const { heightmap, ...jobRest } = snapshot.job;
  return {
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    name: snapshot.name.trim() || 'Untitled Project',
    savedAt: snapshot.savedAt || new Date().toISOString(),
    job: {
      ...jobRest,
      heightmap: heightmap ? serializeHeightmap(heightmap) : undefined,
    },
    tools: snapshot.tools.map((t) => ({ ...t })),
    templates: snapshot.templates.map((tpl) => ({
      ...tpl,
      steps: tpl.steps.map((s) => ({ ...s, tool: { ...s.tool } })),
    })),
    activeTemplateId: snapshot.activeTemplateId,
    displayUnit: snapshot.displayUnit === 'in' ? 'in' : 'mm',
    textParams: { ...snapshot.textParams },
    fontFamily: snapshot.fontFamily || 'OpenCarveForge Block',
    selectedContourIds: [...snapshot.selectedContourIds],
  };
}

/**
 * Serializes a `ProjectSnapshot` to pretty-printed `.ocf` JSON text.
 * @param snapshot Project snapshot in millimeters (`mm`).
 * @returns UTF-8 JSON string ready for `.ocf` file export.
 */
export function serializeProjectToJson(snapshot: ProjectSnapshot): string {
  return JSON.stringify(serializeProjectToObject(snapshot), null, 2);
}

/**
 * Validates and hydrates a parsed `.ocf` JSON object or IndexedDB record back into a
 * live `ProjectSnapshot` with reconstructed `Float32Array` heightmap and synced layers.
 * @param raw Unknown parsed JSON object or IndexedDB snapshot record.
 * @returns Validated `ProjectSnapshot` in millimeters (`mm`).
 */
export function parseProjectFromObject(raw: unknown): ProjectSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid project file: expected a JSON object.');
  }
  const obj = raw as Record<string, unknown>;

  if (obj.format !== undefined && obj.format !== PROJECT_FILE_FORMAT) {
    throw new Error(
      `Unsupported project format "${String(obj.format)}". Expected "${PROJECT_FILE_FORMAT}".`
    );
  }
  if (obj.version !== undefined && obj.version !== PROJECT_FILE_VERSION) {
    throw new Error(
      `Unsupported project schema version ${String(obj.version)}. Expected version ${PROJECT_FILE_VERSION}.`
    );
  }

  if (!obj.job || typeof obj.job !== 'object') {
    throw new Error('Invalid project file: missing "job" configuration.');
  }
  const rawJob = obj.job as Record<string, unknown>;

  const stockWidthMm = Number(rawJob.stockWidthMm);
  const stockHeightMm = Number(rawJob.stockHeightMm);
  const stockThicknessMm = Number(rawJob.stockThicknessMm);
  const safeZMm = Number(rawJob.safeZMm);
  const maxCutDepthMm = Number(rawJob.maxCutDepthMm);

  if (
    !Number.isFinite(stockWidthMm) ||
    stockWidthMm <= 0 ||
    !Number.isFinite(stockHeightMm) ||
    stockHeightMm <= 0 ||
    !Number.isFinite(stockThicknessMm) ||
    stockThicknessMm <= 0 ||
    !Number.isFinite(safeZMm) ||
    safeZMm <= 0 ||
    !Number.isFinite(maxCutDepthMm) ||
    maxCutDepthMm <= 0
  ) {
    throw new Error('Invalid project file: stock dimensions, safeZMm, and maxCutDepthMm must be positive numbers.');
  }

  const mode = rawJob.mode as OperationMode;
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid project file: unsupported operation mode "${String(rawJob.mode)}".`);
  }

  const rawTools = Array.isArray(obj.tools) ? obj.tools.filter(isValidTool) : [];
  const tools: ToolBit[] =
    rawTools.length > 0 ? rawTools.map((t) => ({ ...t })) : DEFAULT_TOOLS.map((t) => ({ ...t }));

  const jobTool = isValidTool(rawJob.tool) ? { ...rawJob.tool } : { ...tools[0] };
  const contours = sanitizeContours(rawJob.contours);
  const rawLayers = Array.isArray(rawJob.layers) ? (rawJob.layers as JobConfig['layers']) : undefined;
  const layers = syncLayersWithContours(rawLayers, contours);
  const heightmap = deserializeHeightmap(rawJob.heightmap);

  const origin: WorkOrigin =
    typeof rawJob.origin === 'string' && VALID_ORIGINS.has(rawJob.origin as WorkOrigin)
      ? (rawJob.origin as WorkOrigin)
      : 'center';

  const postProcessor =
    rawJob.postProcessor && typeof rawJob.postProcessor === 'object'
      ? resolvePostProcessorConfig(rawJob.postProcessor as PostProcessorConfig)
      : undefined;

  const cleanupDirection: CleanupPassDirection | undefined =
    typeof rawJob.cleanupDirection === 'string' &&
    VALID_CLEANUP_DIRECTIONS.has(rawJob.cleanupDirection as CleanupPassDirection)
      ? (rawJob.cleanupDirection as CleanupPassDirection)
      : undefined;

  let invertRaised: InvertRaisedParams | undefined;
  if (rawJob.invertRaised && typeof rawJob.invertRaised === 'object') {
    const ir = rawJob.invertRaised as Record<string, unknown>;
    invertRaised = {
      enabled: Boolean(ir.enabled),
      frameShape:
        typeof ir.frameShape === 'string' &&
        VALID_INVERT_SHAPES.has(ir.frameShape as InvertFrameShape)
          ? (ir.frameShape as InvertFrameShape)
          : 'rounded_box',
      marginMm:
        typeof ir.marginMm === 'number' && Number.isFinite(ir.marginMm) && ir.marginMm >= 0.5
          ? ir.marginMm
          : 8.0,
      cornerRadiusMm:
        typeof ir.cornerRadiusMm === 'number' &&
        Number.isFinite(ir.cornerRadiusMm) &&
        ir.cornerRadiusMm >= 0
          ? ir.cornerRadiusMm
          : 4.0,
    };
  }

  const twoSidedFlip: TwoSidedFlipParams | undefined =
    rawJob.twoSidedFlip && typeof rawJob.twoSidedFlip === 'object'
      ? resolveTwoSidedFlipParams(rawJob.twoSidedFlip as Partial<TwoSidedFlipParams>)
      : undefined;

  const tiling: JobTilingParams | undefined =
    rawJob.tiling && typeof rawJob.tiling === 'object'
      ? resolveJobTilingParams(rawJob.tiling as Partial<JobTilingParams>)
      : undefined;

  const job: JobConfig = {
    ...(rawJob as unknown as JobConfig),
    stockWidthMm,
    stockHeightMm,
    stockThicknessMm,
    safeZMm,
    maxCutDepthMm,
    origin,
    tool: jobTool,
    mode,
    contours,
    layers,
    heightmap,
    postProcessor,
    cleanupDirection,
    invertRaised,
    twoSidedFlip,
    tiling,
  };

  const rawTemplates = Array.isArray(obj.templates)
    ? (obj.templates as ToolpathTemplate[]).filter(
        (t) =>
          Boolean(t) &&
          typeof t === 'object' &&
          typeof t.id === 'string' &&
          typeof t.name === 'string' &&
          Array.isArray(t.steps) &&
          t.steps.length > 0
      )
    : [];
  const templates =
    rawTemplates.length > 0 ? rawTemplates : BUILTIN_TEMPLATES.map((t) => ({ ...t }));

  const validContourIds = new Set(contours.map((c) => c.id));
  const selectedContourIds = Array.isArray(obj.selectedContourIds)
    ? obj.selectedContourIds.filter(
        (id): id is string => typeof id === 'string' && validContourIds.has(id)
      )
    : [];

  const rawText =
    obj.textParams && typeof obj.textParams === 'object'
      ? (obj.textParams as Partial<TextEngravingParams>)
      : {};

  const textParams: TextEngravingParams = {
    text: typeof rawText.text === 'string' ? rawText.text : 'OPEN\nCARVE\nFORGE',
    fontHeightMm:
      typeof rawText.fontHeightMm === 'number' && rawText.fontHeightMm > 0
        ? rawText.fontHeightMm
        : 16,
    lineSpacingRatio:
      typeof rawText.lineSpacingRatio === 'number' && rawText.lineSpacingRatio > 0
        ? rawText.lineSpacingRatio
        : 1.35,
    charSpacingMm:
      typeof rawText.charSpacingMm === 'number' && Number.isFinite(rawText.charSpacingMm)
        ? rawText.charSpacingMm
        : 0.5,
    align:
      rawText.align === 'left' || rawText.align === 'right' || rawText.align === 'center'
        ? rawText.align
        : 'center',
    arcRadiusMm: typeof rawText.arcRadiusMm === 'number' ? rawText.arcRadiusMm : 0,
    arcPlacement: rawText.arcPlacement === 'bottom' ? 'bottom' : 'top',
    rotationDeg: typeof rawText.rotationDeg === 'number' ? rawText.rotationDeg : 0,
    borderShape:
      rawText.borderShape === 'box' || rawText.borderShape === 'circle'
        ? rawText.borderShape
        : 'none',
    borderMarginMm:
      typeof rawText.borderMarginMm === 'number' && rawText.borderMarginMm > 0
        ? rawText.borderMarginMm
        : 6,
    curveToleranceMm:
      typeof rawText.curveToleranceMm === 'number' && rawText.curveToleranceMm > 0
        ? rawText.curveToleranceMm
        : 0.05,
  };

  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Untitled Project',
    savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : new Date().toISOString(),
    job,
    tools,
    templates,
    activeTemplateId: typeof obj.activeTemplateId === 'string' ? obj.activeTemplateId : null,
    displayUnit: obj.displayUnit === 'in' ? 'in' : 'mm',
    textParams,
    fontFamily:
      typeof obj.fontFamily === 'string' && obj.fontFamily.trim()
        ? obj.fontFamily
        : 'OpenCarveForge Block',
    selectedContourIds,
  };
}

/**
 * Parses an `.ocf` UTF-8 JSON string into a validated `ProjectSnapshot`.
 * @param json Raw `.ocf` file contents.
 * @returns Validated `ProjectSnapshot` with reconstructed `Float32Array` heightmap (if any).
 */
export function parseProjectFromJson(json: string): ProjectSnapshot {
  const parsed: unknown = JSON.parse(json);
  return parseProjectFromObject(parsed);
}

/**
 * Generates a deterministic `.ocf` filename from a project name.
 * @param projectName Human-readable project title.
 * @returns Slugified filename ending in `.ocf`.
 */
export function buildProjectFilename(projectName: string): string {
  const slug = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'open-carve-forge-project'}${PROJECT_FILE_EXTENSION}`;
}
