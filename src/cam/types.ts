export type ToolType = 'vbit' | 'endmill' | 'tapered_ballnose' | 'surfacing';

export interface ToolBit {
  id: string;
  name: string;
  type: ToolType;
  diameterMm: number;
  /** Included angle in degrees (used for vbit and tapered_ballnose) */
  angleDeg?: number;
  tipDiameterMm?: number;
  stepdownMm: number;
  stepoverRatio: number;
  feedRateMmMin: number;
  plungeRateMmMin: number;
  spindleRpm: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Contour2D {
  id: string;
  closed: boolean;
  points: Point2D[];
  /** Optional layer identifier for grouping & visibility toggling */
  layerId?: string;
  /** Optional human-readable contour label */
  name?: string;
}

export interface VectorLayer {
  id: string;
  name: string;
  visible: boolean;
  locked?: boolean;
  color: string;
}

export type OperationMode =
  | 'vcarve'
  | 'inlay_female_pocket'
  | 'inlay_male_plug'
  | 'pocket'
  | 'profile'
  | 'relief';

export type PlugBorderShape = 'none' | 'box' | 'circle';

export type TextAlign = 'left' | 'center' | 'right';
export type TextBorderShape = 'none' | 'box' | 'circle';

export interface TextEngravingParams {
  /** Multi-line text separated by newlines */
  text: string;
  /** Target cap height in mm */
  fontHeightMm: number;
  /** Line spacing multiplier relative to fontHeightMm (default 1.35) */
  lineSpacingRatio: number;
  /** Additional inter-character spacing in mm (default 0) */
  charSpacingMm: number;
  /** Horizontal alignment for multi-line text */
  align: TextAlign;
  /** Circular arc radius in mm (> 0 curves text along a circle; 0 = straight) */
  arcRadiusMm?: number;
  /** Placement when curving along an arc */
  arcPlacement?: 'top' | 'bottom';
  /** Counter-clockwise rotation angle in degrees */
  rotationDeg?: number;
  /** Optional engraved centerline border frame (`closed: false` loop) around the text */
  borderShape?: TextBorderShape;
  /** Margin (mm) between text and bounding border */
  borderMarginMm?: number;
  /** Curve flattening chord error tolerance in mm (default 0.05) */
  curveToleranceMm?: number;
}

export interface InlayParams {
  inlayDepthMm: number;
  glueGapMm: number;
  topAirGapMm: number;
  mirrorAxis: 'x' | 'y';
  /** Optional F-Engrave-style outer frame carved around the proud male plug */
  plugBorderShape?: PlugBorderShape;
  /** Margin (mm) outside the expanded male plug for the relief trench or border */
  plugBorderMarginMm?: number;
  /** Enable medial-axis thin-stroke tapering and sharp-corner ramping (default: true) */
  useMedialAxis?: boolean;
}

export interface ManualHoldingTab {
  id: string;
  /** Optional source contour ID this tab is attached to */
  contourId?: string;
  /** Stock-space position (mm) along the contour / profile path */
  x: number;
  y: number;
  /** Optional per-tab width override in mm (falls back to HoldingTabParams.tabWidthMm) */
  widthMm?: number;
  /** Optional per-tab height override in mm (falls back to HoldingTabParams.tabHeightMm) */
  heightMm?: number;
}

export interface HoldingTabParams {
  tabWidthMm: number;
  tabHeightMm: number;
  tabCount: number;
  /** Optional user-placed holding tabs projected onto the nearest profile path loop */
  manualTabs?: ManualHoldingTab[];
}

export interface HeightmapGrid {
  width: number;
  height: number;
  pixelSizeMm: number;
  /** Deepest relief floor in mm (<= 0) */
  minZMm: number;
  /** Top of relief in mm (typically 0) */
  maxZMm: number;
  /** Row-major normalized height values in [0, 1] at index y * width + x */
  data: Float32Array;
}

export interface ReliefParams {
  strategy: 'raster_x' | 'raster_y' | 'raster_45';
  includeRoughing: boolean;
  roughingAllowanceMm: number;
  roughingTool?: ToolBit;
}

/**
 * Flat-bottom cleanup / clearing pass strategy for V-Carve and Prismatic Inlay floors.
 * - `'concentric'`: Inward offset rings following the region boundary (default).
 * - `'linear_x'`: Serpentine horizontal scanlines along X + perimeter cleanup.
 * - `'linear_y'`: Serpentine vertical scanlines along Y + perimeter cleanup.
 * - `'crosshatch'`: Linear X passes followed by perpendicular Linear Y passes + perimeter cleanup.
 */
export type CleanupPassDirection = 'concentric' | 'linear_x' | 'linear_y' | 'crosshatch';

/** Outer boundary shape generated around contours when Invert / Raised Text mode is active. */
export type InvertFrameShape = 'box' | 'rounded_box' | 'circle';

/**
 * One-click "Invert / Raised Text" configuration that automatically surrounds closed contours
 * with a pocket boundary frame so letters and artwork stand proud above the carved background.
 * All dimensions are in millimeters (`mm`).
 */
export interface InvertRaisedParams {
  /** When `true`, surrounds closed contours with an outer frame to invert carved vs. proud regions. */
  enabled: boolean;
  /** Shape of the surrounding recessed pocket border (default: `'rounded_box'`). */
  frameShape?: InvertFrameShape;
  /** Clearance margin outside the artwork bounding box in millimeters (`mm`, default: `8.0`). */
  marginMm?: number;
  /** Corner fillet radius for `'rounded_box'` in millimeters (`mm`, default: `4.0`). */
  cornerRadiusMm?: number;
}

export interface OperationStep {
  id: string;
  name: string;
  enabled?: boolean;
  mode: OperationMode;
  tool: ToolBit;
  maxCutDepthMm?: number;
  inlay?: InlayParams;
  profileTabs?: HoldingTabParams;
  clearanceTool?: ToolBit;
  /** Optional flat-bottom cleanup pass direction for V-carve and inlay steps (default: `'concentric'`). */
  cleanupDirection?: CleanupPassDirection;
  /** Optional one-click Invert / Raised Text framing for `vcarve` and `pocket` steps. */
  invertRaised?: InvertRaisedParams;
  relief?: ReliefParams;
  /** Optional subset of contour IDs targeted by this operation (undefined = all visible) */
  contourIds?: string[];
  /** Optional subset of layer IDs targeted by this operation (undefined = all visible) */
  layerIds?: string[];
}

export interface ToolpathTemplate {
  id: string;
  name: string;
  description: string;
  steps: OperationStep[];
}

export type MultiToolOutputMode = 'separate' | 'combined';

export type WorkOrigin =
  | 'bottom_left'
  | 'center'
  | 'top_left'
  | 'bottom_right'
  | 'top_right';

/** Optional coolant or vacuum/dust-collector relay mode emitted in GRBL G-code. */
export type CoolantMode = 'none' | 'm7' | 'm8' | 'both';

/**
 * GRBL 1.1+ post-processor customization settings.
 * Rapid speeds are strictly in millimeters per minute (`mm/min`) and dwell is in seconds (`s`).
 */
export interface PostProcessorConfig {
  /** Custom GRBL preamble lines inserted after `G21`/`G90`/`G17` and initial safe-Z retract. */
  preamble?: string;
  /** Custom GRBL postamble lines inserted after spindle/coolant stop and return-to-origin, before `M2`. */
  postamble?: string;
  /** Spindle spin-up dwell in seconds emitted as `G4 P<sec>` after every `M3` (`0` = disabled). */
  spindleDwellSec?: number;
  /** Optional coolant / vacuum relay commands (`m7`, `m8`, `both`; `M9` is emitted on stop & tool change). */
  coolantMode?: CoolantMode;
  /** Maximum rapid traverse speed along X in `mm/min` (GRBL `$110`, default `3000`). */
  rapidRateXMmMin?: number;
  /** Maximum rapid traverse speed along Y in `mm/min` (GRBL `$111`, default `3000`). */
  rapidRateYMmMin?: number;
  /** Maximum rapid traverse speed along Z in `mm/min` (GRBL `$112`, default `1000`). */
  rapidRateZMmMin?: number;
}

export interface SimulationGrid {
  width: number;
  height: number;
  /** Row-major carved surface Z in millimeters (<= 0, 0 = top of uncarved stock) */
  heights: Float32Array;
}

export interface ArcFittingParams {
  /** Enable tangent G2/G3 circular arc fitting (default: true) */
  enabled?: boolean;
  /** Maximum radial & chord sagitta deviation in mm (default: 0.03) */
  toleranceMm?: number;
  /** Minimum fitted arc radius in mm (default: 0.25) */
  minRadiusMm?: number;
  /** Maximum fitted arc radius in mm (default: 2000) */
  maxRadiusMm?: number;
}

/**
 * Configuration for symmetric two-sided stock flip alignment pin / dowel holes and
 * automatic bottom-side contour mirroring. All linear dimensions are in millimeters (`mm`).
 */
export interface TwoSidedFlipParams {
  /** Enable two-sided job flip mode. */
  enabled: boolean;
  /** Flip axis across stock center: `'x'` = left-right book flip (`X = W/2`), `'y'` = top-bottom flip (`Y = H/2`). */
  flipAxis: 'x' | 'y';
  /** Active machining side; `'bottom'` automatically mirrors contours across `flipAxis`. */
  activeSide: 'top' | 'bottom';
  /** Emit a dedicated alignment dowel-pin drilling/boring `.nc` step file. */
  includeAlignmentPins: boolean;
  /** Number of mirror-symmetric registration pins (`2`, `3` asymmetric-along-axis, or `4` corners). */
  pinCount: 2 | 3 | 4;
  /** Alignment dowel diameter in millimeters (`mm`, e.g., `6.35` for 1/4" dowel). */
  pinDiameterMm: number;
  /** Alignment pin hole depth below `Z = 0.0` in millimeters (`mm`, positive magnitude). */
  pinDepthMm: number;
  /** Distance from stock outer edges to alignment pin centers in millimeters (`mm`). */
  pinInsetMm: number;
}

/**
 * Configuration for splitting oversized jobs into indexed XY tiles for carving boards
 * larger than the CNC router bed (e.g., FoxAlien Masuter 3S). All dimensions in `mm`.
 */
export interface JobTilingParams {
  /** Enable XY job tiling export. */
  enabled: boolean;
  /** Usable tile span along X in millimeters (`mm`, e.g., `300`). */
  tileWidthMm: number;
  /** Usable tile span along Y in millimeters (`mm`, e.g., `300`). */
  tileHeightMm: number;
  /** Seam overlap across adjacent tile boundaries in millimeters (`mm`, default `5.0`). */
  overlapMm: number;
  /**
   * Coordinate zero convention for exported tile `.nc` files:
   * - `'per_tile'`: Shifts each tile so `(0, 0)` is the tile's bottom-left fence index (slide board by `tileWidthMm`/`tileHeightMm`).
   * - `'stock'`: Preserves global stock coordinates using `job.origin`.
   */
  originMode: 'per_tile' | 'stock';
}

export interface JobConfig {
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  safeZMm: number;
  maxCutDepthMm: number;
  /** Work coordinate zero (X=0, Y=0) reference point on the stock for GRBL emission */
  origin?: WorkOrigin;
  tool: ToolBit;
  mode: OperationMode;
  inlay?: InlayParams;
  profileTabs?: HoldingTabParams;
  clearanceTool?: ToolBit;
  /** Flat-bottom cleanup pass direction for V-carve and prismatic inlay floors (default: `'concentric'`). */
  cleanupDirection?: CleanupPassDirection;
  /** Optional one-click Invert / Raised Text framing for `vcarve` and `pocket` modes. */
  invertRaised?: InvertRaisedParams;
  heightmap?: HeightmapGrid;
  relief?: ReliefParams;
  /** Optional ordered multi-operation toolpath stack (e.g. from a reusable template) */
  operations?: OperationStep[];
  multiToolOutputMode?: MultiToolOutputMode;
  /** Optional layer definitions controlling contour visibility & grouping */
  layers?: VectorLayer[];
  /** Optional subset of contour IDs targeted in single-operation mode (undefined = all visible) */
  targetContourIds?: string[];
  /** Optional G2/G3 tangent circular arc fitting settings (defaults to enabled) */
  arcFitting?: ArcFittingParams;
  /** Enable helical G2/G3 ramp entries for circular pockets & tight plunge zones (default: true) */
  helicalEntry?: boolean;
  /** Optional GRBL 1.1+ post-processor customization (preamble/postamble, dwell, coolant, per-axis rapids) */
  postProcessor?: PostProcessorConfig;
  /** Optional two-sided job flip configuration (alignment dowel pins + bottom-side mirroring) */
  twoSidedFlip?: TwoSidedFlipParams;
  /** Optional XY job tiling configuration for boards larger than the CNC bed */
  tiling?: JobTilingParams;
  contours: Contour2D[];
}

export const MOVE_RAPID = 0;
export const MOVE_FEED = 1;
export const MOVE_ARC = 2;

export interface ToolpathSegment {
  type: typeof MOVE_RAPID | typeof MOVE_FEED | typeof MOVE_ARC;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  feedRate: number;
  /** Arc center X in stock coordinates (mm) when `type === MOVE_ARC` */
  cx?: number;
  /** Arc center Y in stock coordinates (mm) when `type === MOVE_ARC` */
  cy?: number;
  /** Arc direction when `type === MOVE_ARC`: `true` = G2 (CW), `false` = G3 (CCW) */
  clockwise?: boolean;
}

export interface PerStepToolpathFile {
  stepId: string;
  stepName: string;
  toolId: string;
  toolName: string;
  mode: OperationMode;
  filename: string;
  segments: ToolpathSegment[];
  gcode: string;
  estimatedSeconds: number;
}

export type PreFlightWarningSeverity = 'danger' | 'warning' | 'info';

export type PreFlightWarningCode =
  | 'exceeds_stock_thickness'
  | 'through_cut_no_tabs'
  | 'out_of_stock_bounds'
  | 'bit_clamped_depth'
  | 'multi_bit_tool_change'
  | 'low_safe_z'
  | 'custom_post_gcode'
  | 'empty_toolpath';

export interface PreFlightWarning {
  id: string;
  code: PreFlightWarningCode;
  severity: PreFlightWarningSeverity;
  title: string;
  detail: string;
  targetTab: 'design' | 'toolpath' | 'export';
  targetSection:
    | 'input'
    | 'stock'
    | 'layers'
    | 'operations'
    | 'tool'
    | 'operationParams'
    | 'post';
}

export interface PreFlightToolSummary {
  stepId: string;
  stepName: string;
  toolId: string;
  toolName: string;
  estimatedSeconds: number;
  deepestZMm: number;
}

/**
 * Worker-computed pre-flight CNC safety checklist and job envelope summary (`mm` / `s`).
 */
export interface PreFlightSummary {
  hasCuttingMoves: boolean;
  /** Deepest cutting Z elevation in millimeters (`<= 0`, `Z = 0.0` at top of stock). */
  deepestZMm: number;
  /** Positive maximum actual cut depth in millimeters (`mm`). */
  maxCutDepthActualMm: number;
  stockThicknessMm: number;
  isThroughCut: boolean;
  /** Cutting envelope bounds in stock coordinates (`mm`), or `null` when empty. */
  cutBoundsMm: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    width: number;
    height: number;
  } | null;
  /** Maximum overhang outside `[0, stockWidthMm] × [0, stockHeightMm]` in millimeters (`mm`). */
  stockOverhangMm: number;
  totalEstimatedSeconds: number;
  /** Total lateral `G0` air-travel distance in millimeters (`mm`). */
  lateralRapidDistanceMm: number;
  toolChangeCount: number;
  perTool: PreFlightToolSummary[];
  warnings: PreFlightWarning[];
}

