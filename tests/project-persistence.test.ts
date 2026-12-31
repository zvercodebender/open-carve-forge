import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import {
  buildProjectFilename,
  decodeBytesBase64,
  decodeFloat32ArrayBase64,
  encodeBytesBase64,
  encodeFloat32ArrayBase64,
  MAX_PROJECT_CONTOURS,
  MAX_PROJECT_HEIGHTMAP_DIMENSION,
  MAX_PROJECT_TOTAL_VERTICES,
  parseProjectFromJson,
  parseProjectFromObject,
  PROJECT_FILE_EXTENSION,
  PROJECT_FILE_FORMAT,
  PROJECT_FILE_VERSION,
  ProjectSnapshot,
  serializeProjectToJson,
  serializeProjectToObject,
} from '../src/cam/project';
import {
  applyProjectNameToStepFilename,
  buildSingleNcFilename,
  buildStepFilename,
  BUILTIN_TEMPLATES,
} from '../src/cam/templates';
import { HeightmapGrid, ToolBit } from '../src/cam/types';
import {
  clearProjectFromIndexedDb,
  isIndexedDbAvailable,
  loadProjectFromIndexedDb,
  saveProjectToIndexedDb,
} from '../src/store/indexedDb';
import { useProjectStore } from '../src/store/projectStore';
import {
  MAX_STL_TRIANGLES,
  validateStlBufferBounds,
} from '../src/components/StlHeightmapLoader';
import {
  sanitizeDownloadFilename,
  SaveFilePickerOptions,
  saveMultipleTextFilesWithDialog,
  saveTextFileWithDialog,
  ShowDirectoryPickerFn,
  ShowSaveFilePickerFn,
} from '../src/utils/fileDialog';

function buildRichSnapshot(): ProjectSnapshot {
  const heightData = new Float32Array([
    0,
    1000 / 65535,
    1001 / 65535,
    0.5,
    0.75,
    1.0,
  ]);
  const heightmap: HeightmapGrid = {
    width: 3,
    height: 2,
    pixelSizeMm: 0.5,
    minZMm: -6.5,
    maxZMm: 0,
    data: heightData,
  };

  const customTool: ToolBit = {
    id: 'custom-vbit-45',
    name: '45° Custom Sign V-Bit',
    type: 'vbit',
    diameterMm: 12.7,
    angleDeg: 45,
    tipDiameterMm: 0.15,
    stepdownMm: 1.8,
    stepoverRatio: 0.12,
    feedRateMmMin: 1100,
    plungeRateMmMin: 350,
    spindleRpm: 17000,
  };

  return {
    name: 'Walnut Cutting Board Inlay',
    savedAt: '2026-12-24T12:00:00.000Z',
    job: {
      stockWidthMm: 220,
      stockHeightMm: 160,
      stockThicknessMm: 22,
      safeZMm: 6,
      maxCutDepthMm: 5.5,
      origin: 'bottom_left',
      tool: customTool,
      mode: 'inlay_female_pocket',
      inlay: {
        inlayDepthMm: 4.2,
        glueGapMm: 0.6,
        topAirGapMm: 1.2,
        mirrorAxis: 'x',
      },
      profileTabs: {
        tabWidthMm: 9,
        tabHeightMm: 2.5,
        tabCount: 2,
        manualTabs: [
          { id: 'tab-1', contourId: 'outer-frame', x: 110, y: 10, widthMm: 9, heightMm: 2.5 },
        ],
      },
      relief: {
        strategy: 'raster_y',
        includeRoughing: true,
        roughingAllowanceMm: 0.4,
        roughingTool: DEFAULT_TOOLS[2],
      },
      arcFitting: { enabled: true, toleranceMm: 0.025 },
      helicalEntry: true,
      multiToolOutputMode: 'separate',
      layers: [
        { id: 'layer-art', name: 'Inlay Art', visible: true, locked: false, color: '#38bdf8' },
        { id: 'layer-cut', name: 'Cutout', visible: false, locked: true, color: '#f59e0b' },
      ],
      contours: [
        {
          id: 'crest-1',
          name: 'Crest',
          layerId: 'layer-art',
          closed: true,
          points: [
            { x: 60, y: 60 },
            { x: 140, y: 60 },
            { x: 140, y: 120 },
            { x: 60, y: 120 },
          ],
        },
        {
          id: 'outer-frame',
          name: 'Frame',
          layerId: 'layer-cut',
          closed: true,
          points: [
            { x: 10, y: 10 },
            { x: 210, y: 10 },
            { x: 210, y: 150 },
            { x: 10, y: 150 },
          ],
        },
      ],
      operations: [
        {
          id: 'op-vcarve',
          name: 'V-Carve Crest',
          enabled: true,
          mode: 'vcarve',
          tool: customTool,
          maxCutDepthMm: 4.5,
          contourIds: ['crest-1'],
        },
      ],
      heightmap,
    },
    tools: [...DEFAULT_TOOLS, customTool],
    templates: [
      ...BUILTIN_TEMPLATES,
      {
        id: 'tpl-custom-sign',
        name: 'Custom Walnut Sign',
        description: 'User saved multi-op template',
        steps: [
          {
            id: 'step-1',
            name: 'V-Carve',
            enabled: true,
            mode: 'vcarve',
            tool: customTool,
            maxCutDepthMm: 4,
          },
        ],
      },
    ],
    activeTemplateId: 'tpl-custom-sign',
    displayUnit: 'in',
    textParams: {
      text: 'WALNUT\nBOARD',
      fontHeightMm: 18,
      lineSpacingRatio: 1.4,
      charSpacingMm: 0.8,
      align: 'center',
      arcRadiusMm: 90,
      arcPlacement: 'top',
      rotationDeg: 5,
      borderShape: 'box',
      borderMarginMm: 8,
      curveToleranceMm: 0.05,
    },
    fontFamily: 'Custom Serif',
    selectedContourIds: ['crest-1'],
  };
}

