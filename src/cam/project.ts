import { LAYER_COLOR_PALETTE, syncLayersWithContours } from './cad';
import { resolvePostProcessorConfig } from './post/grbl';
import { DEFAULT_TOOLS, MAX_USER_TOOLS } from './presets';
import { BUILTIN_TEMPLATES, sanitizeTemplate } from './templates';
import { resolveJobTilingParams, resolveTwoSidedFlipParams } from './tiling';
import {
  ArcFittingParams,
  CleanupPassDirection,
  Contour2D,
  HeightmapGrid,
  HoldingTabParams,
  InlayParams,
  InvertFrameShape,
  InvertRaisedParams,
  JobConfig,
  JobTilingParams,
  MultiToolOutputMode,
  OperationMode,
  OperationStep,
  PostProcessorConfig,
  ReliefParams,
  TextEngravingParams,
  ToolBit,
  ToolpathTemplate,
  ToolType,
  TwoSidedFlipParams,
  VectorLayer,
  WorkOrigin,
} from './types';

/** Canonical format identifier stored inside `.ocf` JSON project files. */
export const PROJECT_FILE_FORMAT = 'open-carve-forge-project' as const;

/** Canonical file extension for OpenCarveForge JSON project files. */
export const PROJECT_FILE_EXTENSION = '.ocf' as const;

/** Schema version for `.ocf` project files. */
export const PROJECT_FILE_VERSION = 1 as const;

/** Maximum allowed heightmap width or height (pixels) when deserializing `.ocf` projects. */
export const MAX_PROJECT_HEIGHTMAP_DIMENSION = 2048;

/** Maximum allowed total heightmap samples (`width * height`) when deserializing `.ocf` projects. */
export const MAX_PROJECT_HEIGHTMAP_SAMPLES = 2048 * 2048;

/** Maximum allowed contour count in a single `.ocf` project. */
export const MAX_PROJECT_CONTOURS = 20_000;

/** Maximum allowed total vertices across all contours in a single `.ocf` project. */
export const MAX_PROJECT_TOTAL_VERTICES = 250_000;

/** Maximum allowed explicit vector layers in a single `.ocf` project. */
export const MAX_PROJECT_LAYERS = 256;

/** Maximum allowed embedded templates in a single `.ocf` project. */
export const MAX_PROJECT_TEMPLATES = 128;

/** Maximum allowed `.ocf` JSON text payload size in characters/bytes (`50 MiB`). */
export const MAX_PROJECT_JSON_BYTES = 50 * 1024 * 1024;

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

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