/**
 * Metadata for a distinct cutting tool present in a computed toolpath, indexed by
 * `ToolpathResult.toolIndexBuffer` (`0..255`) for multi-bit 2D/3D coloring, filtering,
 * per-tool carved simulation, and animated 3D bit-swap playback.
 */
export interface ToolpathToolMeta {
  /** Zero-based index stored in `toolIndexBuffer` for segments owned by this tool. */
  toolIndex: number;
  toolId: string;
  toolName: string;
  /** Canonical tool geometry & feeds (`mm`, `deg`, `mm/min`) for 3D playback & simulation. */
  tool: ToolBit;
  /** Number of tessellated preview segments in `vertexBuffer` belonging to this tool. */
  segmentCount: number;
  /** Distinct operation step names executed by this tool. */
  stepNames: string[];
}

export interface ToolpathResult {
  segments: ToolpathSegment[];
  /** Interleaved [x1, y1, z1, x2, y2, z2, ...] for Three.js LineSegments */
  vertexBuffer: Float32Array;
  /** Per-segment move flag (0=Rapid, 1=Feed, 2=Arc) */
  moveTypeBuffer: Uint8Array;
  /** Per-segment tool palette index (`0..255`) matching `toolPalette[toolIndex]`. */
  toolIndexBuffer: Uint8Array;
  /** Ordered metadata for every distinct tool present in `vertexBuffer`. */
  toolPalette: ToolpathToolMeta[];
  gcode: string;
  estimatedSeconds: number;
  /** Individual per-tool GRBL files when running a multi-operation stack */
  stepFiles?: PerStepToolpathFile[];
  /** Pre-flight safety checklist & job envelope metrics computed off-main-thread */
  preflight?: PreFlightSummary;
}