describe('Pure-TS Base64 & Float32Array Heightmap Serialization', () => {
  it('round-trips arbitrary byte lengths (0, 1, 2, 3, 257 bytes)', () => {
    for (const len of [0, 1, 2, 3, 4, 17, 257]) {
      const src = new Uint8Array(len);
      for (let i = 0; i < len; i++) src[i] = (i * 73 + 19) & 0xff;
      const b64 = encodeBytesBase64(src);
      const dst = decodeBytesBase64(b64);
      expect(Array.from(dst)).toEqual(Array.from(src));
    }
  });

  it('losslessly preserves IEEE-754 Float32Array 16-bit heightmap precision', () => {
    const samples = new Float32Array([
      0,
      1 / 65535,
      1000 / 65535,
      1001 / 65535,
      0.5,
      65534 / 65535,
      1.0,
      -0.25,
    ]);
    const b64 = encodeFloat32ArrayBase64(samples);
    const decoded = decodeFloat32ArrayBase64(b64, samples.length);
    expect(decoded.length).toBe(samples.length);
    for (let i = 0; i < samples.length; i++) {
      expect(decoded[i]).toBe(samples[i]);
    }
    // Adjacent 16-bit steps remain strictly distinct
    expect(decoded[3]).toBeGreaterThan(decoded[2]);
  });
});

