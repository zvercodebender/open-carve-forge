import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TOOLS,
  getFactoryDefaultTool,
  isBuiltinToolId,
  isToolModifiedFromFactoryDefault,
  MAX_TOOL_LIBRARY_JSON_BYTES,
  MAX_USER_TOOLS,
  parseToolLibraryFromJson,
  restoreToolsFromStorage,
  sanitizeToolBit,
  serializeToolLibraryToJson,
} from '../src/cam/presets';
import { parseProjectFromJson } from '../src/cam/project';
import { ToolBit } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

function installMockLocalStorage() {
  const backing = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.has(key) ? backing.get(key)! : null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return backing;
}

function uninstallMockLocalStorage() {
  delete (globalThis as { localStorage?: Storage }).localStorage;
}

afterEach(() => {
  uninstallMockLocalStorage();
  useProjectStore.getState().resetProject();
});

describe('Per-Project Tool Edit Retention & User Default Tool Library (#77)', () => {
  it('retains Tool Geometry & Feeds edits when switching to another bit and switching back', () => {
    useProjectStore.getState().resetProject();

    // Start on 60° V-Bit (factory stepdown = 2.0 mm) and edit stepdown -> 0.5 mm
    expect(useProjectStore.getState().job.tool.id).toBe('vbit-60');
    expect(useProjectStore.getState().job.tool.stepdownMm).toBe(2.0);
    useProjectStore.getState().updateTool({ stepdownMm: 0.5, feedRateMmMin: 950 });

    // Switch to 1/4" End Mill and edit its stepdown -> 1.25 mm
    const endmill = useProjectStore
      .getState()
      .tools.find((t) => t.id === 'endmill-6.35')!;
    useProjectStore.getState().setJob((prev) => ({ ...prev, tool: { ...endmill } }));
    expect(useProjectStore.getState().job.tool.id).toBe('endmill-6.35');
    useProjectStore.getState().updateTool({ stepdownMm: 1.25 });

    // Switch back to 60° V-Bit from store.tools (matching App.tsx dropdown)
    const vbitReloaded = useProjectStore
      .getState()
      .tools.find((t) => t.id === 'vbit-60')!;
    useProjectStore.getState().setJob((prev) => ({ ...prev, tool: { ...vbitReloaded } }));
    expect(useProjectStore.getState().job.tool.stepdownMm).toBe(0.5);
    expect(useProjectStore.getState().job.tool.feedRateMmMin).toBe(950);

    // Switching back to 1/4" End Mill also remembers 1.25 mm
    const endmillReloaded = useProjectStore
      .getState()
      .tools.find((t) => t.id === 'endmill-6.35')!;
    expect(endmillReloaded.stepdownMm).toBe(1.25);

    // Unsaved project edits reset cleanly on New Project (without overwriting global defaults)
    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().job.tool.stepdownMm).toBe(2.0);
  });

  it('persists built-in default overrides and custom tools in localStorage across New projects', () => {
    const backing = installMockLocalStorage();
    useProjectStore.getState().resetProject();

    // Customize built-in 60° V-Bit and click Save Default
    useProjectStore.getState().updateTool({ stepdownMm: 0.75, spindleRpm: 14000 });
    expect(isToolModifiedFromFactoryDefault(useProjectStore.getState().job.tool)).toBe(true);
    useProjectStore.getState().saveToolAsDefault();

    // Save a custom tool preset
    const customBit: ToolBit = {
      id: 'custom-vbit-90',
      name: '90° V-Bit (Shop Default)',
      type: 'vbit',
      diameterMm: 12.7,
      angleDeg: 90,
      tipDiameterMm: 0.1,
      stepdownMm: 1.2,
      stepoverRatio: 0.15,
      feedRateMmMin: 1400,
      plungeRateMmMin: 400,
      spindleRpm: 16000,
    };
    useProjectStore.getState().upsertTool(customBit);
    expect(backing.has('open-carve-forge:tools:v1')).toBe(true);

    // Clicking New Project loads the saved user defaults (both edited built-in + custom tool)
    useProjectStore.getState().resetProject();
    const afterNew = useProjectStore.getState();
    expect(afterNew.job.tool.id).toBe('vbit-60');
    expect(afterNew.job.tool.stepdownMm).toBe(0.75);
    expect(afterNew.job.tool.spindleRpm).toBe(14000);
    expect(afterNew.tools.some((t) => t.id === 'custom-vbit-90')).toBe(true);

    // Resetting the single built-in bit restores factory 2.0 mm / 16000 RPM while keeping custom tool
    useProjectStore.getState().resetToolToFactoryDefault('vbit-60');
    const afterResetOne = useProjectStore.getState();
    expect(afterResetOne.job.tool.stepdownMm).toBe(getFactoryDefaultTool('vbit-60')!.stepdownMm);
    expect(afterResetOne.job.tool.spindleRpm).toBe(16000);
    expect(isToolModifiedFromFactoryDefault(afterResetOne.job.tool)).toBe(false);
    expect(afterResetOne.tools.some((t) => t.id === 'custom-vbit-90')).toBe(true);

    // Deleting a custom tool removes it from persisted defaults too
    useProjectStore.getState().deleteTool('custom-vbit-90');
    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().tools.some((t) => t.id === 'custom-vbit-90')).toBe(false);
  });

  it('preserves saved user defaults when opening an external .ocf project with different tool feeds', () => {
    installMockLocalStorage();
    useProjectStore.getState().resetProject();

    // Save shop default: 60° V-Bit stepdown = 0.8 mm
    useProjectStore.getState().updateTool({ stepdownMm: 0.8 });
    useProjectStore.getState().saveToolAsDefault();

    // Build an external .ocf snapshot where 60° V-Bit had stepdown = 3.0 mm
    const externalSnapshot = useProjectStore.getState().getProjectSnapshot();
    externalSnapshot.tools = DEFAULT_TOOLS.map((t) =>
      t.id === 'vbit-60' ? { ...t, stepdownMm: 3.0 } : { ...t }
    );
    externalSnapshot.job = {
      ...externalSnapshot.job,
      tool: { ...DEFAULT_TOOLS[0], stepdownMm: 3.0 },
    };

    // Loading external project shows its 3.0 mm setting
    useProjectStore.getState().loadProjectSnapshot(externalSnapshot);
    expect(useProjectStore.getState().job.tool.stepdownMm).toBe(3.0);

    // Starting a New Project still restores the user's saved 0.8 mm shop default!
    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().job.tool.stepdownMm).toBe(0.8);
  });

  it('exports, imports, sanitizes, and validates tool library JSON safely', () => {
    installMockLocalStorage();
    useProjectStore.getState().resetProject();

    const customBit: ToolBit = {
      id: 'custom-bowl-bit',
      name: '19mm Bowl & Tray Bit',
      type: 'endmill',
      diameterMm: 19,
      stepdownMm: 1.25,
      stepoverRatio: 0.45,
      feedRateMmMin: 1800,
      plungeRateMmMin: 400,
      spindleRpm: 16000,
    };
    useProjectStore.getState().updateTool({ stepdownMm: 0.6 });
    useProjectStore.getState().upsertTool(customBit);

    const exported = useProjectStore.getState().exportToolLibraryJson();
    expect(exported).toContain('"format": "open-carve-forge-tools"');
    expect(serializeToolLibraryToJson(DEFAULT_TOOLS)).toContain('"vbit-60"');
    useProjectStore.getState().resetAllDefaultTools();
    expect(useProjectStore.getState().defaultTools[0].stepdownMm).toBe(2.0);

    const imported = useProjectStore.getState().importToolLibraryJson(exported);
    expect(imported.find((t) => t.id === 'vbit-60')!.stepdownMm).toBe(0.6);
    expect(imported.some((t) => t.id === 'custom-bowl-bit')).toBe(true);
    expect(isBuiltinToolId('vbit-60')).toBe(true);
    expect(isBuiltinToolId('custom-bowl-bit')).toBe(false);

    // Rejects prototype-pollution keys and clamps extreme/invalid values
    const pollutedJson = JSON.stringify({
      format: 'open-carve-forge-tools',
      version: 1,
      tools: [
        JSON.parse(
          '{"__proto__":{"polluted":true},"id":"vbit-60","name":"60° V-Bit","type":"vbit","diameterMm":12.7,"angleDeg":60,"tipDiameterMm":0.1,"stepdownMm":999,"stepoverRatio":5,"feedRateMmMin":1200,"plungeRateMmMin":400,"spindleRpm":16000}'
        ),
      ],
    });
    const safeTools = parseToolLibraryFromJson(pollutedJson);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(safeTools.find((t) => t.id === 'vbit-60')!.stepdownMm).toBe(100);
    expect(safeTools.find((t) => t.id === 'vbit-60')!.stepoverRatio).toBe(1);

    // Rejects malformed / oversized / wrong-format payloads cleanly
    expect(() => parseToolLibraryFromJson('')).toThrow(/empty/i);
    expect(() => parseToolLibraryFromJson('{bad')).toThrow(/Invalid JSON/i);
    expect(() =>
      parseToolLibraryFromJson(JSON.stringify({ format: 'wrong-format', tools: [] }))
    ).toThrow(/Unsupported tool library format/i);
    expect(() =>
      parseToolLibraryFromJson(' '.repeat(MAX_TOOL_LIBRARY_JSON_BYTES + 10))
    ).toThrow(/empty|exceeds maximum/i);
    expect(() =>
      parseToolLibraryFromJson(
        JSON.stringify({
          format: 'open-carve-forge-tools',
          version: 1,
          tools: Array.from({ length: MAX_USER_TOOLS + 1 }, (_, i) => ({
            ...DEFAULT_TOOLS[0],
            id: `tool-${i}`,
          })),
        })
      )
    ).toThrow(/exceeding the maximum allowed limit/i);

    // Rejects .ocf projects that embed more than MAX_USER_TOOLS presets
    const oversizedProject = useProjectStore.getState().getProjectSnapshot();
    const oversizedJson = JSON.stringify({
      format: 'open-carve-forge-project',
      version: 1,
      ...oversizedProject,
      tools: Array.from({ length: MAX_USER_TOOLS + 1 }, (_, i) => ({
        ...DEFAULT_TOOLS[0],
        id: `ocf-tool-${i}`,
      })),
    });
    expect(() => parseProjectFromJson(oversizedJson)).toThrow(/tool count.*exceeds maximum/i);

    expect(sanitizeToolBit({ id: '__proto__', type: 'vbit', diameterMm: 6 })).toBeNull();
    expect(restoreToolsFromStorage('corrupt-json')).toHaveLength(DEFAULT_TOOLS.length);
  });
});
