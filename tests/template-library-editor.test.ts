import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import {
  BUILTIN_TEMPLATES,
  buildTemplateFilename,
  cloneTemplate,
  createBlankTemplate,
  createTemplateFromOperations,
  isBuiltinTemplateId,
  MAX_TEMPLATE_JSON_BYTES,
  parseTemplateFromJson,
  restoreTemplatesFromStorage,
  serializeTemplateToJson,
} from '../src/cam/templates';
import { OperationStep } from '../src/cam/types';
import { useProjectStore } from '../src/store/projectStore';

describe('Multi-Op Template Library Editor & Security Validation (#3)', () => {
  const vbit60 = DEFAULT_TOOLS.find((t) => t.id === 'vbit-60')!;
  const quarterEndmill = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35')!;

  it('creates, clones, and serializes custom templates cleanly with sanitized filenames', () => {
    const blank = createBlankTemplate(DEFAULT_TOOLS);
    expect(isBuiltinTemplateId(blank.id)).toBe(false);
    expect(blank.steps).toHaveLength(1);

    const copy = cloneTemplate(BUILTIN_TEMPLATES[0], 'Walnut Sign / Batch #1..');
    expect(isBuiltinTemplateId(copy.id)).toBe(false);
    expect(copy.id).not.toBe(BUILTIN_TEMPLATES[0].id);
    expect(copy.steps).toHaveLength(BUILTIN_TEMPLATES[0].steps.length);

    // Filename sanitization strips slashes, traversal dots, and special characters
    const fname = buildTemplateFilename(copy);
    expect(fname).toBe('walnut-sign-batch-1.ocf-template.json');
    expect(fname).not.toContain('/');
    expect(fname).not.toContain('..');

    const json = serializeTemplateToJson(copy);
    const roundTripped = parseTemplateFromJson(json);
    expect(roundTripped.name).toBe(copy.name);
    expect(roundTripped.steps.map((s) => s.mode)).toEqual(copy.steps.map((s) => s.mode));
  });

  it('captures reusable templates from an active operation stack without project-specific contour/tab IDs', () => {
    const activeOps: OperationStep[] = [
      {
        id: 'op-1',
        name: 'V-Carve Logo',
        enabled: true,
        mode: 'vcarve',
        tool: { ...vbit60 },
        clearanceTool: { ...quarterEndmill },
        cleanupDirection: 'crosshatch',
        maxCutDepthMm: 3.5,
        contourIds: ['glyph-1', 'glyph-2'],
        layerIds: ['layer-text'],
      },
      {
        id: 'op-2',
        name: 'Outer Cutout',
        enabled: true,
        mode: 'profile',
        tool: { ...quarterEndmill },
        maxCutDepthMm: 12.0,
        profileTabs: {
          tabWidthMm: 8.0,
          tabHeightMm: 2.5,
          tabCount: 4,
          manualTabs: [{ id: 'tab-1', x: 10, y: 20 }],
        },
      },
    ];

    const captured = createTemplateFromOperations(
      'Sign Batch Template',
      'V-carve with crosshatch cleanup + tabbed cutout',
      activeOps
    );

    expect(captured.steps).toHaveLength(2);
    expect(captured.steps[0].contourIds).toBeUndefined();
    expect(captured.steps[0].layerIds).toBeUndefined();
    expect(captured.steps[0].clearanceTool?.id).toBe(quarterEndmill.id);
    expect(captured.steps[0].cleanupDirection).toBe('crosshatch');
    expect(captured.steps[1].profileTabs?.tabWidthMm).toBe(8.0);
    expect(captured.steps[1].profileTabs?.manualTabs).toBeUndefined();
  });

  it('rejects malformed, out-of-range, non-finite, and prototype-polluting template JSON', () => {
    // Unknown OperationMode
    expect(() =>
      parseTemplateFromJson(
        JSON.stringify({
          id: 'bad-mode',
          name: 'Bad Mode',
          steps: [{ id: 's1', name: 'S1', mode: 'laser_etch', tool: vbit60 }],
        })
      )
    ).toThrow(/OperationMode/);

    // Non-finite / negative cutting depth or feed rate
    expect(() =>
      parseTemplateFromJson(
        JSON.stringify({
          id: 'bad-feed',
          name: 'Bad Feed',
          steps: [
            {
              id: 's1',
              name: 'S1',
              mode: 'vcarve',
              maxCutDepthMm: -5,
              tool: vbit60,
            },
          ],
        })
      )
    ).toThrow(/maxCutDepthMm/);

    expect(() =>
      parseTemplateFromJson(
        JSON.stringify({
          id: 'bad-tool',
          name: 'Bad Tool',
          steps: [
            {
              id: 's1',
              name: 'S1',
              mode: 'pocket',
              tool: { ...quarterEndmill, feedRateMmMin: 0 },
            },
          ],
        })
      )
    ).toThrow(/feedRateMmMin/);

    // Empty steps array
    expect(() =>
      parseTemplateFromJson(JSON.stringify({ id: 'empty', name: 'Empty', steps: [] }))
    ).toThrow(/non-empty/);

    // Prototype pollution payload must never pollute Object.prototype or leak extra keys
    const pollutedJson = `{
      "id": "safe-check",
      "name": "Safe Check",
      "__proto__": { "polluted": true },
      "constructor": { "prototype": { "polluted": true } },
      "steps": [{
        "id": "s1",
        "name": "V-Carve",
        "mode": "vcarve",
        "maxCutDepthMm": 3.0,
        "extraUntrusted": "drop-me",
        "__proto__": { "stepPolluted": true },
        "tool": {
          "__proto__": { "toolPolluted": true },
          "id": "${vbit60.id}",
          "name": "${vbit60.name}",
          "type": "${vbit60.type}",
          "diameterMm": ${vbit60.diameterMm},
          "angleDeg": ${vbit60.angleDeg},
          "tipDiameterMm": ${vbit60.tipDiameterMm},
          "stepdownMm": ${vbit60.stepdownMm},
          "stepoverRatio": ${vbit60.stepoverRatio},
          "feedRateMmMin": ${vbit60.feedRateMmMin},
          "plungeRateMmMin": ${vbit60.plungeRateMmMin},
          "spindleRpm": ${vbit60.spindleRpm}
        }
      }]
    }`;
    const parsed = parseTemplateFromJson(pollutedJson);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).stepPolluted).toBeUndefined();
    expect(({} as Record<string, unknown>).toolPolluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed.steps[0], '__proto__')).toBe(false);
    expect((parsed.steps[0] as unknown as Record<string, unknown>).extraUntrusted).toBeUndefined();

    // Corrupted JSON syntax, blank strings, non-objects, and oversized payloads fail gracefully
    expect(() => parseTemplateFromJson('')).toThrow(/empty/);
    expect(() => parseTemplateFromJson('{not valid json')).toThrow(/could not parse JSON/);
    expect(() => parseTemplateFromJson('[]')).toThrow(/expected an object/);
    expect(() => parseTemplateFromJson('null')).toThrow(/expected an object/);
    expect(() => parseTemplateFromJson('x'.repeat(MAX_TEMPLATE_JSON_BYTES + 1))).toThrow(
      /maximum allowed size/
    );
  });

  it('restores all built-in templates cleanly even when older storage omits defaults or contains corrupted entries', () => {
    // 1. Corrupted / non-JSON / non-array storage falls back safely to all built-ins
    expect(restoreTemplatesFromStorage(null).map((t) => t.id)).toEqual(
      BUILTIN_TEMPLATES.map((b) => b.id)
    );
    expect(restoreTemplatesFromStorage('{broken-json').map((t) => t.id)).toEqual(
      BUILTIN_TEMPLATES.map((b) => b.id)
    );
    expect(restoreTemplatesFromStorage('"not-an-array"').map((t) => t.id)).toEqual(
      BUILTIN_TEMPLATES.map((b) => b.id)
    );

    // 2. Older storage containing only a custom template + one corrupted entry + a stale built-in copy
    const customValid = createBlankTemplate(DEFAULT_TOOLS);
    customValid.name = 'Legacy Shop Template';
    const mixedRaw = JSON.stringify([
      { id: BUILTIN_TEMPLATES[0].id, name: 'Stale Corrupted Builtin', steps: [] },
      customValid,
      { id: 'broken-entry', name: 'Broken', steps: [{ mode: 'bogus', tool: null }] },
    ]);

    const restored = restoreTemplatesFromStorage(mixedRaw);
    // Every built-in template is preserved fresh from BUILTIN_TEMPLATES + valid custom entry kept
    expect(restored.map((t) => t.id)).toEqual([
      ...BUILTIN_TEMPLATES.map((b) => b.id),
      customValid.id,
    ]);
    expect(restored[0].name).toBe(BUILTIN_TEMPLATES[0].name);
    expect(restored[restored.length - 1].name).toBe('Legacy Shop Template');
  });

  it('wires saveTemplate, importTemplateJson, exportTemplateJson, applyTemplate, and deleteTemplate cleanly in projectStore', () => {
    const store = useProjectStore.getState();
    store.resetProject();

    const initialCount = useProjectStore.getState().templates.length;
    const custom = createBlankTemplate(useProjectStore.getState().tools);
    custom.name = 'Custom Sign Workflow';
    custom.steps.push({
      id: 'step-2',
      name: 'Profile Cutout',
      enabled: true,
      mode: 'profile',
      tool: { ...quarterEndmill },
      maxCutDepthMm: 6.0,
      profileTabs: { tabWidthMm: 8.0, tabHeightMm: 2.0, tabCount: 4 },
    });

    // Save new custom template
    useProjectStore.getState().saveTemplate(custom);
    expect(useProjectStore.getState().templates.length).toBe(initialCount + 1);

    // Update in-place preserves list length and updates step order
    const updated = {
      ...custom,
      name: 'Custom Sign Workflow v2',
      steps: [custom.steps[1], custom.steps[0]],
    };
    useProjectStore.getState().saveTemplate(updated);
    expect(useProjectStore.getState().templates.length).toBe(initialCount + 1);

    // Export and re-import (even if colliding with a built-in ID, remaps safely to a custom copy)
    const exported = useProjectStore.getState().exportTemplateJson(updated.id);
    expect(exported).not.toBeNull();
    const builtinClonePayload = JSON.stringify({
      ...JSON.parse(exported!),
      id: BUILTIN_TEMPLATES[0].id,
      name: 'Imported Copy',
    });
    const imported = useProjectStore.getState().importTemplateJson(builtinClonePayload);
    expect(imported.id).not.toBe(BUILTIN_TEMPLATES[0].id);
    expect(imported.name).toBe('Imported Copy');

    // Apply custom template to active job
    useProjectStore.getState().applyTemplate(updated.id);
    expect(useProjectStore.getState().activeTemplateId).toBe(updated.id);
    expect(useProjectStore.getState().job.operations?.map((o) => o.mode)).toEqual([
      'profile',
      'vcarve',
    ]);

    // Deleting built-in template is safely ignored
    const countBeforeBuiltinDelete = useProjectStore.getState().templates.length;
    useProjectStore.getState().deleteTemplate(BUILTIN_TEMPLATES[0].id);
    expect(useProjectStore.getState().templates.length).toBe(countBeforeBuiltinDelete);

    // Deleting custom templates cleans up state & activeTemplateId
    useProjectStore.getState().deleteTemplate(updated.id);
    expect(useProjectStore.getState().activeTemplateId).toBeNull();
    expect(useProjectStore.getState().job.operations).toBeUndefined();
    useProjectStore.getState().deleteTemplate(imported.id);
    expect(useProjectStore.getState().templates.length).toBe(initialCount);

    useProjectStore.getState().resetProject();
  });
});