describe('.ocf Project Serialization & Validation', () => {
  it('round-trips complete project snapshots including heightmaps, layers, custom tools, and settings', () => {
    const original = buildRichSnapshot();
    const json = serializeProjectToJson(original);
    const parsedObj = JSON.parse(json) as Record<string, unknown>;

    expect(parsedObj.format).toBe(PROJECT_FILE_FORMAT);
    expect(parsedObj.version).toBe(PROJECT_FILE_VERSION);

    const restored = parseProjectFromJson(json);

    expect(restored.name).toBe('Walnut Cutting Board Inlay');
    expect(restored.displayUnit).toBe('in');
    expect(restored.fontFamily).toBe('Custom Serif');
    expect(restored.textParams.text).toBe('WALNUT\nBOARD');
    expect(restored.textParams.arcRadiusMm).toBe(90);
    expect(restored.activeTemplateId).toBe('tpl-custom-sign');
    expect(restored.selectedContourIds).toEqual(['crest-1']);

    // Custom tools & templates preserved
    expect(restored.tools.some((t) => t.id === 'custom-vbit-45')).toBe(true);
    expect(restored.templates.some((t) => t.id === 'tpl-custom-sign')).toBe(true);

    // Layers, visibility/lock, contours, operations, manual tabs preserved
    expect(restored.job.contours).toHaveLength(2);
    expect(restored.job.layers).toHaveLength(2);
    expect(restored.job.layers?.[1]).toMatchObject({
      id: 'layer-cut',
      visible: false,
      locked: true,
    });
    expect(restored.job.operations?.[0]?.contourIds).toEqual(['crest-1']);
    expect(restored.job.profileTabs?.manualTabs?.[0]?.id).toBe('tab-1');
    expect(restored.job.origin).toBe('bottom_left');
    expect(restored.job.multiToolOutputMode).toBe('separate');
    expect(restored.job.arcFitting?.enabled).toBe(true);
    expect(restored.job.helicalEntry).toBe(true);

    // Float32Array heightmap restored losslessly
    expect(restored.job.heightmap).toBeDefined();
    expect(restored.job.heightmap!.data).toBeInstanceOf(Float32Array);
    expect(restored.job.heightmap!.width).toBe(3);
    expect(restored.job.heightmap!.height).toBe(2);
    expect(restored.job.heightmap!.minZMm).toBe(-6.5);
    expect(Array.from(restored.job.heightmap!.data)).toEqual(
      Array.from(original.job.heightmap!.data)
    );
  });

  it('hydrates IndexedDB structured-cloned records containing raw Float32Array heightmaps', () => {
    const original = buildRichSnapshot();
    const hydrated = parseProjectFromObject({
      ...original,
      format: PROJECT_FILE_FORMAT,
      version: PROJECT_FILE_VERSION,
    });
    expect(hydrated.job.heightmap?.data).toBeInstanceOf(Float32Array);
    expect(Array.from(hydrated.job.heightmap!.data)).toEqual(
      Array.from(original.job.heightmap!.data)
    );
  });

  it('rejects invalid project formats, versions, stock bounds, and corrupted heightmap payloads', () => {
    const validObj = serializeProjectToObject(buildRichSnapshot());

    expect(() => parseProjectFromJson('{bad json')).toThrow();
    expect(() =>
      parseProjectFromObject({ ...validObj, format: 'unknown-format' })
    ).toThrow(/Unsupported project format/);
    expect(() => parseProjectFromObject({ ...validObj, version: 99 })).toThrow(
      /Unsupported project schema version/
    );
    expect(() =>
      parseProjectFromObject({
        ...validObj,
        job: { ...validObj.job, stockWidthMm: -10 },
      })
    ).toThrow(/positive numbers/);
    expect(() =>
      parseProjectFromObject({
        ...validObj,
        job: { ...validObj.job, mode: 'laser_etch' },
      })
    ).toThrow(/unsupported operation mode/);
    expect(() =>
      parseProjectFromObject({
        ...validObj,
        job: {
          ...validObj.job,
          heightmap: { ...validObj.job.heightmap!, dataBase64: 'AAAA' },
        },
      })
    ).toThrow(/Heightmap byte length mismatch/);
  });

  it('generates clean .ocf filenames', () => {
    expect(PROJECT_FILE_EXTENSION).toBe('.ocf');
    expect(buildProjectFilename('Walnut Cutting Board #1!')).toBe(
      'walnut-cutting-board-1.ocf'
    );
    expect(buildProjectFilename('   ')).toBe('open-carve-forge-project.ocf');
  });

  it('inserts custom project name between numeric step prefix and rest of exported .nc filenames', () => {
    const step = {
      id: 'two-bit-clearance',
      name: 'Flat Clearance Roughing',
      mode: 'vcarve' as const,
      tool: DEFAULT_TOOLS[3], // endmill-1.5875
    };

    // With custom project name
    expect(buildStepFilename(0, step, 'Santa Ridding Over Houses v3')).toBe(
      '01-santa-ridding-over-houses-v3-flat-clearance-roughing-endmill-1-5875.nc'
    );
    expect(
      applyProjectNameToStepFilename(
        '02-v-bit-carve-cleanup-vbit-30.nc',
        'Santa Ridding Over Houses v3'
      )
    ).toBe('02-santa-ridding-over-houses-v3-v-bit-carve-cleanup-vbit-30.nc');
    // Idempotent if already inserted
    expect(
      applyProjectNameToStepFilename(
        '02-santa-ridding-over-houses-v3-v-bit-carve-cleanup-vbit-30.nc',
        'Santa Ridding Over Houses v3'
      )
    ).toBe('02-santa-ridding-over-houses-v3-v-bit-carve-cleanup-vbit-30.nc');

    // Without custom project name (blank or default "Untitled Project")
    expect(buildStepFilename(0, step, '')).toBe(
      '01-flat-clearance-roughing-endmill-1-5875.nc'
    );
    expect(buildStepFilename(0, step, 'Untitled Project')).toBe(
      '01-flat-clearance-roughing-endmill-1-5875.nc'
    );
    expect(
      applyProjectNameToStepFilename('01-flat-clearance-roughing-endmill-1-5875.nc', 'Untitled Project')
    ).toBe('01-flat-clearance-roughing-endmill-1-5875.nc');

    // Single / combined .nc filename
    expect(buildSingleNcFilename('vcarve', 'Santa Ridding Over Houses v3')).toBe(
      'santa-ridding-over-houses-v3-vcarve.nc'
    );
    expect(buildSingleNcFilename('vcarve', 'Untitled Project')).toBe(
      'open-carve-forge-vcarve.nc'
    );
  });

  it('hydrates legacy .ocf files and IndexedDB snapshots omitting newer optional fields without prototype pollution', () => {
    // Minimal v0.x-era .ocf JSON payload missing format/version, origin, layers,
    // multiToolOutputMode, postProcessor, cleanupDirection, invertRaised, twoSidedFlip,
    // tiling, templates, and textParams.curveToleranceMm — plus a legacy malformed clearanceTool
    // and duplicate operation step IDs.
    const legacyJson = JSON.stringify({
      name: 'Legacy Sign v0.2',
      job: {
        stockWidthMm: 150,
        stockHeightMm: 100,
        stockThicknessMm: 19,
        safeZMm: 5,
        maxCutDepthMm: 4,
        mode: 'vcarve',
        tool: DEFAULT_TOOLS[0],
        clearanceTool: { id: 'broken', diameterMm: -1 }, // malformed -> stripped safely
        operations: [
          {
            id: 'step-dup',
            name: 'Clearance Pass',
            mode: 'pocket',
            tool: DEFAULT_TOOLS[2],
            maxCutDepthMm: 3,
          },
          {
            id: 'step-dup',
            name: 'V-Carve Detail',
            mode: 'vcarve',
            // omitted tool -> falls back cleanly to job.tool
          },
          {
            id: 'invalid-op',
            mode: 'laser_etch', // unknown mode -> skipped cleanly
          },
        ],
        contours: [
          {
            id: 'c-1',
            closed: true,
            points: [
              { x: 25, y: 25 },
              { x: 125, y: 25 },
              { x: 125, y: 75 },
              { x: 25, y: 75 },
            ],
          },
        ],
        __proto__: { polluted: true },
        unexpectedLegacyProp: 'ignored',
      },
      textParams: {
        text: 'LEGACY',
        fontHeightMm: 14,
      },
    });

    const restored = parseProjectFromJson(legacyJson);
    expect(restored.name).toBe('Legacy Sign v0.2');
    expect(restored.job.origin).toBe('center');
    expect(restored.job.multiToolOutputMode).toBe('combined');
    expect(restored.job.clearanceTool).toBeUndefined();
    expect(restored.job.layers?.length).toBeGreaterThanOrEqual(1);
    expect(restored.templates.length).toBeGreaterThanOrEqual(BUILTIN_TEMPLATES.length);
    expect(restored.textParams.curveToleranceMm).toBe(0.05);
    expect((restored.job as unknown as Record<string, unknown>).unexpectedLegacyProp).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Duplicate operation IDs disambiguated, invalid mode stripped, missing tool defaulted
    expect(restored.job.operations).toHaveLength(2);
    expect(restored.job.operations![0].id).toBe('step-dup');
    expect(restored.job.operations![1].id).toBe('step-dup-2');
    expect(restored.job.operations![1].tool.id).toBe(DEFAULT_TOOLS[0].id);

    // IndexedDB-style object hydration (no format/version, raw object) works identically
    const idbRestored = parseProjectFromObject({
      name: 'Legacy IDB Autosave',
      savedAt: '2026-01-01T00:00:00.000Z',
      job: {
        stockWidthMm: 100,
        stockHeightMm: 100,
        stockThicknessMm: 19,
        safeZMm: 5,
        maxCutDepthMm: 3,
        mode: 'pocket',
        tool: DEFAULT_TOOLS[2],
        contours: restored.job.contours,
      },
    });
    expect(idbRestored.job.multiToolOutputMode).toBe('combined');
    expect(idbRestored.job.origin).toBe('center');

    // Hydrating into Zustand store & computing G-code produces valid GRBL output
    useProjectStore.getState().loadProjectSnapshot(restored);
    const res = computeJob(useProjectStore.getState().job);
    expect(res.gcode).toContain('G21');
    expect(res.gcode).toContain('M0');
    expect(res.stepFiles).toHaveLength(2);
    useProjectStore.getState().resetProject();
  });
});