const VALID_TOOL_TYPES = new Set<ToolType>([
  'vbit',
  'endmill',
  'tapered_ballnose',
  'surfacing',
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
  if (width > MAX_PROJECT_HEIGHTMAP_DIMENSION || height > MAX_PROJECT_HEIGHTMAP_DIMENSION) {
    throw new Error(
      `Project heightmap dimensions (${width}×${height}) exceed maximum allowed ${MAX_PROJECT_HEIGHTMAP_DIMENSION}px per axis.`
    );
  }

  const expectedCount = width * height;
  if (expectedCount > MAX_PROJECT_HEIGHTMAP_SAMPLES) {
    throw new Error(
      `Project heightmap sample count (${expectedCount}) exceeds maximum allowed limit (${MAX_PROJECT_HEIGHTMAP_SAMPLES}).`
    );
  }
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

  // Clamp any non-finite IEEE-754 float32 samples (NaN / Infinity) safely to 0
  for (let i = 0; i < data.length; i++) {
    if (!Number.isFinite(data[i])) data[i] = 0;
  }

  return { width, height, pixelSizeMm, minZMm, maxZMm, data };
}

function isValidTool(raw: unknown): raw is ToolBit {
  if (!raw || typeof raw !== 'object') return false;
  const t = raw as Record<string, unknown>;
  return (
    typeof t.id === 'string' &&
    t.id.trim().length > 0 &&
    typeof t.name === 'string' &&
    typeof t.type === 'string' &&
    VALID_TOOL_TYPES.has(t.type as ToolType) &&
    typeof t.diameterMm === 'number' &&
    Number.isFinite(t.diameterMm) &&
    t.diameterMm > 0 &&
    typeof t.stepdownMm === 'number' &&
    Number.isFinite(t.stepdownMm) &&
    t.stepdownMm > 0 &&
    typeof t.stepoverRatio === 'number' &&
    Number.isFinite(t.stepoverRatio) &&
    t.stepoverRatio > 0 &&
    t.stepoverRatio <= 1 &&
    typeof t.feedRateMmMin === 'number' &&
    Number.isFinite(t.feedRateMmMin) &&
    t.feedRateMmMin > 0 &&
    typeof t.plungeRateMmMin === 'number' &&
    Number.isFinite(t.plungeRateMmMin) &&
    t.plungeRateMmMin > 0 &&
    typeof t.spindleRpm === 'number' &&
    Number.isFinite(t.spindleRpm) &&
    t.spindleRpm > 0
  );
}

function sanitizeTool(raw: ToolBit): ToolBit {
  const out: ToolBit = {
    id: raw.id,
    name: raw.name.trim() || 'Tool',
    type: raw.type,
    diameterMm: raw.diameterMm,
    stepdownMm: raw.stepdownMm,
    stepoverRatio: raw.stepoverRatio,
    feedRateMmMin: raw.feedRateMmMin,
    plungeRateMmMin: raw.plungeRateMmMin,
    spindleRpm: raw.spindleRpm,
  };
  if (typeof raw.angleDeg === 'number' && Number.isFinite(raw.angleDeg) && raw.angleDeg > 0 && raw.angleDeg < 180) {
    out.angleDeg = raw.angleDeg;
  }
  if (typeof raw.tipDiameterMm === 'number' && Number.isFinite(raw.tipDiameterMm) && raw.tipDiameterMm >= 0) {
    out.tipDiameterMm = raw.tipDiameterMm;
  }
  return out;
}

function sanitizeInlay(raw: unknown): InlayParams | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const inlayDepthMm =
    typeof obj.inlayDepthMm === 'number' && Number.isFinite(obj.inlayDepthMm) && obj.inlayDepthMm > 0
      ? obj.inlayDepthMm
      : 4.0;
  const glueGapMm =
    typeof obj.glueGapMm === 'number' && Number.isFinite(obj.glueGapMm) && obj.glueGapMm >= 0
      ? obj.glueGapMm
      : 0.5;
  const topAirGapMm =
    typeof obj.topAirGapMm === 'number' && Number.isFinite(obj.topAirGapMm) && obj.topAirGapMm >= 0
      ? obj.topAirGapMm
      : 1.0;
  const out: InlayParams = {
    inlayDepthMm,
    glueGapMm,
    topAirGapMm,
    mirrorAxis: obj.mirrorAxis === 'y' ? 'y' : 'x',
  };
  if (obj.plugBorderShape === 'none' || obj.plugBorderShape === 'box' || obj.plugBorderShape === 'circle') {
    out.plugBorderShape = obj.plugBorderShape;
  }
  if (
    typeof obj.plugBorderMarginMm === 'number' &&
    Number.isFinite(obj.plugBorderMarginMm) &&
    obj.plugBorderMarginMm >= 0
  ) {
    out.plugBorderMarginMm = obj.plugBorderMarginMm;
  }
  if (typeof obj.useMedialAxis === 'boolean') {
    out.useMedialAxis = obj.useMedialAxis;
  }
  return out;
}

