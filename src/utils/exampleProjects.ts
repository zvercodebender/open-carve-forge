import { parseProjectFromJson, ProjectSnapshot } from '../cam/project';
import { JobConfig, OperationMode } from '../cam/types';

export type ExampleProjectId =
  | 'prismatic-inlay'
  | 'raised-text-plaque'
  | 'profile-with-tabs'
  | 'cxf-stick-engraving'
  | 'relief-medallion';

export interface ExampleProjectMeta {
  id: ExampleProjectId;
  filename: string;
  title: string;
  mode: OperationMode;
  modeLabel: string;
  shortSummary: string;
  highlights: string;
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  cutDepthMm: number;
  recommendedTools: string;
  docsPath: string;
  approxSizeLabel: string;
  defaultView: 'split' | '3d';
}

/**
 * Metadata catalog for the 5 built-in starter projects backed by real `.ocf` files in `examples/`.
 * Geometry and heightmap payloads are loaded lazily on demand via Vite dynamic `?raw` imports so
 * zero `.ocf` bytes are bundled into the initial application chunk.
 */
export const BUILTIN_EXAMPLES: ReadonlyArray<ExampleProjectMeta> = [
  {
    id: 'prismatic-inlay',
    filename: 'prismatic-inlay.ocf',
    title: 'Walnut Crest Prismatic Inlay',
    mode: 'inlay_female_pocket',
    modeLabel: 'Prismatic Inlay',
    shortSummary:
      'Heraldic shield & inner diamond crest configured for F-Engrave female pocket and mirrored male plug mating.',
    highlights: 'Live cross-section diagram, 0.5 mm glue gap, 1.0 mm air gap, two-bit concentric cleanup.',
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    cutDepthMm: 4.0,
    recommendedTools: '60° V-Bit + 1/16" Flat Clearance End Mill',
    docsPath: 'guides/inlay-female-pocket.html',
    approxSizeLabel: '~11 KB',
    defaultView: 'split',
  },
  {
    id: 'raised-text-plaque',
    filename: 'raised-text-plaque.ocf',
    title: 'Raised-Text Workshop Plaque',
    mode: 'vcarve',
    modeLabel: 'V-Carve · Invert',
    shortSummary:
      'One-click Invert / Raised Text mode leaves proud "FORGE" lettering inside a recessed rounded-box pocket.',
    highlights: 'Preserved letter holes (O, R), Linear X clearing, two-bit roughing + V-bit finishing.',
    stockWidthMm: 180,
    stockHeightMm: 80,
    stockThicknessMm: 19,
    cutDepthMm: 3.5,
    recommendedTools: '60° V-Bit + 1/4" Flat Clearance End Mill',
    docsPath: 'guides/vcarve.html',
    approxSizeLabel: '~22 KB',
    defaultView: 'split',
  },
  {
    id: 'profile-with-tabs',
    filename: 'profile-with-tabs.ocf',
    title: 'Rounded Coaster with Holding Tabs',
    mode: 'profile',
    modeLabel: '2D Profile Cutout',
    shortSummary:
      'Full through-cut 76 × 76 mm rounded coaster with a center Ø 32 mm cutout ring and 4 interactive holding tabs.',
    highlights: 'Inner-before-outer cutout safety, 4 pre-placed 8 × 2 mm tabs, tangent G2/G3 corner arcs.',
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 12,
    cutDepthMm: 12.2,
    recommendedTools: '1/4" (6.35 mm) Upcut End Mill',
    docsPath: 'guides/profile.html',
    approxSizeLabel: '~16 KB',
    defaultView: 'split',
  },
  {
    id: 'cxf-stick-engraving',
    filename: 'cxf-stick-engraving.ocf',
    title: 'Single-Line Hershey Stick Nameplate',
    mode: 'vcarve',
    modeLabel: 'Single-Line CXF',
    shortSummary:
      'Open centerline strokes ("WORKSHOP / CNC 01") scored cleanly in a single pass with zero double-wall inflation.',
    highlights: 'Built-in Hershey Simplex stick font, direct 0.8 mm centerline scoring, chamfered tag outline.',
    stockWidthMm: 120,
    stockHeightMm: 55,
    stockThicknessMm: 10,
    cutDepthMm: 0.8,
    recommendedTools: '30° V-Bit (6.35 mm)',
    docsPath: 'guides/vcarve.html',
    approxSizeLabel: '~29 KB',
    defaultView: 'split',
  },
  {
    id: 'relief-medallion',
    filename: 'relief-medallion.ocf',
    title: 'Sculpted 3D Relief Medallion',
    mode: 'relief',
    modeLabel: '3D Relief',
    shortSummary:
      'Lossless 96 × 96 procedural heightmap featuring a recessed dish, raised beaded rim, and 6-point central star boss.',
    highlights: 'Z-level end-mill roughing + 0.5 mm tapered ball-nose Raster X finishing, Base64 Float32 heightmap.',
    stockWidthMm: 100,
    stockHeightMm: 100,
    stockThicknessMm: 19,
    cutDepthMm: 6.0,
    recommendedTools: '0.5 mm Tapered Ball Nose + 1/4" Roughing End Mill',
    docsPath: 'guides/relief.html',
    approxSizeLabel: '~58 KB',
    defaultView: 'split',
  },
];