describe('Native Save File Dialog Helper (.ocf & .nc)', () => {
  it('opens showSaveFilePicker with .ocf filter and writes JSON content', async () => {
    const written: Array<string | Blob> = [];
    let closed = false;
    let capturedOptions: SaveFilePickerOptions | undefined;

    const mockPicker: ShowSaveFilePickerFn = async (options) => {
      capturedOptions = options;
      return {
        name: 'custom-board.ocf',
        createWritable: async () => ({
          write: async (data) => {
            written.push(data);
          },
          close: async () => {
            closed = true;
          },
        }),
      };
    };

    const g = globalThis as unknown as { showSaveFilePicker?: ShowSaveFilePickerFn };
    const prev = g.showSaveFilePicker;
    g.showSaveFilePicker = mockPicker;
    try {
      const result = await saveTextFileWithDialog({
        suggestedName: 'walnut-board.ocf',
        content: '{"format":"open-carve-forge-project"}',
        mimeType: 'application/json',
        description: 'OpenCarveForge Project (.ocf)',
        extensions: ['.ocf'],
      });
      expect(result).toEqual({
        status: 'saved',
        filename: 'custom-board.ocf',
        usedNativeDialog: true,
      });
      expect(capturedOptions?.suggestedName).toBe('walnut-board.ocf');
      expect(capturedOptions?.types?.[0]?.accept).toEqual({
        'application/json': ['.ocf'],
      });
      expect(written).toEqual(['{"format":"open-carve-forge-project"}']);
      expect(closed).toBe(true);
    } finally {
      g.showSaveFilePicker = prev;
    }
  });

  it('returns cancelled cleanly when the user dismisses the native Save dialog', async () => {
    const mockPicker: ShowSaveFilePickerFn = async () => {
      const err = new Error('The user aborted a request.');
      err.name = 'AbortError';
      throw err;
    };

    const g = globalThis as unknown as { showSaveFilePicker?: ShowSaveFilePickerFn };
    const prev = g.showSaveFilePicker;
    g.showSaveFilePicker = mockPicker;
    try {
      const result = await saveTextFileWithDialog({
        suggestedName: 'walnut-board.ocf',
        content: '{}',
        mimeType: 'application/json',
        description: 'OpenCarveForge Project (.ocf)',
        extensions: ['.ocf'],
      });
      expect(result).toEqual({
        status: 'cancelled',
        filename: 'walnut-board.ocf',
        usedNativeDialog: true,
      });
    } finally {
      g.showSaveFilePicker = prev;
    }
  });

  it('saves multiple separate .nc files into a user-chosen folder via showDirectoryPicker', async () => {
    const savedFiles = new Map<string, string>();
    const mockDirPicker: ShowDirectoryPickerFn = async () => ({
      name: 'gcode-output',
      getFileHandle: async (name) => ({
        name,
        createWritable: async () => ({
          write: async (data) => {
            savedFiles.set(name, String(data));
          },
          close: async () => {},
        }),
      }),
    });

    const g = globalThis as unknown as { showDirectoryPicker?: ShowDirectoryPickerFn };
    const prev = g.showDirectoryPicker;
    g.showDirectoryPicker = mockDirPicker;
    try {
      const result = await saveMultipleTextFilesWithDialog({
        files: [
          { filename: '01-rough-endmill.nc', content: 'G21\nM2\n' },
          { filename: '02-vcarve-vbit.nc', content: 'G21\nM5\nM2\n' },
        ],
        mimeType: 'text/plain',
        description: 'GRBL G-Code (.nc)',
        extensions: ['.nc'],
      });
      expect(result).toEqual({
        status: 'saved',
        savedCount: 2,
        directoryName: 'gcode-output',
        usedNativeDialog: true,
      });
      expect(savedFiles.get('01-rough-endmill.nc')).toBe('G21\nM2\n');
      expect(savedFiles.get('02-vcarve-vbit.nc')).toBe('G21\nM5\nM2\n');
    } finally {
      g.showDirectoryPicker = prev;
    }
  });

  it('returns cancelled cleanly when the user dismisses the native folder picker for .nc export', async () => {
    const mockDirPicker: ShowDirectoryPickerFn = async () => {
      const err = new Error('User cancelled');
      err.name = 'AbortError';
      throw err;
    };

    const g = globalThis as unknown as { showDirectoryPicker?: ShowDirectoryPickerFn };
    const prev = g.showDirectoryPicker;
    g.showDirectoryPicker = mockDirPicker;
    try {
      const result = await saveMultipleTextFilesWithDialog({
        files: [
          { filename: '01-step.nc', content: 'G21\nM2\n' },
          { filename: '02-step.nc', content: 'G21\nM2\n' },
        ],
        mimeType: 'text/plain',
        description: 'GRBL G-Code (.nc)',
        extensions: ['.nc'],
      });
      expect(result).toEqual({
        status: 'cancelled',
        savedCount: 0,
        usedNativeDialog: true,
      });
    } finally {
      g.showDirectoryPicker = prev;
    }
  });
});