function sanitizeProfileTabs(raw: unknown): HoldingTabParams | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const tabWidthMm =
    typeof obj.tabWidthMm === 'number' && Number.isFinite(obj.tabWidthMm) && obj.tabWidthMm > 0
      ? obj.tabWidthMm
      : 8.0;
  const tabHeightMm =
    typeof obj.tabHeightMm === 'number' && Number.isFinite(obj.tabHeightMm) && obj.tabHeightMm > 0
      ? obj.tabHeightMm
      : 2.0;
  const tabCount =
    typeof obj.tabCount === 'number' && Number.isFinite(obj.tabCount) && obj.tabCount >= 0
      ? Math.round(obj.tabCount)
      : 4;
  const out: HoldingTabParams = { tabWidthMm, tabHeightMm, tabCount };
  if (Array.isArray(obj.manualTabs)) {
    const manualTabs = obj.manualTabs
      .filter(
        (t): t is Record<string, unknown> =>
          Boolean(t) &&
          typeof t === 'object' &&
          typeof (t as Record<string, unknown>).x === 'number' &&
          Number.isFinite((t as Record<string, unknown>).x) &&
          typeof (t as Record<string, unknown>).y === 'number' &&
          Number.isFinite((t as Record<string, unknown>).y)
      )
      .map((t, idx) => ({
        id: typeof t.id === 'string' && t.id.trim() ? t.id : `tab-${idx + 1}`,
        contourId: typeof t.contourId === 'string' ? t.contourId : undefined,
        x: t.x as number,
        y: t.y as number,
        widthMm:
          typeof t.widthMm === 'number' && Number.isFinite(t.widthMm) && t.widthMm > 0
            ? t.widthMm
            : undefined,
        heightMm:
          typeof t.heightMm === 'number' && Number.isFinite(t.heightMm) && t.heightMm > 0
            ? t.heightMm
            : undefined,
      }));
    out.manualTabs = manualTabs;
  }
  return out;
}

function sanitizeRelief(raw: unknown): ReliefParams | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const strategy: ReliefParams['strategy'] =
    obj.strategy === 'raster_y' || obj.strategy === 'raster_45' ? obj.strategy : 'raster_x';
  const roughingAllowanceMm =
    typeof obj.roughingAllowanceMm === 'number' &&
    Number.isFinite(obj.roughingAllowanceMm) &&
    obj.roughingAllowanceMm >= 0
      ? obj.roughingAllowanceMm
      : 0.5;
  return {
    strategy,
    includeRoughing: Boolean(obj.includeRoughing),
    roughingAllowanceMm,
    roughingTool: isValidTool(obj.roughingTool) ? sanitizeTool(obj.roughingTool) : undefined,
  };
}

function sanitizeInvertRaised(raw: unknown): InvertRaisedParams | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const ir = raw as Record<string, unknown>;
  return {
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

function sanitizeArcFitting(raw: unknown): ArcFittingParams | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const out: ArcFittingParams = {};
  if (typeof obj.enabled === 'boolean') out.enabled = obj.enabled;
  if (typeof obj.toleranceMm === 'number' && Number.isFinite(obj.toleranceMm) && obj.toleranceMm > 0) {
    out.toleranceMm = obj.toleranceMm;
  }
  if (typeof obj.minRadiusMm === 'number' && Number.isFinite(obj.minRadiusMm) && obj.minRadiusMm > 0) {
    out.minRadiusMm = obj.minRadiusMm;
  }
  if (typeof obj.maxRadiusMm === 'number' && Number.isFinite(obj.maxRadiusMm) && obj.maxRadiusMm > 0) {
    out.maxRadiusMm = obj.maxRadiusMm;
  }
  return out;
}

function sanitizeOperationSteps(
  raw: unknown,
  fallbackTool: ToolBit,
  validContourIds: Set<string>
): OperationStep[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const usedIds = new Set<string>();
  const out: OperationStep[] = [];

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const op = item as Record<string, unknown>;
    const mode = op.mode as OperationMode;
    if (!VALID_MODES.has(mode)) continue;

    const baseId = typeof op.id === 'string' && op.id.trim() ? op.id.trim() : `op-${i + 1}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix++}`;
    }
    usedIds.add(id);

    const step: OperationStep = {
      id,
      name: typeof op.name === 'string' && op.name.trim() ? op.name.trim() : `Operation ${i + 1}`,
      enabled: op.enabled !== false,
      mode,
      tool: isValidTool(op.tool) ? sanitizeTool(op.tool) : { ...fallbackTool },
    };

    if (typeof op.maxCutDepthMm === 'number' && Number.isFinite(op.maxCutDepthMm) && op.maxCutDepthMm > 0) {
      step.maxCutDepthMm = op.maxCutDepthMm;
    }
    const inlay = sanitizeInlay(op.inlay);
    if (inlay) step.inlay = inlay;
    const profileTabs = sanitizeProfileTabs(op.profileTabs);
    if (profileTabs) step.profileTabs = profileTabs;
    if (isValidTool(op.clearanceTool)) step.clearanceTool = sanitizeTool(op.clearanceTool);
    if (
      typeof op.cleanupDirection === 'string' &&
      VALID_CLEANUP_DIRECTIONS.has(op.cleanupDirection as CleanupPassDirection)
    ) {
      step.cleanupDirection = op.cleanupDirection as CleanupPassDirection;
    }
    const invertRaised = sanitizeInvertRaised(op.invertRaised);
    if (invertRaised) step.invertRaised = invertRaised;
    const relief = sanitizeRelief(op.relief);
    if (relief) step.relief = relief;
    if (Array.isArray(op.contourIds)) {
      const kept = op.contourIds.filter(
        (cid): cid is string => typeof cid === 'string' && validContourIds.has(cid)
      );
      if (kept.length > 0) step.contourIds = kept;
    }
    if (Array.isArray(op.layerIds)) {
      const keptLayers = op.layerIds.filter((lid): lid is string => typeof lid === 'string');
      if (keptLayers.length > 0) step.layerIds = keptLayers;
    }

    out.push(step);
  }

  return out.length > 0 ? out : undefined;
}

