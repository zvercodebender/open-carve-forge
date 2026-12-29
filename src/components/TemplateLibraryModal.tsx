import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  FilePlus2,
  Layers,
  Library,
  Play,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ChangeEvent, useEffect, useRef, useState } from 'react';
import {
  buildTemplateFilename,
  cloneTemplate,
  createBlankTemplate,
  createTemplateFromOperations,
  isBuiltinTemplateId,
  MAX_TEMPLATE_JSON_BYTES,
  serializeTemplateToJson,
} from '../cam/templates';
import {
  CleanupPassDirection,
  OperationMode,
  OperationStep,
  ReliefParams,
  ToolBit,
  ToolpathTemplate,
} from '../cam/types';
import { useProjectStore } from '../store/projectStore';
import { pushToast } from '../store/toastStore';
import { saveTextFileWithDialog } from '../utils/fileDialog';
import { displayToMm, mmToDisplay, unitLabel } from '../utils/units';

const MODE_META: Record<OperationMode, { label: string; badgeCls: string }> = {
  vcarve: { label: 'V-Carve', badgeCls: 'bg-sky-900/60 text-sky-300 border-sky-700/60' },
  inlay_female_pocket: {
    label: 'Inlay Female',
    badgeCls: 'bg-indigo-900/60 text-indigo-300 border-indigo-700/60',
  },
  inlay_male_plug: {
    label: 'Inlay Male',
    badgeCls: 'bg-purple-900/60 text-purple-300 border-purple-700/60',
  },
  pocket: {
    label: '2D Pocket',
    badgeCls: 'bg-amber-900/60 text-amber-300 border-amber-700/60',
  },
  profile: {
    label: 'Profile Cutout',
    badgeCls: 'bg-emerald-900/60 text-emerald-300 border-emerald-700/60',
  },
  relief: {
    label: '3D Relief',
    badgeCls: 'bg-rose-900/60 text-rose-300 border-rose-700/60',
  },
};

function defaultToolForMode(mode: OperationMode, tools: ToolBit[]): ToolBit {
  const pick = (id: string) => tools.find((t) => t.id === id) ?? tools[0];
  switch (mode) {
    case 'vcarve':
    case 'inlay_female_pocket':
    case 'inlay_male_plug':
      return { ...pick('vbit-60') };
    case 'relief':
      return { ...pick('tbn-0.5') };
    case 'pocket':
    case 'profile':
    default:
      return { ...pick('endmill-6.35') };
  }
}

function defaultStepLabel(mode: OperationMode): string {
  switch (mode) {
    case 'vcarve':
      return 'V-Carve Detail';
    case 'inlay_female_pocket':
      return 'Inlay Female Pocket';
    case 'inlay_male_plug':
      return 'Inlay Male Plug';
    case 'pocket':
      return '2D Pocket Clearing';
    case 'profile':
      return 'Profile Cutout (Tabs)';
    case 'relief':
      return '3D Relief Carving';
  }
}

function deepCopyTemplate(tpl: ToolpathTemplate): ToolpathTemplate {
  return {
    id: tpl.id,
    name: tpl.name,
    description: tpl.description,
    steps: tpl.steps.map((s) => ({
      ...s,
      tool: { ...s.tool },
      clearanceTool: s.clearanceTool ? { ...s.clearanceTool } : undefined,
      profileTabs: s.profileTabs ? { ...s.profileTabs } : undefined,
      inlay: s.inlay ? { ...s.inlay } : undefined,
      relief: s.relief
        ? {
            ...s.relief,
            roughingTool: s.relief.roughingTool ? { ...s.relief.roughingTool } : undefined,
          }
        : undefined,
      invertRaised: s.invertRaised ? { ...s.invertRaised } : undefined,
    })),
  };
}

export interface TemplateLibraryModalProps {
  open: boolean;
  /** When `'from-stack'`, opens directly into a new draft captured from the active multi-op stack. */
  initialIntent?: 'browse' | 'from-stack';
  onClose: () => void;
}