describe('Store Persistence, Custom Tool Library & GRBL Safety After Restore', () => {
  it('saves/deletes custom tools and exports/imports .ocf JSON via Zustand store', () => {
    useProjectStore.getState().resetProject();

    const customBit: ToolBit = {
      id: 'custom-em-3.175',
      name: '1/8" Downcut End Mill',
      type: 'endmill',
      diameterMm: 3.175,
      stepdownMm: 1.5,
      stepoverRatio: 0.4,
      feedRateMmMin: 1400,
      plungeRateMmMin: 400,
      spindleRpm: 16000,
    };

    useProjectStore.getState().setProjectName('Shop Sign Project');
    useProjectStore.getState().setDisplayUnit('in');
    useProjectStore.getState().upsertTool(customBit);

    expect(useProjectStore.getState().tools.some((t) => t.id === 'custom-em-3.175')).toBe(
      true
    );
    expect(useProjectStore.getState().job.tool.id).toBe('custom-em-3.175');

    const exportedJson = useProjectStore.getState().exportProjectJson();

    // Reset clears custom state
    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().projectName).toBe('Untitled Project');
    expect(useProjectStore.getState().displayUnit).toBe('mm');
    expect(useProjectStore.getState().tools.some((t) => t.id === 'custom-em-3.175')).toBe(
      false
    );

    // Import restores custom tool, project name, unit, and generates GRBL-safe G-code
    useProjectStore.getState().importProjectJson(exportedJson);
    const restored = useProjectStore.getState();
    expect(restored.projectName).toBe('Shop Sign Project');
    expect(restored.displayUnit).toBe('in');
    expect(restored.job.tool.id).toBe('custom-em-3.175');

    const result = computeJob(restored.job);
    expect(result.gcode).toContain('G21');
    expect(result.gcode).toContain('G90');
    expect(result.gcode).toContain('G17');
    expect(result.gcode).toContain('M5');
    expect(result.segments.length).toBeGreaterThan(0);

    // Deleting the custom tool switches active job.tool cleanly to a remaining tool
    useProjectStore.getState().deleteTool('custom-em-3.175');
    expect(useProjectStore.getState().tools.some((t) => t.id === 'custom-em-3.175')).toBe(
      false
    );
    expect(useProjectStore.getState().job.tool.id).not.toBe('custom-em-3.175');

    // Leave store clean
    useProjectStore.getState().resetProject();
  });

  it('gracefully degrades IndexedDB helpers in pure Node.js environments', async () => {
    expect(isIndexedDbAvailable()).toBe(false);
    expect(await saveProjectToIndexedDb(buildRichSnapshot())).toBe(false);
    expect(await loadProjectFromIndexedDb()).toBeNull();
    await expect(clearProjectFromIndexedDb()).resolves.toBeUndefined();
  });

  it('sanitizes poisoned .ocf templates/layers and rejects oversized heightmap/contour payloads', () => {
    const validObj = serializeProjectToObject(buildRichSnapshot());

    // 1. Poisoned embedded templates & layers + prototype-pollution keys
    const poisonedJson = JSON.stringify({
      ...validObj,
      templates: [
        // Invalid step mode -> dropped by strict sanitizeTemplate
        {
          id: 'bad-tpl',
          name: 'Poisoned',
          steps: [{ id: 's1', name: 'Bad', mode: 'plasma', tool: DEFAULT_TOOLS[0] }],
        },
        // Valid template with extra untrusted property -> kept but allowlist-sanitized
        {
          id: 'clean-custom',
          name: 'Safe Custom Template',
          description: 'Clean',
          evilProp: 'must-strip',
          steps: [
            {
              id: 's1',
              name: 'Pocket Step',
              mode: 'pocket',
              tool: DEFAULT_TOOLS[2],
              maxCutDepthMm: 3,
              extraField: 'drop-me',
            },
          ],
        },
      ],
      job: {
        ...validObj.job,
        layers: [
          {
            id: '__proto__',
            name: 'ProtoLayer',
            color: '#ffffff',
            visible: true,
            locked: false,
          },
          {
            id: 'layer-safe',
            name: 'Safe Layer',
            color: 'red; background:url(javascript:alert(1))',
            visible: true,
            locked: false,
            injectedProp: 'strip-me',
          },
        ],
      },
    });

    const sanitized = parseProjectFromJson(poisonedJson);
    expect(sanitized.templates).toHaveLength(1);
    expect(sanitized.templates[0].id).toBe('clean-custom');
    expect((sanitized.templates[0] as unknown as Record<string, unknown>).evilProp).toBeUndefined();
    expect(
      (sanitized.templates[0].steps[0] as unknown as Record<string, unknown>).extraField
    ).toBeUndefined();

    const safeLayer = sanitized.job.layers?.find((l) => l.id === 'layer-safe');
    expect(safeLayer).toBeDefined();
    expect(safeLayer!.color).toMatch(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
    expect((safeLayer as unknown as Record<string, unknown>).injectedProp).toBeUndefined();
    expect(sanitized.job.layers?.some((l) => l.id === '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // 2. Non-finite Float32 heightmap samples are scrubbed to 0
    const nanSamples = new Float32Array([0.5, Number.NaN, Number.POSITIVE_INFINITY, 0.25]);
    const scrubbed = parseProjectFromObject({
      ...validObj,
      job: {
        ...validObj.job,
        heightmap: {
          width: 2,
          height: 2,
          pixelSizeMm: 1,
          minZMm: -5,
          maxZMm: 0,
          dataBase64: encodeFloat32ArrayBase64(nanSamples),
        },
      },
    });
    expect(Array.from(scrubbed.job.heightmap!.data)).toEqual([0.5, 0, 0, 0.25]);

    // 3. Oversized heightmap dimensions throw cleanly before allocation
    expect(() =>
      parseProjectFromObject({
        ...validObj,
        job: {
          ...validObj.job,
          heightmap: {
            width: MAX_PROJECT_HEIGHTMAP_DIMENSION + 1,
            height: 4,
            pixelSizeMm: 1,
            minZMm: -5,
            maxZMm: 0,
            dataBase64: '',
          },
        },
      })
    ).toThrow(/exceed maximum allowed/i);

    // 4. Excessive contour count throws cleanly
    const tinyContour = {
      id: 'c',
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
    };
    const tooManyContours = new Array(MAX_PROJECT_CONTOURS + 1).fill(tinyContour);
    expect(() =>
      parseProjectFromObject({
        ...validObj,
        job: { ...validObj.job, contours: tooManyContours },
      })
    ).toThrow(/contour count/i);

    // 5. Excessive total vertex count throws cleanly
    const hugePts = Array.from({ length: MAX_PROJECT_TOTAL_VERTICES + 5 }, (_, idx) => ({
      x: idx * 0.01,
      y: 0,
    }));
    expect(() =>
      parseProjectFromObject({
        ...validObj,
        job: {
          ...validObj.job,
          contours: [{ id: 'huge', closed: false, points: hugePts }],
        },
      })
    ).toThrow(/vertex count/i);
  });

  it('sanitizes download filenames against traversal, control chars, Windows reserved names, and collisions', async () => {
    const trav = sanitizeDownloadFilename('../../etc/passwd.nc');
    expect(trav).not.toContain('/');
    expect(trav).not.toContain('\\');
    expect(trav).not.toContain('..');
    expect(trav.endsWith('.nc')).toBe(true);

    const ctrl = sanitizeDownloadFilename('my\x00bad\nfile:name*?.ocf');
    expect(ctrl).toBe('my-bad-file-name.ocf');

    expect(sanitizeDownloadFilename('CON.nc')).toBe('file-CON.nc');
    expect(sanitizeDownloadFilename('nul.ocf')).toBe('file-nul.ocf');
    expect(sanitizeDownloadFilename('COM1.ocf-template.json')).toBe('file-COM1.ocf-template.json');

    const longName = `${'a'.repeat(200)}.ocf-template.json`;
    const shortened = sanitizeDownloadFilename(longName, 'fallback.ocf-template.json', 64);
    expect(shortened.length).toBeLessThanOrEqual(64);
    expect(shortened.endsWith('.ocf-template.json')).toBe(true);

    expect(sanitizeDownloadFilename('   ...///   ', 'safe.nc')).toBe('safe.nc');

    const writtenNames: string[] = [];
    const origDirPicker = (globalThis as Record<string, unknown>).showDirectoryPicker;
    (globalThis as Record<string, unknown>).showDirectoryPicker = async () => ({
      name: 'out-dir',
      getFileHandle: async (name: string) => {
        writtenNames.push(name);
        return {
          name,
          createWritable: async () => ({
            write: async () => {},
            close: async () => {},
          }),
        };
      },
    });
    try {
      const res = await saveMultipleTextFilesWithDialog({
        files: [
          { filename: 'cut.nc', content: 'G21\nM2\n' },
          { filename: '../cut.nc', content: 'G21\nM2\n' },
          { filename: 'CON.nc', content: 'G21\nM2\n' },
        ],
        mimeType: 'text/plain',
        description: 'GRBL G-Code',
        extensions: ['.nc'],
      });
      expect(res.status).toBe('saved');
      expect(res.savedCount).toBe(3);
      expect(writtenNames).toHaveLength(3);
      expect(new Set(writtenNames).size).toBe(3);
      for (const n of writtenNames) {
        expect(n).not.toContain('/');
        expect(n).not.toContain('..');
      }
      expect(writtenNames).toContain('file-CON.nc');
    } finally {
      (globalThis as Record<string, unknown>).showDirectoryPicker = origDirPicker;
    }
  });

  it('validates STL buffer size and binary triangle count bounds before parsing', () => {
    expect(() => validateStlBufferBounds(new ArrayBuffer(0))).toThrow(/empty/i);

    const validStl = new ArrayBuffer(134);
    new DataView(validStl).setUint32(80, 1, true);
    expect(() => validateStlBufferBounds(validStl)).not.toThrow();

    const oversizedMock = { byteLength: 120 * 1024 * 1024 } as ArrayBuffer;
    expect(() => validateStlBufferBounds(oversizedMock)).toThrow(/exceeds maximum allowed size/i);

    expect(MAX_STL_TRIANGLES).toBe(2_000_000);
  });
});
