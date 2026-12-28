import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FolderPlus,
  Layers,
  Library,
  Lock,
  Pin,
  Plus,
  Save,
  Square,
  Target,
  Trash2,
  Unlock,
} from 'lucide-react';
import { useState } from 'react';
import { DEFAULT_LAYER_ID, resolveOperationContours } from '../cam/cad';
import { MultiToolOutputMode, OperationMode } from '../cam/types';
import { useProjectStore } from '../store/projectStore';
import { displayToMm, mmToDisplay, unitLabel } from '../utils/units';
import { TemplateLibraryModal } from './TemplateLibraryModal';

const MODE_BADGES: Record<OperationMode, { label: string; cls: string }> = {
  vcarve: { label: 'V-Carve', cls: 'bg-sky-900/60 text-sky-300 border-sky-700/60' },
  inlay_female_pocket: {
    label: 'Inlay Female',
    cls: 'bg-indigo-900/60 text-indigo-300 border-indigo-700/60',
  },
  inlay_male_plug: {
    label: 'Inlay Male',
    cls: 'bg-purple-900/60 text-purple-300 border-purple-700/60',
  },
  pocket: {
    label: 'Pocket',
    cls: 'bg-amber-900/60 text-amber-300 border-amber-700/60',
  },
  profile: {
    label: 'Profile',
    cls: 'bg-emerald-900/60 text-emerald-300 border-emerald-700/60',
  },
  relief: {
    label: '3D Relief',
    cls: 'bg-rose-900/60 text-rose-300 border-rose-700/60',
  },
};