function sanitizeContours(raw: unknown): Contour2D[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > MAX_PROJECT_CONTOURS) {
    throw new Error(
      `Project contour count (${raw.length}) exceeds maximum allowed limit (${MAX_PROJECT_CONTOURS}).`
    );
  }
  const out: Contour2D[] = [];
  let totalVertices = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (!Array.isArray(c.points)) continue;
    if (totalVertices + c.points.length > MAX_PROJECT_TOTAL_VERTICES) {
      throw new Error(
        `Project total vertex count exceeds maximum allowed limit (${MAX_PROJECT_TOTAL_VERTICES}).`
      );
    }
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
    totalVertices += pts.length;
    const rawId = typeof c.id === 'string' && c.id.trim() ? c.id.trim().slice(0, 120) : `contour-${i + 1}`;
    const rawLayerId =
      typeof c.layerId === 'string' && c.layerId.trim() && !FORBIDDEN_JSON_KEYS.has(c.layerId.trim())
        ? c.layerId.trim().slice(0, 80)
        : undefined;
    const rawName = typeof c.name === 'string' ? c.name.trim().slice(0, 120) : undefined;
    out.push({
      id: FORBIDDEN_JSON_KEYS.has(rawId) ? `contour-${i + 1}` : rawId,
      closed: Boolean(c.closed),
      points: pts,
      layerId: rawLayerId,
      name: rawName || undefined,
    });
  }
  return out;
}

