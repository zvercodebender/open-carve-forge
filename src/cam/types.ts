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
}

export type OperationMode =
  | 'vcarve'
  | 'inlay_female_pocket'
  | 'inlay_male_plug'
  | 'pocket'
  | 'profile';

export interface InlayParams {
  inlayDepthMm: number;
  glueGapMm: number;
  topAirGapMm: number;
  mirrorAxis: 'x' | 'y';
}

export interface HoldingTabParams {
  tabWidthMm: number;
  tabHeightMm: number;
  tabCount: number;
}

export interface JobConfig {
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  safeZMm: number;
  maxCutDepthMm: number;
  tool: ToolBit;
  mode: OperationMode;
  inlay?: InlayParams;
  profileTabs?: HoldingTabParams;
  clearanceTool?: ToolBit;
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
}

export interface ToolpathResult {
  segments: ToolpathSegment[];
  /** Interleaved [x1, y1, z1, x2, y2, z2, ...] for Three.js LineSegments */
  vertexBuffer: Float32Array;
  /** Per-segment move flag (0=Rapid, 1=Feed, 2=Arc) */
  moveTypeBuffer: Uint8Array;
  gcode: string;
  estimatedSeconds: number;
}