// Lazy dynamic raw imports — Vite splits each `.ocf` file into its own on-demand chunk
const EXAMPLE_LOADERS: Record<ExampleProjectId, () => Promise<{ default: string }>> = {
  'prismatic-inlay': () => import('../../examples/prismatic-inlay.ocf?raw'),
  'raised-text-plaque': () => import('../../examples/raised-text-plaque.ocf?raw'),
  'profile-with-tabs': () => import('../../examples/profile-with-tabs.ocf?raw'),
  'cxf-stick-engraving': () => import('../../examples/cxf-stick-engraving.ocf?raw'),
  'relief-medallion': () => import('../../examples/relief-medallion.ocf?raw'),
};

/**
 * Lazily fetches the raw `.ocf` JSON string for a built-in example project.
 * @param id Built-in example identifier.
 * @returns Raw UTF-8 `.ocf` JSON string.
 */
export async function loadExampleProjectRawJson(id: ExampleProjectId): Promise<string> {
  const loader = EXAMPLE_LOADERS[id];
  if (!loader) {
    throw new Error(`Unknown example project "${id}".`);
  }
  const mod = await loader();
  return mod.default;
}

/**
 * Lazily loads and validates a built-in example `.ocf` file through the canonical
 * `parseProjectFromJson()` pipeline.
 * @param id Built-in example identifier.
 * @returns Validated `ProjectSnapshot` with internal geometry strictly in millimeters (`mm`).
 */
export async function loadExampleProjectSnapshot(
  id: ExampleProjectId
): Promise<ProjectSnapshot> {
  const raw = await loadExampleProjectRawJson(id);
  return parseProjectFromJson(raw);
}

/**
 * Returns `true` when the active workspace appears to hold user-customized geometry or settings
 * beyond the untouched default starter state (used to guard against accidental replacement).
 */
export function isProjectModifiedFromDefault(state: {
  projectName: string;
  job: JobConfig;
}): boolean {
  const trimmedName = state.projectName.trim();
  const isBuiltinExampleName = BUILTIN_EXAMPLES.some((ex) => ex.title === trimmedName);
  if (isBuiltinExampleName) {
    // Switching freely between built-in starter demos should not nag the user
    return false;
  }

  if (trimmedName !== '' && trimmedName !== 'Untitled Project') return true;
  if (state.job.heightmap) return true;
  if (state.job.operations && state.job.operations.length > 0) return true;
  if (
    state.job.stockWidthMm !== 100 ||
    state.job.stockHeightMm !== 100 ||
    state.job.stockThicknessMm !== 19
  ) {
    return true;
  }
  if (state.job.contours.length !== 1) return true;
  const only = state.job.contours[0];
  if (only.id !== 'star-shield' || only.points.length !== 6) return true;
  // Check if default crest was dragged/scaled/rotated from its initial (50, 82) top vertex
  if (Math.abs(only.points[0].x - 50) > 0.05 || Math.abs(only.points[0].y - 82) > 0.05) {
    return true;
  }
  return false;
}
