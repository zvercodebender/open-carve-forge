import { Font, parse } from 'opentype.js';
import { computeJob } from '../cam/engine';
import { BitmapTraceParams, traceBitmapToContours } from '../cam/importers/bitmap';
import { getBuiltinCncFont } from '../cam/importers/builtinFont';
import {
  CxfFont,
  cxfFontToContours,
  getBuiltinStickFont,
  parseCxfFont,
} from '../cam/importers/cxf';
import { parseDxf } from '../cam/importers/dxf';
import { HeightmapLoadOptions, parseHeightmapBuffer } from '../cam/importers/heightmap';
import { fitContoursToStock, parseSvgToContours } from '../cam/importers/svg';
import { fontToContours } from '../cam/importers/text';
import { simulateStockCarving, ToolSegmentBatch } from '../cam/simulation';
import {
  Contour2D,
  HeightmapGrid,
  JobConfig,
  PerStepToolpathFile,
  PreFlightSummary,
  TextEngravingParams,
  ToolpathToolMeta,
} from '../cam/types';

export type WorkerRequest =
  | {
      type?: 'compute';
      requestId: number;
      job: JobConfig;
      includeSimulation?: boolean;
    }
  | {
      type: 'import_svg';
      requestId: number;
      svgText: string;
      stockWidthMm: number;
      stockHeightMm: number;
      marginMm?: number;
      curveToleranceMm?: number;
    }
  | {
      type: 'import_dxf';
      requestId: number;
      dxfText: string;
      stockWidthMm: number;
      stockHeightMm: number;
      marginMm?: number;
      curveToleranceMm?: number;
      joinToleranceMm?: number;
    }
  | {
      type: 'trace_bitmap';
      requestId: number;
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      params: Partial<BitmapTraceParams>;
      stockWidthMm: number;
      stockHeightMm: number;
    }
  | {
      type: 'import_heightmap';
      requestId: number;
      fileBuffer: ArrayBuffer;
      options: HeightmapLoadOptions;
    }
  | {
      type: 'load_font';
      requestId: number;
      fontBuffer?: ArrayBuffer | null;
      cxfText?: string;
      cxfFilename?: string;
      builtinPreset?: 'block' | 'hershey_stick';
    }
  | {
      type: 'render_text';
      requestId: number;
      params: TextEngravingParams;
      stockWidthMm: number;
      stockHeightMm: number;
    };

export type WorkerResponse =
  | {
      type: 'compute_result';
      requestId: number;
      vertexBuffer: Float32Array;
      moveTypeBuffer: Uint8Array;
      toolIndexBuffer: Uint8Array;
      toolPalette: ToolpathToolMeta[];
      gcode: string;
      estimatedSeconds: number;
      stepFiles?: Array<Omit<PerStepToolpathFile, 'segments'>>;
      preflight?: PreFlightSummary;
      simWidth?: number;
      simHeight?: number;
      simHeights?: Float32Array;
      /** Per-tool carved stock heightfields aligned to `toolPalette` (populated for multi-bit jobs). */
      perToolSimHeights?: Float32Array[];
    }
  | {
      type: 'svg_imported';
      requestId: number;
      contours: Contour2D[];
      error?: string;
    }
  | {
      type: 'dxf_imported';
      requestId: number;
      contours: Contour2D[];
      unitName?: string;
      layers?: string[];
      error?: string;
    }
  | {
      type: 'bitmap_traced';
      requestId: number;
      contours: Contour2D[];
      error?: string;
    }
  | {
      type: 'heightmap_imported';
      requestId: number;
      grid?: HeightmapGrid;
      format?: 'png' | 'tiff';
      sourceWidth?: number;
      sourceHeight?: number;
      bitDepth?: number;
      channels?: number;
      error?: string;
    }
  | {
      type: 'font_loaded';
      requestId: number;
      fontFamily: string;
      isSingleLine?: boolean;
      error?: string;
    }
  | {
      type: 'text_rendered';
      requestId: number;
      contours: Contour2D[];
      fontFamily: string;
      isSingleLine?: boolean;
      error?: string;
    };

let activeFont: Font | null = null;
let activeCxfFont: CxfFont | null = null;
let useSingleLineFont = false;