export function TemplateLibraryModal({
  open,
  initialIntent = 'browse',
  onClose,
}: TemplateLibraryModalProps) {
  const {
    job,
    tools,
    templates,
    activeTemplateId,
    displayUnit,
    applyTemplate,
    saveTemplate,
    deleteTemplate,
    importTemplateJson,
    exportTemplateJson,
  } = useProjectStore();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ToolpathTemplate | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Initialize modal selection whenever opened
  useEffect(() => {
    if (!open) return;
    setStatusMsg(null);
    if (initialIntent === 'from-stack' && job.operations && job.operations.length > 0) {
      const captured = createTemplateFromOperations(
        'Custom Stack Template',
        `Captured from ${job.operations.length}-step operation stack.`,
        job.operations,
        job.maxCutDepthMm
      );
      setSelectedId(captured.id);
      setDraft(captured);
      setIsNewDraft(true);
      return;
    }

    const initialTpl =
      templates.find((t) => t.id === activeTemplateId) ?? templates[0] ?? null;
    if (initialTpl) {
      setSelectedId(initialTpl.id);
      setDraft(deepCopyTemplate(initialTpl));
      setIsNewDraft(false);
    } else {
      const blank = createBlankTemplate(tools);
      setSelectedId(blank.id);
      setDraft(blank);
      setIsNewDraft(true);
    }
  }, [open, initialIntent]);

  // Escape key dismissal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const uLabel = unitLabel(displayUnit);
  const fineStep = displayUnit === 'in' ? 0.005 : 0.1;
  const toDisp = (mm: number) => Number(mmToDisplay(mm, displayUnit).toFixed(displayUnit === 'in' ? 3 : 2));
  const fromDisp = (val: string, minMm = 0) =>
    Math.max(minMm, displayToMm(Number(val) || 0, displayUnit));

  const isBuiltinSelected = draft ? isBuiltinTemplateId(draft.id) && !isNewDraft : false;
  const hasActiveStack = Boolean(job.operations && job.operations.length > 0);
  const flatClearanceTools = tools.filter(
    (t) => t.type === 'endmill' || t.type === 'surfacing'
  );

  const selectTemplate = (tpl: ToolpathTemplate) => {
    setSelectedId(tpl.id);
    setDraft(deepCopyTemplate(tpl));
    setIsNewDraft(false);
    setStatusMsg(null);
  };

  const handleNewBlank = () => {
    const blank = createBlankTemplate(tools);
    setSelectedId(blank.id);
    setDraft(blank);
    setIsNewDraft(true);
    setStatusMsg(null);
  };

  const handleCaptureFromStack = () => {
    if (!job.operations || job.operations.length === 0) return;
    const captured = createTemplateFromOperations(
      'Custom Stack Template',
      `Captured from ${job.operations.length}-step operation stack.`,
      job.operations,
      job.maxCutDepthMm
    );
    setSelectedId(captured.id);
    setDraft(captured);
    setIsNewDraft(true);
    setStatusMsg({ kind: 'ok', text: 'Captured active operation stack as a new template draft.' });
  };

  const handleDuplicate = (tpl: ToolpathTemplate) => {
    const copy = cloneTemplate(tpl);
    setSelectedId(copy.id);
    setDraft(copy);
    setIsNewDraft(true);
    setStatusMsg({ kind: 'ok', text: `Cloned "${tpl.name}" — edit and click Save Template.` });
  };

  const handleDelete = (tpl: ToolpathTemplate) => {
    if (isBuiltinTemplateId(tpl.id)) return;
    deleteTemplate(tpl.id);
    const remaining = templates.filter((t) => t.id !== tpl.id);
    if (selectedId === tpl.id) {
      const next = remaining[0] ?? null;
      setSelectedId(next?.id ?? null);
      setDraft(next ? deepCopyTemplate(next) : null);
      setIsNewDraft(false);
    }
    setStatusMsg({ kind: 'ok', text: `Deleted template "${tpl.name}".` });
    pushToast({ severity: 'info', title: `Deleted template "${tpl.name}"` });
  };

  const handleExport = async (tpl: ToolpathTemplate) => {
    try {
      const json =
        isNewDraft && draft?.id === tpl.id
          ? serializeTemplateToJson(tpl)
          : exportTemplateJson(tpl.id);
      if (!json) return;
      const res = await saveTextFileWithDialog({
        suggestedName: buildTemplateFilename(tpl),
        content: json,
        mimeType: 'application/json',
        description: 'OpenCarveForge Template JSON',
        extensions: ['.json'],
      });
      if (res.status === 'saved') {
        setStatusMsg({ kind: 'ok', text: `Exported "${res.filename}".` });
        pushToast({ severity: 'success', title: `Exported template "${res.filename}"` });
      }
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to export template.',
      });
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_TEMPLATE_JSON_BYTES) {
      setStatusMsg({
        kind: 'err',
        text: `File "${file.name}" is too large (${Math.round(file.size / 1024)} KB; max ${Math.round(MAX_TEMPLATE_JSON_BYTES / 1024)} KB).`,
      });
      return;
    }
    try {
      const text = await file.text();
      const imported = importTemplateJson(text);
      setSelectedId(imported.id);
      setDraft(deepCopyTemplate(imported));
      setIsNewDraft(false);
      setStatusMsg({ kind: 'ok', text: `Imported template "${imported.name}".` });
      pushToast({ severity: 'success', title: `Imported template "${imported.name}"` });
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to import template JSON.',
      });
    }
  };

  const updateDraftStep = (stepIdx: number, patch: Partial<OperationStep>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        steps: prev.steps.map((s, i) => (i === stepIdx ? { ...s, ...patch } : s)),
      };
    });
  };

  const addDraftStep = () => {
    setDraft((prev) => {
      if (!prev) return prev;
      const nextMode: OperationMode = prev.steps.length === 0 ? 'vcarve' : 'profile';
      const newStep: OperationStep = {
        id: `step-${Date.now().toString(36)}-${prev.steps.length + 1}`,
        name: defaultStepLabel(nextMode),
        enabled: true,
        mode: nextMode,
        tool: defaultToolForMode(nextMode, tools),
        maxCutDepthMm: nextMode === 'profile' ? 6.0 : 4.0,
        profileTabs:
          nextMode === 'profile'
            ? { tabWidthMm: 8.0, tabHeightMm: 2.0, tabCount: 4 }
            : undefined,
      };
      return { ...prev, steps: [...prev.steps, newStep] };
    });
  };

  const duplicateDraftStep = (stepIdx: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const src = prev.steps[stepIdx];
      if (!src) return prev;
      const copy: OperationStep = {
        ...src,
        id: `step-${Date.now().toString(36)}-${prev.steps.length + 1}`,
        name: `${src.name} (Copy)`,
        tool: { ...src.tool },
        clearanceTool: src.clearanceTool ? { ...src.clearanceTool } : undefined,
        profileTabs: src.profileTabs ? { ...src.profileTabs } : undefined,
        inlay: src.inlay ? { ...src.inlay } : undefined,
        relief: src.relief
          ? {
              ...src.relief,
              roughingTool: src.relief.roughingTool
                ? { ...src.relief.roughingTool }
                : undefined,
            }
          : undefined,
      };
      const nextSteps = [...prev.steps];
      nextSteps.splice(stepIdx + 1, 0, copy);
      return { ...prev, steps: nextSteps };
    });
  };

  const moveDraftStep = (stepIdx: number, dir: 'up' | 'down') => {
    setDraft((prev) => {
      if (!prev) return prev;
      const target = dir === 'up' ? stepIdx - 1 : stepIdx + 1;
      if (target < 0 || target >= prev.steps.length) return prev;
      const nextSteps = [...prev.steps];
      const [moved] = nextSteps.splice(stepIdx, 1);
      nextSteps.splice(target, 0, moved);
      return { ...prev, steps: nextSteps };
    });
  };

  const removeDraftStep = (stepIdx: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return { ...prev, steps: prev.steps.filter((_, i) => i !== stepIdx) };
    });
  };

  const persistDraft = (applyAfterSave: boolean) => {
    if (!draft) return;
    if (isBuiltinSelected) {
      if (applyAfterSave) {
        applyTemplate(draft.id);
        onClose();
      }
      return;
    }
    if (!draft.name.trim()) {
      setStatusMsg({ kind: 'err', text: 'Template name cannot be empty.' });
      return;
    }
    if (draft.steps.length === 0) {
      setStatusMsg({ kind: 'err', text: 'Add at least one operation step before saving.' });
      return;
    }
    try {
      const normalized: ToolpathTemplate = {
        ...draft,
        name: draft.name.trim(),
        description: draft.description.trim(),
      };
      saveTemplate(normalized);
      setIsNewDraft(false);
      setSelectedId(normalized.id);
      if (applyAfterSave) {
        applyTemplate(normalized.id);
        pushToast({ severity: 'success', title: `Saved & applied template "${normalized.name}"` });
        onClose();
      } else {
        setStatusMsg({ kind: 'ok', text: `Saved template "${normalized.name}".` });
        pushToast({ severity: 'success', title: `Saved template "${normalized.name}"` });
      }
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to save template.',
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Multi-Operation Template Library Editor"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[84vh] max-h-[820px] w-[94vw] max-w-5xl flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Library className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Multi-Op Template Library Editor
              </h2>
              <p className="text-[11px] text-slate-400">
                Create, customize, reorder, import, and export reusable multi-tool operation stacks
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Template Library Editor"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Status Banner */}
        {statusMsg && (
          <div
            className={`flex items-center justify-between border-b px-4 py-1.5 text-xs ${
              statusMsg.kind === 'err'
                ? 'border-rose-900/70 bg-rose-950/60 text-rose-200'
                : 'border-emerald-900/70 bg-emerald-950/50 text-emerald-200'
            }`}
          >
            <span>{statusMsg.text}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-slate-400 hover:text-white"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Two-Pane Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[290px_1fr]">
          {/* Left Column: Library List */}
          <div className="flex min-h-0 flex-col border-b border-slate-800 bg-slate-950/60 md:border-b-0 md:border-r">
            <div className="flex flex-wrap gap-1.5 border-b border-slate-800 p-2.5">
              <button
                type="button"
                onClick={handleNewBlank}
                className="flex items-center gap-1 rounded border border-sky-700/70 bg-sky-900/40 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-800/60"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                New
              </button>
              <button
                type="button"
                disabled={!hasActiveStack}
                onClick={handleCaptureFromStack}
                title={
                  hasActiveStack
                    ? 'Create a reusable template from the active multi-operation stack'
                    : 'Add operations in the Operations panel first to capture a stack'
                }
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                <Layers className="h-3.5 w-3.5 text-amber-400" />
                From Stack
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
              >
                <Upload className="h-3.5 w-3.5 text-emerald-400" />
                Import
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
                className="hidden"
              />
            </div>

            <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
              {isNewDraft && draft && (
                <div className="rounded border border-sky-500/70 bg-sky-950/30 p-2 text-xs">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-semibold text-sky-200">
                      {draft.name || 'Untitled Draft'}
                    </span>
                    <span className="shrink-0 rounded bg-sky-800/70 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-sky-100">
                      Unsaved
                    </span>
                  </div>
                  <div className="mt-1 text-[10px] text-slate-400">
                    {draft.steps.length} step(s)
                  </div>
                </div>
              )}

              {templates.map((tpl) => {
                const isSelected = !isNewDraft && selectedId === tpl.id;
                const isBuiltin = isBuiltinTemplateId(tpl.id);
                const isActiveInJob = activeTemplateId === tpl.id;

                return (
                  <div
                    key={tpl.id}
                    className={`rounded border p-2 text-xs transition ${
                      isSelected
                        ? 'border-sky-500/70 bg-slate-900'
                        : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectTemplate(tpl)}
                      className="w-full text-left"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium text-slate-100">
                          {tpl.name}
                        </span>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                            isBuiltin
                              ? 'bg-slate-800 text-slate-400'
                              : 'bg-emerald-950/80 text-emerald-300 border border-emerald-800/60'
                          }`}
                        >
                          {isBuiltin ? 'Built-in' : 'Custom'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="text-[10px] text-slate-400">
                          {tpl.steps.length} step{tpl.steps.length === 1 ? '' : 's'}
                        </span>
                        {isActiveInJob && (
                          <span className="rounded bg-sky-900/60 px-1 py-0.2 text-[9px] text-sky-300">
                            Active
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-800/80 pt-1.5">
                      <button
                        type="button"
                        onClick={() => handleDuplicate(tpl)}
                        title="Duplicate template to customize"
                        aria-label={`Duplicate ${tpl.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExport(tpl)}
                        title="Export template as .ocf-template.json"
                        aria-label={`Export ${tpl.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      {!isBuiltin && (
                        <button
                          type="button"
                          onClick={() => handleDelete(tpl)}
                          title="Delete custom template"
                          aria-label={`Delete ${tpl.name}`}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Visual Step Stack Editor */}
          <div className="flex min-h-0 flex-col bg-slate-900">
            {draft ? (
              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {isBuiltinSelected && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                    <span>
                      Built-in presets are read-only. Duplicate this template to edit or customize its steps.
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDuplicate(draft)}
                      className="flex items-center gap-1 rounded border border-amber-600/70 bg-amber-900/50 px-2 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-800/60"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Duplicate &amp; Edit
                    </button>
                  </div>
                )}

                {/* Template Metadata */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="block text-xs text-slate-300">
                    <span className="font-medium">Template Name</span>
                    <input
                      type="text"
                      disabled={isBuiltinSelected}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="e.g. Walnut Sign (V-Carve + Cutout)"
                      className="mt-1 w-full rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 disabled:opacity-60"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    <span className="font-medium">Description</span>
                    <input
                      type="text"
                      disabled={isBuiltinSelected}
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      placeholder="Short note on bits, stock, or workflow"
                      className="mt-1 w-full rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 disabled:opacity-60"
                    />
                  </label>
                </div>

                {/* Steps Header */}
                <div className="flex items-center justify-between border-t border-slate-800 pt-3">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                    Operation Steps ({draft.steps.length})
                  </span>
                  {!isBuiltinSelected && (
                    <button
                      type="button"
                      onClick={addDraftStep}
                      className="flex items-center gap-1 rounded border border-sky-700/70 bg-sky-900/40 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-800/60"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Step
                    </button>
                  )}
                </div>

                {/* Steps List */}
                <div className="space-y-2.5">
                  {draft.steps.map((step, idx) => {
                    const meta = MODE_META[step.mode];
                    const showClearanceAndCleanup =
                      step.mode === 'vcarve' ||
                      step.mode === 'inlay_female_pocket' ||
                      step.mode === 'inlay_male_plug' ||
                      step.mode === 'pocket';

                    return (
                      <div
                        key={`${step.id}-${idx}`}
                        className="rounded border border-slate-800 bg-slate-950/70 p-3 space-y-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <input
                            type="checkbox"
                            disabled={isBuiltinSelected}
                            checked={step.enabled !== false}
                            onChange={(e) =>
                              updateDraftStep(idx, { enabled: e.target.checked })
                            }
                            title="Enable step when template is applied"
                          />
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.badgeCls}`}
                          >
                            {meta.label}
                          </span>
                          <input
                            type="text"
                            disabled={isBuiltinSelected}
                            value={step.name}
                            onChange={(e) => updateDraftStep(idx, { name: e.target.value })}
                            aria-label={`Step ${idx + 1} name`}
                            className="min-w-[140px] flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 disabled:opacity-60"
                          />

                          {!isBuiltinSelected && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveDraftStep(idx, 'up')}
                                title="Move step earlier"
                                aria-label="Move step up"
                                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-25"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === draft.steps.length - 1}
                                onClick={() => moveDraftStep(idx, 'down')}
                                title="Move step later"
                                aria-label="Move step down"
                                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-25"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => duplicateDraftStep(idx)}
                                title="Duplicate step"
                                aria-label="Duplicate step"
                                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeDraftStep(idx)}
                                title="Remove step"
                                aria-label="Remove step"
                                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Core Step Fields: Mode, Tool, Max Depth */}
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <label className="block text-[11px] text-slate-400">
                            <span>Operation Mode</span>
                            <select
                              disabled={isBuiltinSelected}
                              value={step.mode}
                              onChange={(e) => {
                                const nextMode = e.target.value as OperationMode;
                                updateDraftStep(idx, {
                                  mode: nextMode,
                                  tool: defaultToolForMode(nextMode, tools),
                                  profileTabs:
                                    nextMode === 'profile'
                                      ? (step.profileTabs ?? {
                                          tabWidthMm: 8.0,
                                          tabHeightMm: 2.0,
                                          tabCount: 4,
                                        })
                                      : undefined,
                                  relief:
                                    nextMode === 'relief'
                                      ? (step.relief ?? {
                                          strategy: 'raster_x',
                                          includeRoughing: true,
                                          roughingAllowanceMm: 0.5,
                                          roughingTool: defaultToolForMode('pocket', tools),
                                        })
                                      : undefined,
                                });
                              }}
                              className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 disabled:opacity-60"
                            >
                              <option value="vcarve">V-Carve (Medial Axis)</option>
                              <option value="inlay_female_pocket">Inlay Female Pocket</option>
                              <option value="inlay_male_plug">Inlay Male Plug</option>
                              <option value="pocket">2D Pocket</option>
                              <option value="profile">Profile Cutout</option>
                              <option value="relief">3D Relief</option>
                            </select>
                          </label>

                          <label className="block text-[11px] text-slate-400">
                            <span>Active Tool</span>
                            <select
                              disabled={isBuiltinSelected}
                              value={step.tool.id}
                              onChange={(e) => {
                                const found = tools.find((t) => t.id === e.target.value);
                                if (found) updateDraftStep(idx, { tool: { ...found } });
                              }}
                              className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 disabled:opacity-60"
                            >
                              {!tools.some((t) => t.id === step.tool.id) && (
                                <option value={step.tool.id}>{step.tool.name}</option>
                              )}
                              {tools.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="block text-[11px] text-slate-400">
                            <span>Max Depth ({uLabel})</span>
                            <input
                              type="number"
                              disabled={isBuiltinSelected}
                              step={fineStep}
                              min={fineStep}
                              value={toDisp(step.maxCutDepthMm ?? job.maxCutDepthMm)}
                              onChange={(e) =>
                                updateDraftStep(idx, {
                                  maxCutDepthMm: fromDisp(e.target.value, 0.1),
                                })
                              }
                              className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-right font-mono text-xs text-slate-100 tabular-nums disabled:opacity-60"
                            />
                          </label>
                        </div>

                        {/* Mode-Scoped Progressive Disclosure Controls */}
                        {showClearanceAndCleanup && (
                          <div className="grid grid-cols-1 gap-2 border-t border-slate-800/80 pt-2 sm:grid-cols-2">
                            <label className="block text-[11px] text-slate-400">
                              <span>
                                {step.mode === 'pocket'
                                  ? 'Rest Roughing Bit (Optional)'
                                  : 'Flat Clearance Bit (Optional)'}
                              </span>
                              <select
                                disabled={isBuiltinSelected}
                                value={step.clearanceTool?.id ?? ''}
                                onChange={(e) => {
                                  const found = tools.find((t) => t.id === e.target.value);
                                  updateDraftStep(idx, {
                                    clearanceTool: found ? { ...found } : undefined,
                                  });
                                }}
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 disabled:opacity-60"
                              >
                                <option value="">None</option>
                                {flatClearanceTools.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <label className="block text-[11px] text-slate-400">
                              <span>Cleanup Pass Direction</span>
                              <select
                                disabled={isBuiltinSelected}
                                value={step.cleanupDirection ?? 'concentric'}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    cleanupDirection: e.target.value as CleanupPassDirection,
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 disabled:opacity-60"
                              >
                                <option value="concentric">Concentric Rings</option>
                                <option value="linear_x">Linear X (Horizontal)</option>
                                <option value="linear_y">Linear Y (Vertical)</option>
                                <option value="crosshatch">Crosshatch (X + Y)</option>
                              </select>
                            </label>
                          </div>
                        )}

                        {step.mode === 'profile' && (
                          <div className="grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-2">
                            <label className="block text-[11px] text-slate-400">
                              <span>Tab Count</span>
                              <input
                                type="number"
                                disabled={isBuiltinSelected}
                                min={0}
                                max={64}
                                step={1}
                                value={step.profileTabs?.tabCount ?? 4}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    profileTabs: {
                                      tabWidthMm: step.profileTabs?.tabWidthMm ?? 8.0,
                                      tabHeightMm: step.profileTabs?.tabHeightMm ?? 2.0,
                                      tabCount: Math.max(0, Math.round(Number(e.target.value) || 0)),
                                    },
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-right font-mono text-xs text-slate-100 tabular-nums disabled:opacity-60"
                              />
                            </label>
                            <label className="block text-[11px] text-slate-400">
                              <span>Tab Width ({uLabel})</span>
                              <input
                                type="number"
                                disabled={isBuiltinSelected}
                                step={fineStep}
                                min={fineStep}
                                value={toDisp(step.profileTabs?.tabWidthMm ?? 8.0)}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    profileTabs: {
                                      tabWidthMm: fromDisp(e.target.value, 0.5),
                                      tabHeightMm: step.profileTabs?.tabHeightMm ?? 2.0,
                                      tabCount: step.profileTabs?.tabCount ?? 4,
                                    },
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-right font-mono text-xs text-slate-100 tabular-nums disabled:opacity-60"
                              />
                            </label>
                            <label className="block text-[11px] text-slate-400">
                              <span>Tab Height ({uLabel})</span>
                              <input
                                type="number"
                                disabled={isBuiltinSelected}
                                step={fineStep}
                                min={fineStep}
                                value={toDisp(step.profileTabs?.tabHeightMm ?? 2.0)}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    profileTabs: {
                                      tabWidthMm: step.profileTabs?.tabWidthMm ?? 8.0,
                                      tabHeightMm: fromDisp(e.target.value, 0.1),
                                      tabCount: step.profileTabs?.tabCount ?? 4,
                                    },
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-right font-mono text-xs text-slate-100 tabular-nums disabled:opacity-60"
                              />
                            </label>
                          </div>
                        )}

                        {step.mode === 'relief' && (
                          <div className="grid grid-cols-1 gap-2 border-t border-slate-800/80 pt-2 sm:grid-cols-3">
                            <label className="block text-[11px] text-slate-400">
                              <span>Finish Strategy</span>
                              <select
                                disabled={isBuiltinSelected}
                                value={step.relief?.strategy ?? 'raster_x'}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    relief: {
                                      strategy: e.target.value as ReliefParams['strategy'],
                                      includeRoughing: step.relief?.includeRoughing ?? true,
                                      roughingAllowanceMm:
                                        step.relief?.roughingAllowanceMm ?? 0.5,
                                      roughingTool: step.relief?.roughingTool,
                                    },
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 disabled:opacity-60"
                              >
                                <option value="raster_x">Raster X</option>
                                <option value="raster_y">Raster Y</option>
                                <option value="raster_45">Raster 45°</option>
                              </select>
                            </label>
                            <label className="flex items-center gap-2 pt-4 text-[11px] text-slate-300">
                              <input
                                type="checkbox"
                                disabled={isBuiltinSelected}
                                checked={step.relief?.includeRoughing ?? true}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    relief: {
                                      strategy: step.relief?.strategy ?? 'raster_x',
                                      includeRoughing: e.target.checked,
                                      roughingAllowanceMm:
                                        step.relief?.roughingAllowanceMm ?? 0.5,
                                      roughingTool:
                                        step.relief?.roughingTool ??
                                        defaultToolForMode('pocket', tools),
                                    },
                                  })
                                }
                              />
                              Include Roughing Pass
                            </label>
                            <label className="block text-[11px] text-slate-400">
                              <span>Roughing Allowance ({uLabel})</span>
                              <input
                                type="number"
                                disabled={isBuiltinSelected || !(step.relief?.includeRoughing ?? true)}
                                step={fineStep}
                                min={0}
                                value={toDisp(step.relief?.roughingAllowanceMm ?? 0.5)}
                                onChange={(e) =>
                                  updateDraftStep(idx, {
                                    relief: {
                                      strategy: step.relief?.strategy ?? 'raster_x',
                                      includeRoughing: step.relief?.includeRoughing ?? true,
                                      roughingAllowanceMm: fromDisp(e.target.value, 0),
                                      roughingTool: step.relief?.roughingTool,
                                    },
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-right font-mono text-xs text-slate-100 tabular-nums disabled:opacity-60"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {draft.steps.length === 0 && (
                    <div className="rounded border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                      No operation steps yet. Click <span className="text-sky-300">+ Add Step</span> to build your stack.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
                Select a template on the left or click New to create one.
              </div>
            )}

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/60 px-4 py-2.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Close
              </button>

              {draft && (
                <div className="flex items-center gap-2">
                  {!isBuiltinSelected ? (
                    <>
                      <button
                        type="button"
                        onClick={() => persistDraft(false)}
                        className="flex items-center gap-1.5 rounded border border-sky-600/80 bg-sky-700/70 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-600"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Save Template
                      </button>
                      <button
                        type="button"
                        onClick={() => persistDraft(true)}
                        className="flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Save &amp; Apply
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        applyTemplate(draft.id);
                        onClose();
                      }}
                      className="flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Apply Template to Job
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