function sanitizeLayers(raw: unknown): VectorLayer[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seenIds = new Set<string>();
  const out: VectorLayer[] = [];

  for (let i = 0; i < raw.length && out.length < MAX_PROJECT_LAYERS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' ? rec.id.trim().slice(0, 80) : '';
    if (!rawId || FORBIDDEN_JSON_KEYS.has(rawId) || seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    const rawName = typeof rec.name === 'string' ? rec.name.trim().slice(0, 120) : '';
    const rawColor = typeof rec.color === 'string' ? rec.color.trim() : '';
    const color = SAFE_HEX_COLOR_RE.test(rawColor)
      ? rawColor
      : LAYER_COLOR_PALETTE[out.length % LAYER_COLOR_PALETTE.length];

    out.push({
      id: rawId,
      name: rawName || rawId,
      visible: rec.visible !== false,
      locked: Boolean(rec.locked),
      color,
    });
  }

  return out.length > 0 ? out : undefined;
}

function sanitizeProjectTemplates(raw: unknown): ToolpathTemplate[] {
  if (!Array.isArray(raw)) {
    return BUILTIN_TEMPLATES.map((t) => sanitizeTemplate(t));
  }
  const seenIds = new Set<string>();
  const out: ToolpathTemplate[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_PROJECT_TEMPLATES; i++) {
    try {
      const clean = sanitizeTemplate(raw[i]);
      if (seenIds.has(clean.id)) continue;
      seenIds.add(clean.id);
      out.push(clean);
    } catch {
      // Skip malformed or poisoned embedded template entries cleanly
    }
  }
  return out.length > 0 ? out : BUILTIN_TEMPLATES.map((t) => sanitizeTemplate(t));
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

  if (Array.isArray(obj.tools) && obj.tools.length > MAX_USER_TOOLS) {
    throw new Error(
      `Project file tool count (${obj.tools.length.toLocaleString()}) exceeds maximum allowed limit (${MAX_USER_TOOLS}).`
    );
  }
  const rawTools = Array.isArray(obj.tools) ? obj.tools.filter(isValidTool) : [];
  const toolsById = new Map<string, ToolBit>();
  for (const rawTool of rawTools) {
    const clean = sanitizeTool(rawTool);
    toolsById.set(clean.id, clean);
  }
  const tools: ToolBit[] =
    toolsById.size > 0 ? Array.from(toolsById.values()) : DEFAULT_TOOLS.map((t) => ({ ...t }));

  const jobTool = isValidTool(rawJob.tool) ? sanitizeTool(rawJob.tool) : { ...tools[0] };
  const contours = sanitizeContours(rawJob.contours);
  const validContourIds = new Set(contours.map((c) => c.id));
  const rawLayers = sanitizeLayers(rawJob.layers);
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

  const invertRaised = sanitizeInvertRaised(rawJob.invertRaised);
  const inlay = sanitizeInlay(rawJob.inlay);
  const profileTabs = sanitizeProfileTabs(rawJob.profileTabs);
  const clearanceTool = isValidTool(rawJob.clearanceTool)
    ? sanitizeTool(rawJob.clearanceTool)
    : undefined;
  const relief = sanitizeRelief(rawJob.relief);
  const operations = sanitizeOperationSteps(rawJob.operations, jobTool, validContourIds);
  const multiToolOutputMode: MultiToolOutputMode =
    rawJob.multiToolOutputMode === 'separate' ? 'separate' : 'combined';
  const targetContourIds = Array.isArray(rawJob.targetContourIds)
    ? rawJob.targetContourIds.filter(
        (id): id is string => typeof id === 'string' && validContourIds.has(id)
      )
    : undefined;
  const arcFitting = sanitizeArcFitting(rawJob.arcFitting);
  const helicalEntry =
    typeof rawJob.helicalEntry === 'boolean' ? rawJob.helicalEntry : undefined;

  const twoSidedFlip: TwoSidedFlipParams | undefined =
    rawJob.twoSidedFlip && typeof rawJob.twoSidedFlip === 'object'
      ? resolveTwoSidedFlipParams(rawJob.twoSidedFlip as Partial<TwoSidedFlipParams>)
      : undefined;

  const tiling: JobTilingParams | undefined =
    rawJob.tiling && typeof rawJob.tiling === 'object'
      ? resolveJobTilingParams(rawJob.tiling as Partial<JobTilingParams>)
      : undefined;

  // Construct clean allowlisted JobConfig (prevents prototype pollution and preserves legacy .ocf defaults)
  const job: JobConfig = {
    stockWidthMm,
    stockHeightMm,
    stockThicknessMm,
    safeZMm,
    maxCutDepthMm,
    origin,
    tool: jobTool,
    mode,
    inlay,
    profileTabs,
    clearanceTool,
    cleanupDirection,
    invertRaised,
    heightmap,
    relief,
    operations,
    multiToolOutputMode,
    layers,
    targetContourIds:
      targetContourIds && targetContourIds.length > 0 ? targetContourIds : undefined,
    arcFitting,
    helicalEntry,
    postProcessor,
    twoSidedFlip,
    tiling,
    contours,
  };

  const templates = sanitizeProjectTemplates(obj.templates);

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
  if (typeof json !== 'string' || !json.trim()) {
    throw new Error('Invalid project file: empty JSON content.');
  }
  if (json.length > MAX_PROJECT_JSON_BYTES) {
    throw new Error(
      `Project file exceeds maximum allowed size (${Math.round(MAX_PROJECT_JSON_BYTES / (1024 * 1024))} MiB).`
    );
  }
  const parsed: unknown = JSON.parse(json, (key, value) =>
    FORBIDDEN_JSON_KEYS.has(key) ? undefined : value
  );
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