function resolveActiveFontMeta(): { fontFamily: string; isSingleLine: boolean } {
  if (useSingleLineFont) {
    const cxf = activeCxfFont ?? getBuiltinStickFont();
    return { fontFamily: cxf.name, isSingleLine: true };
  }
  const font = activeFont ?? getBuiltinCncFont();
  const fontFamily =
    font.names?.fontFamily?.en ??
    Object.values(font.names?.fontFamily ?? {})[0] ??
    'OpenCarveForge Block';
  return { fontFamily, isSingleLine: false };
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'load_font') {
    try {
      if (msg.builtinPreset === 'hershey_stick') {
        activeCxfFont = getBuiltinStickFont();
        useSingleLineFont = true;
      } else if (msg.builtinPreset === 'block') {
        activeFont = null;
        useSingleLineFont = false;
      } else if (typeof msg.cxfText === 'string') {
        const fallbackName = msg.cxfFilename
          ? msg.cxfFilename.replace(/\.cxf$/i, '')
          : 'Custom CXF Stick';
        const parsed = parseCxfFont(msg.cxfText, fallbackName);
        if (parsed.glyphs.size === 0) {
          throw new Error('No readable glyphs found in .cxf font file.');
        }
        activeCxfFont = parsed;
        useSingleLineFont = true;
      } else {
        activeFont = msg.fontBuffer ? parse(msg.fontBuffer) : null;
        useSingleLineFont = false;
      }

      const { fontFamily, isSingleLine } = resolveActiveFontMeta();
      const response: WorkerResponse = {
        type: 'font_loaded',
        requestId: msg.requestId,
        fontFamily,
        isSingleLine,
      };
      self.postMessage(response);
    } catch (err) {
      const { fontFamily, isSingleLine } = resolveActiveFontMeta();
      const response: WorkerResponse = {
        type: 'font_loaded',
        requestId: msg.requestId,
        fontFamily,
        isSingleLine,
        error: err instanceof Error ? err.message : 'Failed to parse font file.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'render_text') {
    try {
      const { fontFamily, isSingleLine } = resolveActiveFontMeta();
      const contours = isSingleLine
        ? cxfFontToContours(
            activeCxfFont ?? getBuiltinStickFont(),
            msg.params,
            msg.stockWidthMm,
            msg.stockHeightMm
          )
        : fontToContours(
            activeFont ?? getBuiltinCncFont(),
            msg.params,
            msg.stockWidthMm,
            msg.stockHeightMm
          );
      const response: WorkerResponse = {
        type: 'text_rendered',
        requestId: msg.requestId,
        contours,
        fontFamily,
        isSingleLine,
        error: contours.length === 0 ? 'No renderable glyphs found for text.' : undefined,
      };
      self.postMessage(response);
    } catch (err) {
      const { fontFamily, isSingleLine } = resolveActiveFontMeta();
      const response: WorkerResponse = {
        type: 'text_rendered',
        requestId: msg.requestId,
        contours: [],
        fontFamily,
        isSingleLine,
        error: err instanceof Error ? err.message : 'Failed to generate text contours.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'import_heightmap') {
    try {
      const decoded = parseHeightmapBuffer(msg.fileBuffer, msg.options);
      const response: WorkerResponse = {
        type: 'heightmap_imported',
        requestId: msg.requestId,
        grid: decoded.grid,
        format: decoded.format,
        sourceWidth: decoded.sourceWidth,
        sourceHeight: decoded.sourceHeight,
        bitDepth: decoded.bitDepth,
        channels: decoded.channels,
      };
      self.postMessage(response, { transfer: [decoded.grid.data.buffer] });
    } catch (err) {
      const response: WorkerResponse = {
        type: 'heightmap_imported',
        requestId: msg.requestId,
        error: err instanceof Error ? err.message : 'Failed to decode heightmap file.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'import_dxf') {
    try {
      const parsed = parseDxf(msg.dxfText, {
        curveToleranceMm: msg.curveToleranceMm ?? 0.05,
        joinToleranceMm: msg.joinToleranceMm ?? 0.05,
      });
      const fitted = fitContoursToStock(
        parsed.contours,
        msg.stockWidthMm,
        msg.stockHeightMm,
        msg.marginMm ?? 10
      );
      const response: WorkerResponse = {
        type: 'dxf_imported',
        requestId: msg.requestId,
        contours: fitted,
        unitName: parsed.unitName,
        layers: parsed.layers,
        error: fitted.length === 0 ? 'No supported DXF geometry found.' : undefined,
      };
      self.postMessage(response);
    } catch (err) {
      const response: WorkerResponse = {
        type: 'dxf_imported',
        requestId: msg.requestId,
        contours: [],
        error: err instanceof Error ? err.message : 'Failed to parse DXF.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'trace_bitmap') {
    try {
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const contours = traceBitmapToContours(
        { width: msg.width, height: msg.height, data: rgba, format: 'rgba' },
        msg.params,
        msg.stockWidthMm,
        msg.stockHeightMm
      );
      const response: WorkerResponse = {
        type: 'bitmap_traced',
        requestId: msg.requestId,
        contours,
        error:
          contours.length === 0
            ? 'No closed contours found — try adjusting the threshold or invert toggle.'
            : undefined,
      };
      self.postMessage(response);
    } catch (err) {
      const response: WorkerResponse = {
        type: 'bitmap_traced',
        requestId: msg.requestId,
        contours: [],
        error: err instanceof Error ? err.message : 'Failed to trace bitmap.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'import_svg') {
    try {
      const parsed = parseSvgToContours(msg.svgText, msg.curveToleranceMm ?? 0.05);
      const fitted = fitContoursToStock(
        parsed,
        msg.stockWidthMm,
        msg.stockHeightMm,
        msg.marginMm ?? 10
      );
      const response: WorkerResponse = {
        type: 'svg_imported',
        requestId: msg.requestId,
        contours: fitted,
        error: fitted.length === 0 ? 'No supported SVG geometry found.' : undefined,
      };
      self.postMessage(response);
    } catch (err) {
      const response: WorkerResponse = {
        type: 'svg_imported',
        requestId: msg.requestId,
        contours: [],
        error: err instanceof Error ? err.message : 'Failed to parse SVG.',
      };
      self.postMessage(response);
    }
    return;
  }

  const { requestId, job, includeSimulation = true } = msg;
  const result = computeJob(job);

  const transfers: Transferable[] = [
    result.vertexBuffer.buffer,
    result.moveTypeBuffer.buffer,
    result.toolIndexBuffer.buffer,
  ];

  let simWidth: number | undefined;
  let simHeight: number | undefined;
  let simHeights: Float32Array | undefined;
  let perToolSimHeights: Float32Array[] | undefined;

  if (includeSimulation) {
    const batches: ToolSegmentBatch[] =
      result.stepFiles && result.stepFiles.length > 0
        ? result.stepFiles.map((sf) => {
            const fromOp = job.operations?.find((op) => op.id === sf.stepId)?.tool;
            const fromClearance =
              job.clearanceTool && sf.toolId === job.clearanceTool.id
                ? job.clearanceTool
                : undefined;
            const fromPalette = result.toolPalette.find((tp) => tp.toolId === sf.toolId)?.tool;
            return { tool: fromOp ?? fromClearance ?? fromPalette ?? job.tool, segments: sf.segments };
          })
        : [{ tool: job.tool, segments: result.segments }];

    if (result.toolPalette.length > 1) {
      // Simulate each distinct tool once and composite combined heights via exact element-wise min.
      // Total segment work equals combined simulation, enabling instant per-tool 3D wood filtering.
      const toolHeights: Float32Array[] = [];
      for (const meta of result.toolPalette) {
        const toolBatches = batches.filter((b) => b.tool.id === meta.toolId);
        const toolSim = simulateStockCarving(job, toolBatches, 160);
        simWidth = toolSim.width;
        simHeight = toolSim.height;
        toolHeights.push(toolSim.heights);
        transfers.push(toolSim.heights.buffer);
      }
      if (toolHeights.length > 0) {
        const combined = new Float32Array(toolHeights[0].length);
        combined.set(toolHeights[0]);
        for (let t = 1; t < toolHeights.length; t++) {
          const h = toolHeights[t];
          for (let i = 0; i < combined.length; i++) {
            if (h[i] < combined[i]) combined[i] = h[i];
          }
        }
        simHeights = combined;
        perToolSimHeights = toolHeights;
        transfers.push(combined.buffer);
      }
    } else {
      const sim = simulateStockCarving(job, batches, 160);
      simWidth = sim.width;
      simHeight = sim.height;
      simHeights = sim.heights;
      transfers.push(sim.heights.buffer);
    }
  }

  const response: WorkerResponse = {
    type: 'compute_result',
    requestId,
    vertexBuffer: result.vertexBuffer,
    moveTypeBuffer: result.moveTypeBuffer,
    toolIndexBuffer: result.toolIndexBuffer,
    toolPalette: result.toolPalette,
    gcode: result.gcode,
    estimatedSeconds: result.estimatedSeconds,
    stepFiles: result.stepFiles?.map(({ segments: _segs, ...meta }) => meta),
    preflight: result.preflight,
    simWidth,
    simHeight,
    simHeights,
    perToolSimHeights,
  };

  self.postMessage(response, { transfer: transfers });
};
