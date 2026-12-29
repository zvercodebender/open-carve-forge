import { AlertTriangle, Maximize2, Minimize2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { computeInlayCrossSection } from '../cam/solvers/inlay';
import { JobConfig } from '../cam/types';
import { DisplayUnit, mmToDisplay, unitLabel } from '../utils/units';

type HighlightZone = 'none' | 'female' | 'male' | 'glue' | 'air' | 'angle';

interface InlayCrossSectionDiagramProps {
  job: JobConfig;
  displayUnit: DisplayUnit;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

function fmtDim(mm: number, unit: DisplayUnit): string {
  const val = mmToDisplay(mm, unit);
  const digits = unit === 'in' ? 3 : 2;
  return `${val.toFixed(digits)} ${unitLabel(unit)}`;
}

/**
 * Interactive 2D prismatic V-carve inlay mating cross-section diagram.
 * Visualizes female pocket walls, flipped male plug, glue gap, top air gap,
 * V-bit wall angle, and depth-clamp warnings live before cutting.
 */
export function InlayCrossSectionDiagram({
  job,
  displayUnit,
  expanded = false,
  onToggleExpand,
}: InlayCrossSectionDiagramProps) {
  const [seatPercent, setSeatPercent] = useState<number>(100);
  const [customWidthMm, setCustomWidthMm] = useState<number | null>(null);
  const [activeZone, setActiveZone] = useState<HighlightZone>('none');

  const geom = useMemo(
    () => computeInlayCrossSection(job, customWidthMm ?? undefined),
    [job, customWidthMm]
  );

  // World-space cross-section bounds (mm), with Z = 0.0 at female board top surface
  const femaleBaseThickness = Math.max(geom.femaleDepthMm + 3.2, 6.5);
  const maleBackThickness = Math.max(2.6, Math.min(4.2, femaleBaseThickness * 0.45));
  const maxLiftMm = geom.femaleDepthMm + 2.4;
  const liftMm = ((100 - seatPercent) / 100) * maxLiftMm;
  const isSeated = seatPercent >= 98;

  const halfSpanX = Math.max(
    geom.maleShoulderHalfWidthMm + 5.5,
    geom.featureWidthMm / 2 + 6.5,
    11
  );
  const zMin = -femaleBaseThickness;
  const zMax = geom.effectiveTopAirGapMm + maxLiftMm + maleBackThickness + 1.2;

  const svgW = expanded ? 560 : 300;
  const svgH = expanded ? 320 : 184;
  const padL = expanded ? 56 : 14;
  const padR = expanded ? 78 : 14;
  const padT = expanded ? 18 : 12;
  const padB = expanded ? 24 : 14;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const scaleX = plotW / (halfSpanX * 2);
  const scaleZ = plotH / (zMax - zMin);
  const scale = Math.min(scaleX, scaleZ);

  const cx = padL + plotW / 2;
  const zZeroY = padT + (zMax - 0) * scale + (plotH - (zMax - zMin) * scale) / 2;

  const toX = (xMm: number) => cx + xMm * scale;
  const toY = (zMm: number) => zZeroY - zMm * scale;
  const ptsToAttr = (pts: Array<{ x: number; z: number }>, zOffset = 0) =>
    pts.map((p) => `${toX(p.x).toFixed(2)},${toY(p.z + zOffset).toFixed(2)}`).join(' ');

  // Female base stock outer polygon (walnut block with carved cavity cutout)
  const femaleOuterLeft = -halfSpanX;
  const femaleOuterRight = halfSpanX;
  const femaleStockPath = [
    { x: femaleOuterLeft, z: 0 },
    ...geom.femaleCavityPolygon,
    { x: femaleOuterRight, z: 0 },
    { x: femaleOuterRight, z: -femaleBaseThickness },
    { x: femaleOuterLeft, z: -femaleBaseThickness },
  ];

  // Flipped male plug + backing board polygon (maple block turned upside down)
  const maleShoulderZ = geom.effectiveTopAirGapMm;
  const maleTopZ = maleShoulderZ + maleBackThickness;
  const maleStockPath = [
    { x: femaleOuterLeft, z: maleTopZ },
    { x: femaleOuterRight, z: maleTopZ },
    { x: femaleOuterRight, z: maleShoulderZ },
    ...([...geom.malePlugPolygon].reverse()),
    { x: femaleOuterLeft, z: maleShoulderZ },
  ];

  // Top air gap highlight strips on left & right shoulders (between Z = 0 and male shoulder)
  const showAirGapBand = isSeated && geom.effectiveTopAirGapMm > 0.02;
  const showGlueGap = isSeated && geom.glueGapPolygon.length >= 3;

  const calloutText = (() => {
    switch (activeZone) {
      case 'female':
        return `Female Pocket: ${fmtDim(geom.femaleDepthMm, displayUnit)} deep (${geom.bitAngleDeg}° walls, ${fmtDim(geom.femaleFloorHalfWidthMm * 2, displayUnit)} floor)`;
      case 'male':
        return `Flipped Male Plug: ${fmtDim(geom.malePlugDepthMm, displayUnit)} proud cut · outward offset +${fmtDim(geom.maleOutwardOffsetMm, displayUnit)}`;
      case 'glue':
        return `Glue Gap: ${fmtDim(geom.effectiveGlueGapMm, displayUnit)} reservoir below seated plug nose (Inlay − Mate)`;
      case 'air':
        return `Top Air Gap: ${fmtDim(geom.effectiveTopAirGapMm, displayUnit)} resaw/planing clearance above Z = 0.0`;
      case 'angle':
        return `V-Bit Angle: ${geom.bitAngleDeg}° included (${(geom.bitAngleDeg / 2).toFixed(1)}° wall slope) — must match on both cuts`;
      default:
        return isSeated
          ? `Seated at Z = 0.0 · Mate ${fmtDim(geom.mateDepthMm, displayUnit)} · Glue ${fmtDim(geom.effectiveGlueGapMm, displayUnit)} · Air ${fmtDim(geom.effectiveTopAirGapMm, displayUnit)}`
          : `Exploded view (${seatPercent}% seated) — drag slider to verify wall lock & gaps`;
    }
  })();

  const dimXRight = toX(femaleOuterRight) + (expanded ? 12 : 4);
  const dimXLeft = toX(femaleOuterLeft) - (expanded ? 12 : 4);

  return (
    <div className="space-y-2 rounded border border-slate-800 bg-slate-950/80 p-2.5">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold text-sky-300 flex items-center gap-1.5 whitespace-nowrap">
            <span>{expanded ? 'Inlay Mating Cross-Section' : 'Cross-Section'}</span>
            <span className="shrink-0 whitespace-nowrap rounded bg-slate-800 border border-slate-700 px-1 py-0.2 text-[9px] font-mono text-slate-300">
              {geom.bitAngleDeg}° V
            </span>
            {geom.isVPointed && (
              <span className="shrink-0 whitespace-nowrap rounded bg-indigo-950/80 border border-indigo-700/70 px-1 py-0.2 text-[9px] text-indigo-300">
                V-Point
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSeatPercent((p) => (p >= 98 ? 0 : 100))}
            className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-200 transition"
            title="Toggle between exploded preview and fully seated mating fit"
          >
            {isSeated ? 'Explode' : 'Seat'}
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 p-1 text-slate-300 hover:text-white transition"
              title={expanded ? 'Close enlarged diagram' : 'Expand interactive cross-section diagram'}
            >
              {expanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
            </button>
          )}
        </div>
      </div>

      {/* Interactive 2D SVG Cross-Section */}
      <div className="rounded border border-slate-800/90 bg-slate-900/90 ocf-blueprint-surface overflow-hidden">
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label="Prismatic V-carve inlay mating cross-section diagram"
          onMouseLeave={() => setActiveZone('none')}
        >
          <defs>
            <pattern
              id={`glue-hatch-${expanded ? 'lg' : 'sm'}`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1="0" y1="0" x2="0" y2="6" stroke="#38bdf8" strokeWidth="1.5" strokeOpacity="0.65" />
            </pattern>
            <pattern
              id={`air-hatch-${expanded ? 'lg' : 'sm'}`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-45)"
            >
              <line x1="0" y1="0" x2="0" y2="6" stroke="#fbbf24" strokeWidth="1.2" strokeOpacity="0.55" />
            </pattern>
          </defs>

          {/* Subtle Blueprint Grid */}
          <line
            x1={toX(0)}
            y1={padT}
            x2={toX(0)}
            y2={svgH - padB}
            stroke="#334155"
            strokeWidth="0.75"
            strokeDasharray="3 3"
          />

          {/* Top Air Gap Highlight Band (between Z = 0 and seated maple shoulder) */}
          {showAirGapBand && (
            <g
              onMouseEnter={() => setActiveZone('air')}
              onClick={() => setActiveZone((z) => (z === 'air' ? 'none' : 'air'))}
              className="cursor-pointer"
            >
              <rect
                x={toX(femaleOuterLeft)}
                y={toY(geom.effectiveTopAirGapMm)}
                width={toX(-geom.maleShoulderHalfWidthMm) - toX(femaleOuterLeft)}
                height={Math.max(0.5, toY(0) - toY(geom.effectiveTopAirGapMm))}
                fill={`url(#air-hatch-${expanded ? 'lg' : 'sm'})`}
                stroke={activeZone === 'air' ? '#fcd34d' : '#f59e0b'}
                strokeWidth={activeZone === 'air' ? 1.4 : 0.7}
                strokeOpacity="0.85"
              />
              <rect
                x={toX(geom.maleShoulderHalfWidthMm)}
                y={toY(geom.effectiveTopAirGapMm)}
                width={toX(femaleOuterRight) - toX(geom.maleShoulderHalfWidthMm)}
                height={Math.max(0.5, toY(0) - toY(geom.effectiveTopAirGapMm))}
                fill={`url(#air-hatch-${expanded ? 'lg' : 'sm'})`}
                stroke={activeZone === 'air' ? '#fcd34d' : '#f59e0b'}
                strokeWidth={activeZone === 'air' ? 1.4 : 0.7}
                strokeOpacity="0.85"
              />
            </g>
          )}

          {/* Glue Gap Reservoir (under seated male plug nose) */}
          {showGlueGap && (
            <polygon
              points={ptsToAttr(geom.glueGapPolygon)}
              fill={`url(#glue-hatch-${expanded ? 'lg' : 'sm'})`}
              stroke={activeZone === 'glue' ? '#7dd3fc' : '#38bdf8'}
              strokeWidth={activeZone === 'glue' ? 1.6 : 0.9}
              onMouseEnter={() => setActiveZone('glue')}
              onClick={() => setActiveZone((z) => (z === 'glue' ? 'none' : 'glue'))}
              className="cursor-pointer"
            />
          )}

          {/* Female Base Board (Dark Walnut) */}
          <polygon
            points={ptsToAttr(femaleStockPath)}
            fill="#6b442a"
            stroke={activeZone === 'female' ? '#38bdf8' : '#b4835a'}
            strokeWidth={activeZone === 'female' ? 1.8 : 1.1}
            onMouseEnter={() => setActiveZone('female')}
            onClick={() => setActiveZone((z) => (z === 'female' ? 'none' : 'female'))}
            className="cursor-pointer"
          />

          {/* Highlighted Female V-Walls */}
          <polyline
            points={ptsToAttr(geom.femaleCavityPolygon)}
            fill="none"
            stroke={activeZone === 'angle' || activeZone === 'female' ? '#38bdf8' : '#f59e0b'}
            strokeWidth={activeZone === 'angle' ? 2.2 : 1.3}
            strokeOpacity="0.9"
            onMouseEnter={() => setActiveZone('angle')}
            className="cursor-pointer"
          />

          {/* Flipped Male Plug + Backing Stock (Light Maple) */}
          <polygon
            points={ptsToAttr(maleStockPath, liftMm)}
            fill="#d9b27c"
            fillOpacity={0.94}
            stroke={activeZone === 'male' ? '#38bdf8' : '#fef3c7'}
            strokeWidth={activeZone === 'male' ? 1.8 : 1.1}
            onMouseEnter={() => setActiveZone('male')}
            onClick={() => setActiveZone((z) => (z === 'male' ? 'none' : 'male'))}
            className="cursor-pointer"
          />

          {/* Z = 0.0 Show Surface / Flush-Plane Datum Line */}
          <line
            x1={toX(femaleOuterLeft) - 4}
            y1={toY(0)}
            x2={toX(femaleOuterRight) + 4}
            y2={toY(0)}
            stroke="#34d399"
            strokeWidth="1"
            strokeDasharray="4 3"
          />

          {/* Inline Stock Labels */}
          <text
            x={toX(femaleOuterLeft) + 5}
            y={toY(maleTopZ + liftMm) + (expanded ? 14 : 10)}
            fill="#451a03"
            fontSize={expanded ? 11 : 8.5}
            fontWeight="600"
            className="pointer-events-none"
          >
            Male Plug (Flipped)
          </text>
          <text
            x={toX(femaleOuterLeft) + 5}
            y={toY(-femaleBaseThickness) - (expanded ? 6 : 4)}
            fill="#fde68a"
            fontSize={expanded ? 11 : 8.5}
            fontWeight="600"
            className="pointer-events-none"
          >
            Female Base Board
          </text>
          <text
            x={toX(femaleOuterRight) - 4}
            y={toY(0) - 3}
            textAnchor="end"
            fill="#6ee7b7"
            fontSize={expanded ? 10 : 8}
            fontFamily="monospace"
            className="pointer-events-none"
          >
            Z=0.0
          </text>

          {/* Center Gap Badges inside Cavity when Seated */}
          {showGlueGap && toY(-geom.femaleDepthMm) - toY(-geom.mateDepthMm) >= 8 && (
            <text
              x={toX(0)}
              y={(toY(-geom.mateDepthMm) + toY(-geom.femaleDepthMm)) / 2 + 3}
              textAnchor="middle"
              fill="#e0f2fe"
              fontSize={expanded ? 10 : 7.5}
              fontWeight="600"
              className="pointer-events-none"
            >
              Glue {fmtDim(geom.effectiveGlueGapMm, displayUnit)}
            </text>
          )}

          {/* Expanded CAD Dimension Callout Lines (Left & Right Margins) */}
          {expanded && (
            <g fontSize="10" fontFamily="monospace">
              {/* Left side: Female Inlay Depth */}
              <line x1={dimXLeft} y1={toY(0)} x2={dimXLeft} y2={toY(-geom.femaleDepthMm)} stroke="#94a3b8" strokeWidth="1" />
              <line x1={dimXLeft - 3} y1={toY(0)} x2={dimXLeft + 3} y2={toY(0)} stroke="#94a3b8" strokeWidth="1" />
              <line x1={dimXLeft - 3} y1={toY(-geom.femaleDepthMm)} x2={dimXLeft + 3} y2={toY(-geom.femaleDepthMm)} stroke="#94a3b8" strokeWidth="1" />
              <text
                x={dimXLeft - 5}
                y={(toY(0) + toY(-geom.femaleDepthMm)) / 2 + 3}
                textAnchor="end"
                fill="#cbd5e1"
              >
                {fmtDim(geom.femaleDepthMm, displayUnit)}
              </text>

              {/* Right side: Top Air Gap */}
              {showAirGapBand && (
                <>
                  <line x1={dimXRight} y1={toY(0)} x2={dimXRight} y2={toY(geom.effectiveTopAirGapMm)} stroke="#fbbf24" strokeWidth="1.2" />
                  <line x1={dimXRight - 3} y1={toY(0)} x2={dimXRight + 3} y2={toY(0)} stroke="#fbbf24" strokeWidth="1.2" />
                  <line x1={dimXRight - 3} y1={toY(geom.effectiveTopAirGapMm)} x2={dimXRight + 3} y2={toY(geom.effectiveTopAirGapMm)} stroke="#fbbf24" strokeWidth="1.2" />
                  <text
                    x={dimXRight + 7}
                    y={(toY(0) + toY(geom.effectiveTopAirGapMm)) / 2 + 3}
                    fill="#fcd34d"
                  >
                    Air {fmtDim(geom.effectiveTopAirGapMm, displayUnit)}
                  </text>
                </>
              )}

              {/* Right side: Glue Gap (with subtle horizontal extension guides from cavity floor) */}
              {showGlueGap && (
                <>
                  <line
                    x1={toX(geom.maleNoseHalfWidthMm)}
                    y1={toY(-geom.mateDepthMm)}
                    x2={dimXRight - 3}
                    y2={toY(-geom.mateDepthMm)}
                    stroke="#38bdf8"
                    strokeWidth="0.7"
                    strokeDasharray="2 3"
                    strokeOpacity="0.45"
                  />
                  <line
                    x1={toX(geom.femaleFloorHalfWidthMm)}
                    y1={toY(-geom.femaleDepthMm)}
                    x2={dimXRight - 3}
                    y2={toY(-geom.femaleDepthMm)}
                    stroke="#38bdf8"
                    strokeWidth="0.7"
                    strokeDasharray="2 3"
                    strokeOpacity="0.45"
                  />
                  <line x1={dimXRight} y1={toY(-geom.mateDepthMm)} x2={dimXRight} y2={toY(-geom.femaleDepthMm)} stroke="#38bdf8" strokeWidth="1.2" />
                  <line x1={dimXRight - 3} y1={toY(-geom.mateDepthMm)} x2={dimXRight + 3} y2={toY(-geom.mateDepthMm)} stroke="#38bdf8" strokeWidth="1.2" />
                  <line x1={dimXRight - 3} y1={toY(-geom.femaleDepthMm)} x2={dimXRight + 3} y2={toY(-geom.femaleDepthMm)} stroke="#38bdf8" strokeWidth="1.2" />
                  <text
                    x={dimXRight + 7}
                    y={(toY(-geom.mateDepthMm) + toY(-geom.femaleDepthMm)) / 2 + 3}
                    fill="#7dd3fc"
                  >
                    Glue {fmtDim(geom.effectiveGlueGapMm, displayUnit)}
                  </text>
                </>
              )}
            </g>
          )}
        </svg>
      </div>

      {/* Interactive Mating Slider & Feature Width Scrubbing */}
      <div className={`grid ${expanded ? 'grid-cols-2 gap-4' : 'grid-cols-1 gap-2'}`}>
        <label className="flex items-center gap-2 text-[10px] text-slate-400">
          <span className="shrink-0">Fit</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={seatPercent}
            onChange={(e) => setSeatPercent(Number(e.target.value))}
            aria-label="Inlay seating position"
            className="flex-1 accent-sky-500 h-1.5"
          />
          <span className="w-12 text-right font-mono text-slate-300">
            {isSeated ? 'Seated' : `${seatPercent}%`}
          </span>
        </label>

        {expanded && (
          <label className="flex items-center gap-2 text-[10px] text-slate-400">
            <span className="shrink-0">Stroke Width</span>
            <input
              type="range"
              min={2}
              max={24}
              step={0.5}
              value={customWidthMm ?? geom.featureWidthMm}
              onChange={(e) => setCustomWidthMm(Number(e.target.value))}
              aria-label="Sample feature stroke width"
              className="flex-1 accent-amber-500 h-1.5"
            />
            <span className="w-16 text-right font-mono text-slate-300">
              {fmtDim(geom.featureWidthMm, displayUnit)}
            </span>
          </label>
        )}
      </div>

      {/* Interactive Legend / Hover Pills */}
      <div className="flex flex-wrap gap-1 text-[10px]">
        {(
          [
            { id: 'female', label: `Pocket ${fmtDim(geom.femaleDepthMm, displayUnit)}`, cls: 'border-amber-800/70 bg-amber-950/40 text-amber-200' },
            { id: 'male', label: `Plug ${fmtDim(geom.malePlugDepthMm, displayUnit)}`, cls: 'border-yellow-700/60 bg-yellow-950/30 text-yellow-200' },
            { id: 'glue', label: `Glue ${fmtDim(geom.effectiveGlueGapMm, displayUnit)}`, cls: 'border-sky-700/70 bg-sky-950/40 text-sky-200' },
            { id: 'air', label: `Air ${fmtDim(geom.effectiveTopAirGapMm, displayUnit)}`, cls: 'border-amber-600/70 bg-amber-950/40 text-amber-300' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onMouseEnter={() => setActiveZone(item.id)}
            onMouseLeave={() => setActiveZone('none')}
            onClick={() => setActiveZone((z) => (z === item.id ? 'none' : item.id))}
            className={`rounded border px-1.5 py-0.5 font-mono transition ${item.cls} ${
              activeZone === item.id ? 'ring-1 ring-sky-400' : 'opacity-90 hover:opacity-100'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Live Callout Readout */}
      <div className="rounded bg-slate-900/80 border border-slate-800/80 px-2 py-1 text-[10px] text-slate-300 leading-snug">
        {calloutText}
      </div>

      {/* Live Fit / Depth-Clamp Warnings */}
      {geom.warnings.length > 0 && (
        <div className="space-y-1">
          {geom.warnings.map((w) => (
            <div
              key={w}
              className="flex items-start gap-1.5 rounded border border-amber-700/60 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-200"
            >
              <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5 text-amber-400" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