export function LayersPanel() {
  const {
    job,
    selectedContourIds,
    setSelectedContourIds,
    addLayer,
    toggleLayerVisibility,
    toggleLayerLock,
    deleteLayer,
    assignContoursToLayer,
    selectLayerContours,
    addStockBorderContour,
  } = useProjectStore();

  const [collapsed, setCollapsed] = useState(false);
  const [expandedLayers, setExpandedLayers] = useState<Record<string, boolean>>({});
  const layers = job.layers ?? [];
  const selectedSet = new Set(selectedContourIds);
  const visibleLayerCount = layers.filter((l) => l.visible).length;

  const toggleExpand = (id: string) =>
    setExpandedLayers((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-3">
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-medium text-slate-200 hover:text-white"
        >
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          )}
          <Layers className="h-3.5 w-3.5 text-sky-400" />
          <span>
            Layers ({visibleLayerCount}/{layers.length}) · {job.contours.length}
          </span>
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => addStockBorderContour(8)}
            className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
            title="Add an outer rectangular cutout frame on a new Cutout layer"
          >
            <Square className="h-3 w-3 text-emerald-400" />
            + Frame
          </button>
          <button
            type="button"
            onClick={() => addLayer()}
            className="flex items-center gap-0.5 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
            title="Create new vector layer"
          >
            <FolderPlus className="h-3 w-3 text-sky-400" />
            + Layer
          </button>
        </div>
      </div>

      {!collapsed && (
      <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
        {layers.map((layer) => {
          const layerContours = job.contours.filter(
            (c) => (c.layerId ?? DEFAULT_LAYER_ID) === layer.id
          );
          const isExpanded = Boolean(expandedLayers[layer.id]);

          return (
            <div
              key={layer.id}
              className="rounded border border-slate-800/90 bg-slate-900/70 text-xs"
            >
              <div className="flex items-center gap-1 px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => toggleExpand(layer.id)}
                  className="text-slate-500 hover:text-slate-200"
                  title="Expand contours in layer"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/20"
                  style={{ backgroundColor: layer.color, opacity: layer.visible ? 1 : 0.3 }}
                />
                <button
                  type="button"
                  onClick={() => selectLayerContours(layer.id)}
                  className={`flex-1 truncate text-left text-[11px] font-medium transition ${
                    layer.visible
                      ? 'text-slate-200 hover:text-sky-300'
                      : 'text-slate-500 line-through'
                  }`}
                  title={`Click to select all ${layerContours.length} contour(s) on "${layer.name}"`}
                >
                  {layer.name}{' '}
                  <span className="text-[10px] text-slate-500">({layerContours.length})</span>
                </button>

                {selectedContourIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => assignContoursToLayer(selectedContourIds, layer.id)}
                    className="rounded bg-slate-800 px-1 py-0.5 text-[10px] text-sky-300 hover:bg-sky-900/60"
                    title={`Move ${selectedContourIds.length} selected contour(s) to "${layer.name}"`}
                  >
                    Move Sel
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => toggleLayerVisibility(layer.id)}
                  className={`p-0.5 rounded transition ${
                    layer.visible
                      ? 'text-slate-300 hover:text-white'
                      : 'text-slate-600 hover:text-slate-300'
                  }`}
                  title={
                    layer.visible
                      ? 'Hide layer (excludes from 2D, 3D, and CAM toolpaths)'
                      : 'Show layer'
                  }
                >
                  {layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>

                <button
                  type="button"
                  onClick={() => toggleLayerLock(layer.id)}
                  className={`p-0.5 rounded transition ${
                    layer.locked
                      ? 'text-amber-400 hover:text-amber-300'
                      : 'text-slate-500 hover:text-slate-300'
                  }`}
                  title={layer.locked ? 'Unlock layer' : 'Lock layer against dragging'}
                >
                  {layer.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                </button>

                {layers.length > 1 && (
                  <button
                    type="button"
                    onClick={() => deleteLayer(layer.id)}
                    className="p-0.5 text-slate-500 hover:text-rose-400"
                    title="Delete layer (moves contours to first remaining layer)"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>

              {isExpanded && layerContours.length > 0 && (
                <div className="border-t border-slate-800/80 px-2 py-1 space-y-0.5 bg-slate-950/60">
                  {layerContours.map((c) => {
                    const isSel = selectedSet.has(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={(e) => {
                          if (e.shiftKey) {
                            setSelectedContourIds(
                              isSel
                                ? selectedContourIds.filter((id) => id !== c.id)
                                : [...selectedContourIds, c.id]
                            );
                          } else {
                            setSelectedContourIds([c.id]);
                          }
                        }}
                        className={`w-full flex items-center justify-between rounded px-1.5 py-0.5 text-[10px] transition ${
                          isSel
                            ? 'bg-sky-600/30 text-sky-200 border border-sky-500/40'
                            : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                        }`}
                      >
                        <span className="truncate">{c.name || c.id}</span>
                        <span className="text-[9px] text-slate-500">
                          {c.closed ? `${c.points.length} pts` : 'open'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
}

export function OperationsStackPanel({ stepCount }: { stepCount: number }) {
  const {
    job,
    tools,
    templates,
    activeTemplateId,
    displayUnit,
    selectedContourIds,
    selectedOperationId,
    activeView,
    setActiveView,
    setSelectedOperationId,
    setSelectedContourIds,
    setCanvasTool,
    setMultiToolOutputMode,
    applyTemplate,
    addOperation,
    updateOperation,
    removeOperation,
    moveOperation,
    assignContoursToOperation,
    assignLayersToOperation,
    assignSelectedToSingleOp,
    clearSingleOpContourFilter,
    autoPopulateManualTabs,
    clearManualTabs,
  } = useProjectStore();

  const uLabel = unitLabel(displayUnit);
  const fineStep = displayUnit === 'in' ? 0.005 : 0.1;
  const toDisp = (mm: number) => mmToDisplay(mm, displayUnit);
  const fromDisp = (val: string, minMm = 0) =>
    Math.max(minMm, displayToMm(Number(val) || 0, displayUnit));

  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateModalIntent, setTemplateModalIntent] = useState<'browse' | 'from-stack'>(
    'browse'
  );

  const ops = job.operations ?? [];
  const hasStack = ops.length > 0;
  const layers = job.layers ?? [];

  return (
    <div className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-3">
      <div className="flex items-center justify-between gap-1">
        <label className="text-[11px] uppercase tracking-wider text-slate-300 font-semibold">
          Operations &amp; Contour Assignment
        </label>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setTemplateModalIntent('browse');
              setTemplateModalOpen(true);
            }}
            className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-200 hover:bg-slate-700"
            title="Open the Multi-Op Template Library Editor to create, edit, import, or export templates"
          >
            <Library className="h-3 w-3 text-sky-400" />
            Library
          </button>
          <button
            type="button"
            onClick={() => addOperation('profile', selectedContourIds.length > 0)}
            className="flex items-center gap-0.5 rounded border border-sky-700/70 bg-sky-900/40 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-800/60"
            title="Add a new operation step (auto-assigns currently selected contours if any)"
          >
            <Plus className="h-3 w-3" />
            Add Op
          </button>
        </div>
      </div>

      {/* Template Loader & Quick Save Stack */}
      <div className="flex items-center gap-1.5">
        <select
          value={activeTemplateId ?? (hasStack ? '__custom__' : '')}
          onChange={(e) => {
            const val = e.target.value;
            if (val === '__custom__') return;
            applyTemplate(val || null);
          }}
          className="min-w-0 flex-1 rounded bg-slate-800 border border-slate-700 px-2 py-1 text-xs text-slate-100"
        >
          <option value="">Single Operation Mode</option>
          {hasStack && !activeTemplateId && (
            <option value="__custom__">Custom Operation Stack ({ops.length})</option>
          )}
          {templates.map((tpl) => (
            <option key={tpl.id} value={tpl.id}>
              Template: {tpl.name}
            </option>
          ))}
        </select>
        {hasStack && (
          <button
            type="button"
            onClick={() => {
              setTemplateModalIntent('from-stack');
              setTemplateModalOpen(true);
            }}
            className="shrink-0 flex items-center gap-1 rounded border border-emerald-700/70 bg-emerald-900/40 px-2 py-1 text-[10px] font-medium text-emerald-200 hover:bg-emerald-800/60"
            title="Save this operation stack as a reusable custom template"
          >
            <Save className="h-3 w-3" />
            Save
          </button>
        )}
      </div>

      <TemplateLibraryModal
        open={templateModalOpen}
        initialIntent={templateModalIntent}
        onClose={() => setTemplateModalOpen(false)}
      />

      {/* Single-Operation Contour Subset Selector (2D/2.5D modes only) */}
      {!hasStack && job.mode !== 'relief' && (
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1 text-slate-300">
              <Target className="h-3 w-3 text-sky-400" />
              Target Contours:
            </span>
            <span className="font-medium text-sky-300">
              {job.targetContourIds
                ? `${job.targetContourIds.length} assigned`
                : 'All Visible'}
            </span>
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={selectedContourIds.length === 0}
              onClick={assignSelectedToSingleOp}
              className="flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              Assign Selected ({selectedContourIds.length})
            </button>
            {job.targetContourIds && (
              <button
                type="button"
                onClick={clearSingleOpContourFilter}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-700"
              >
                All
              </button>
            )}
          </div>
        </div>
      )}

      {/* Multi-Operation Stack Cards */}
      {hasStack && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Export Mode</span>
            <select
              value={job.multiToolOutputMode ?? 'combined'}
              onChange={(e) =>
                setMultiToolOutputMode(e.target.value as MultiToolOutputMode)
              }
              className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-200"
            >
              <option value="combined">Combined (M0 Pause)</option>
              <option value="separate">Separate .nc ({stepCount})</option>
            </select>
          </div>

          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
            {ops.map((op, idx) => {
              const isSelected = selectedOperationId === op.id;
              const badge = MODE_BADGES[op.mode];
              const resolved = resolveOperationContours(
                job.contours,
                job.layers,
                op.contourIds,
                op.layerIds
              );
              const targetSummary =
                op.contourIds !== undefined
                  ? `${resolved.length} contour(s)`
                  : op.layerIds !== undefined
                  ? `Layer: ${op.layerIds
                      .map((lid) => layers.find((l) => l.id === lid)?.name ?? lid)
                      .join(', ')}`
                  : `All Visible (${resolved.length})`;

              const manualTabCount = op.profileTabs?.manualTabs?.length ?? 0;

              return (
                <div
                  key={op.id}
                  className={`rounded border p-2 text-xs transition ${
                    isSelected
                      ? 'border-sky-500/70 bg-slate-900'
                      : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={op.enabled !== false}
                      onChange={(e) =>
                        updateOperation(op.id, { enabled: e.target.checked })
                      }
                      title="Enable/disable operation"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedOperationId(isSelected ? null : op.id)
                      }
                      className="flex-1 flex items-center gap-1.5 text-left min-w-0"
                    >
                      <span
                        className={`shrink-0 rounded border px-1 py-0.2 text-[9px] font-semibold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="truncate font-medium text-slate-200 text-[11px]">
                        {op.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveOperation(op.id, 'up')}
                      className="text-slate-500 hover:text-slate-200 disabled:opacity-25"
                      title="Move earlier"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === ops.length - 1}
                      onClick={() => moveOperation(op.id, 'down')}
                      className="text-slate-500 hover:text-slate-200 disabled:opacity-25"
                      title="Move later"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeOperation(op.id)}
                      className="text-slate-500 hover:text-rose-400"
                      title="Remove operation"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  {/* Contour Subset Assignment Row (hidden for heightmap-based relief steps) */}
                  {op.mode !== 'relief' ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                      <span className="rounded bg-slate-950 border border-slate-800 px-1.5 py-0.5 text-slate-300">
                        {targetSummary}
                      </span>
                      <button
                        type="button"
                        disabled={selectedContourIds.length === 0}
                        onClick={() =>
                          assignContoursToOperation(op.id, selectedContourIds)
                        }
                        className="rounded border border-sky-700/60 bg-sky-900/30 px-1.5 py-0.5 text-sky-200 hover:bg-sky-800/50 disabled:opacity-35"
                        title="Assign currently selected canvas contours to this operation"
                      >
                        Assign Sel ({selectedContourIds.length})
                      </button>
                      {(op.contourIds || op.layerIds) && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedContourIds(resolved.map((c) => c.id))
                            }
                            className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700"
                            title="Select this operation's assigned contours on canvas"
                          >
                            Select
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              assignContoursToOperation(op.id, undefined);
                              assignLayersToOperation(op.id, undefined);
                            }}
                            className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-400 hover:text-slate-200"
                            title="Clear subset filter (apply to all visible contours)"
                          >
                            All
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="mt-1.5 text-[10px] text-amber-300/80">
                      Uses loaded 3D heightmap / STL
                    </div>
                  )}

                  {/* Expanded Operation Step Editor */}
                  {isSelected && (
                    <div className="mt-2 pt-2 border-t border-slate-800 space-y-2 text-[11px]">
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="block text-slate-400">
                          <span>Mode</span>
                          <select
                            value={op.mode}
                            onChange={(e) => {
                              const nextMode = e.target.value as OperationMode;
                              updateOperation(op.id, {
                                mode: nextMode,
                                profileTabs:
                                  nextMode === 'profile'
                                    ? (op.profileTabs ?? {
                                        tabWidthMm: 8.0,
                                        tabHeightMm: 2.0,
                                        tabCount: 4,
                                      })
                                    : op.profileTabs,
                              });
                            }}
                            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1 py-0.5 text-slate-100"
                          >
                            <option value="vcarve">V-Carve</option>
                            <option value="inlay_female_pocket">Inlay Female</option>
                            <option value="inlay_male_plug">Inlay Male</option>
                            <option value="pocket">2D Pocket</option>
                            <option value="profile">Profile Cutout</option>
                            <option value="relief">3D Relief</option>
                          </select>
                        </label>
                        <label className="block text-slate-400">
                          <span>Max Depth ({uLabel})</span>
                          <input
                            type="number"
                            step={fineStep}
                            value={toDisp(op.maxCutDepthMm ?? job.maxCutDepthMm)}
                            onChange={(e) =>
                              updateOperation(op.id, {
                                maxCutDepthMm: fromDisp(e.target.value, 0.1),
                              })
                            }
                            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-right text-slate-100"
                          />
                        </label>
                      </div>

                      <div className={`grid ${op.mode === 'relief' ? 'grid-cols-1' : 'grid-cols-2'} gap-1.5`}>
                        <label className="block text-slate-400">
                          <span>Tool</span>
                          <select
                            value={op.tool.id}
                            onChange={(e) => {
                              const found = tools.find((t) => t.id === e.target.value);
                              if (found) updateOperation(op.id, { tool: { ...found } });
                            }}
                            className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1 py-0.5 text-slate-100"
                          >
                            {tools.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {op.mode !== 'relief' && (
                          <label className="block text-slate-400">
                            <span>Assign Layer</span>
                            <select
                              value={
                                op.layerIds && op.layerIds.length === 1
                                  ? op.layerIds[0]
                                  : ''
                              }
                              onChange={(e) =>
                                assignLayersToOperation(
                                  op.id,
                                  e.target.value ? [e.target.value] : undefined
                                )
                              }
                              className="mt-0.5 w-full rounded bg-slate-800 border border-slate-700 px-1 py-0.5 text-slate-100"
                            >
                              <option value="">All / Custom Contours</option>
                              {layers.map((l) => (
                                <option key={l.id} value={l.id}>
                                  Layer: {l.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>

                      {op.mode === 'profile' && (
                        <div className="rounded border border-emerald-900/60 bg-emerald-950/30 p-2 space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-semibold text-emerald-300">
                              Holding Tabs ({manualTabCount > 0 ? `${manualTabCount} manual` : `${op.profileTabs?.tabCount ?? 0} auto`})
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (activeView === '3d') setActiveView('split');
                                setSelectedOperationId(op.id);
                                setCanvasTool('tabs');
                              }}
                              className="flex items-center gap-1 rounded bg-emerald-700/70 hover:bg-emerald-600 px-1.5 py-0.5 text-[10px] text-white"
                            >
                              <Pin className="h-3 w-3" />
                              Edit on Canvas
                            </button>
                          </div>
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => autoPopulateManualTabs(op.id)}
                              className="flex-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
                            >
                              Auto-Place
                            </button>
                            {manualTabCount > 0 && (
                              <button
                                type="button"
                                onClick={() => clearManualTabs(op.id)}
                                className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                              >
                                Reset Auto
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
