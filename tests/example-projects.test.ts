import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { parseProjectFromJson, serializeProjectToJson } from '../src/cam/project';
import { MOVE_FEED, MOVE_ARC } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';
import {
  BUILTIN_EXAMPLES,
  isProjectModifiedFromDefault,
  loadExampleProjectRawJson,
  loadExampleProjectSnapshot,
} from '../src/utils/exampleProjects';

function assertGrblSafety(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode
    .split('\n')
    .map((l) => l.replace(/;.*$/, '').trim())
    .filter((l) => l.length > 0 && !l.startsWith('('));
  expect(lines).toContain('G21');
  expect(lines).toContain('G90');
  expect(lines).toContain('G17');
  expect(lines.some((l) => l === 'M5' || l.startsWith('M5 '))).toBe(true);
  expect(lines.some((l) => l === 'M2' || l.startsWith('M2 '))).toBe(true);
  expect(lines.some((l) => l.startsWith('G64'))).toBe(false);

  let curZ = 0;
  let minZ = 0;
  for (const line of lines) {
    const zMatch = line.match(/Z(-?\d+(?:\.\d+)?)/);
    const hasXY = /[XY]-?\d/.test(line);
    if (line.startsWith('G0 ')) {
      if (hasXY) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 0.001);
      }
      if (zMatch) curZ = parseFloat(zMatch[1]);
    } else if (zMatch) {
      curZ = parseFloat(zMatch[1]);
      if (curZ < minZ) minZ = curZ;
    }
  }
  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.005);
}

describe('Built-In Example Projects (examples/*.ocf) & Quick-Start Loader (#17)', () => {
  it('loads all 5 examples/*.ocf files, round-trips cleanly, and emits GRBL-safe toolpaths', async () => {
    expect(BUILTIN_EXAMPLES).toHaveLength(5);

    for (const meta of BUILTIN_EXAMPLES) {
      const raw = await loadExampleProjectRawJson(meta.id);
      expect(raw.length).toBeGreaterThan(200);

      const snapshot = await loadExampleProjectSnapshot(meta.id);
      expect(snapshot.name).toBe(meta.title);
      expect(snapshot.job.mode).toBe(meta.mode);
      expect(snapshot.job.stockWidthMm).toBe(meta.stockWidthMm);
      expect(snapshot.job.stockHeightMm).toBe(meta.stockHeightMm);
      expect(snapshot.job.stockThicknessMm).toBe(meta.stockThicknessMm);

      // Verify lossless .ocf round-trip (including 96x96 Float32Array heightmap for 3D relief)
      const roundTripped = parseProjectFromJson(serializeProjectToJson(snapshot));
      expect(roundTripped.job.mode).toBe(snapshot.job.mode);
      if (snapshot.job.heightmap) {
        expect(roundTripped.job.heightmap?.data).toBeInstanceOf(Float32Array);
        expect(roundTripped.job.heightmap?.width).toBe(96);
        expect(roundTripped.job.heightmap?.height).toBe(96);
      }

      // Compute full toolpath & assert GRBL 1.1+ safety
      const result = computeJob(roundTripped.job, roundTripped.name);
      const cutSegs = result.segments.filter(
        (s) => s.type === MOVE_FEED || s.type === MOVE_ARC
      );
      expect(cutSegs.length).toBeGreaterThan(10);
      assertGrblSafety(result.gcode, roundTripped.job.safeZMm, roundTripped.job.maxCutDepthMm);
      if (result.stepFiles) {
        for (const sf of result.stepFiles) {
          assertGrblSafety(sf.gcode, roundTripped.job.safeZMm, roundTripped.job.maxCutDepthMm);
        }
      }
    }
  }, 15_000);

  it('matches requested 100x100 mm dimensions for Prismatic Inlay and Profile + Tabs demos', async () => {
    const inlay = await loadExampleProjectSnapshot('prismatic-inlay');
    expect(inlay.job.stockWidthMm).toBe(100);
    expect(inlay.job.stockHeightMm).toBe(100);
    expect(inlay.job.inlay?.inlayDepthMm).toBe(4.0);
    expect(inlay.job.clearanceTool?.id).toBe('endmill-1.5875');

    const profile = await loadExampleProjectSnapshot('profile-with-tabs');
    expect(profile.job.stockWidthMm).toBe(100);
    expect(profile.job.stockHeightMm).toBe(100);
    expect(profile.job.profileTabs?.manualTabs).toHaveLength(4);
    expect(profile.job.contours).toHaveLength(2);
  });

  it('detects modified user projects cleanly without nagging when switching between starter demos', async () => {
    useProjectStore.getState().resetProject();
    const initial = useProjectStore.getState();
    expect(isProjectModifiedFromDefault(initial)).toBe(false);

    // Renaming or translating contour marks workspace as modified
    useProjectStore.getState().setProjectName('Custom Walnut Sign');
    expect(isProjectModifiedFromDefault(useProjectStore.getState())).toBe(true);

    useProjectStore.getState().resetProject();
    useProjectStore.getState().translateSelected(5, 0);
    expect(isProjectModifiedFromDefault(useProjectStore.getState())).toBe(true);

    // Loading a built-in example allows switching directly to another example without nagging
    const inlay = await loadExampleProjectSnapshot('prismatic-inlay');
    useProjectStore.getState().loadProjectSnapshot(inlay);
    expect(isProjectModifiedFromDefault(useProjectStore.getState())).toBe(false);

    useProjectStore.getState().resetProject();
  });
});
