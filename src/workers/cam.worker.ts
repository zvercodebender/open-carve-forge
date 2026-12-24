import { Font, parse } from 'opentype.js';
import { computeJob } from '../cam/engine';
import { BitmapTraceParams, traceBitmapToContours } from '../cam/importers/bitmap';
import { getBuiltinCncFont } from '../cam/importers/builtinFont';
import { parseDxf } from '../cam/importers/dxf';
import { fitContoursToStock, parseSvgToContours } from '../cam/importers/svg';
import { fontToContours } from '../cam/importers/text';
import { simulateStockCarving, ToolSegmentBatch } from '../cam/simulation';
import {
  Contour2D,
  JobConfig,
  PerStepToolpathFile,
  TextEngravingParams,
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
      type: 'load_font';
      requestId: number;
      fontBuffer: ArrayBuffer | null;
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
      gcode: string;
      estimatedSeconds: number;
      stepFiles?: Array<Omit<PerStepToolpathFile, 'segments'>>;
      simWidth?: number;
      simHeight?: number;
      simHeights?: Float32Array;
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
      type: 'font_loaded';
      requestId: number;
      fontFamily: string;
      error?: string;
    }
  | {
      type: 'text_rendered';
      requestId: number;
      contours: Contour2D[];
      fontFamily: string;
      error?: string;
    };

let activeFont: Font | null = null;

function resolveActiveFont(): { font: Font; fontFamily: string } {
  const font = activeFont ?? getBuiltinCncFont();
  const fontFamily =
    font.names?.fontFamily?.en ??
    Object.values(font.names?.fontFamily ?? {})[0] ??
    'OpenCarveForge Block';
  return { font, fontFamily };
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'load_font') {
    try {
      activeFont = msg.fontBuffer ? parse(msg.fontBuffer) : null;
      const { fontFamily } = resolveActiveFont();
      const response: WorkerResponse = {
        type: 'font_loaded',
        requestId: msg.requestId,
        fontFamily,
      };
      self.postMessage(response);
    } catch (err) {
      const response: WorkerResponse = {
        type: 'font_loaded',
        requestId: msg.requestId,
        fontFamily: resolveActiveFont().fontFamily,
        error: err instanceof Error ? err.message : 'Failed to parse font file.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'render_text') {
    try {
      const { font, fontFamily } = resolveActiveFont();
      const contours = fontToContours(font, msg.params, msg.stockWidthMm, msg.stockHeightMm);
      const response: WorkerResponse = {
        type: 'text_rendered',
        requestId: msg.requestId,
        contours,
        fontFamily,
        error: contours.length === 0 ? 'No renderable glyphs found for text.' : undefined,
      };
      self.postMessage(response);
    } catch (err) {
      const response: WorkerResponse = {
        type: 'text_rendered',
        requestId: msg.requestId,
        contours: [],
        fontFamily: resolveActiveFont().fontFamily,
        error: err instanceof Error ? err.message : 'Failed to generate text contours.',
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
  ];

  let simWidth: number | undefined;
  let simHeight: number | undefined;
  let simHeights: Float32Array | undefined;

  if (includeSimulation) {
    const batches: ToolSegmentBatch[] =
      result.stepFiles && result.stepFiles.length > 0
        ? result.stepFiles.map((sf) => {
            const fromOp = job.operations?.find((op) => op.id === sf.stepId)?.tool;
            const fromClearance =
              job.clearanceTool && sf.toolId === job.clearanceTool.id
                ? job.clearanceTool
                : undefined;
            return { tool: fromOp ?? fromClearance ?? job.tool, segments: sf.segments };
          })
        : [{ tool: job.tool, segments: result.segments }];

    const sim = simulateStockCarving(job, batches, 160);
    simWidth = sim.width;
    simHeight = sim.height;
    simHeights = sim.heights;
    transfers.push(sim.heights.buffer);
  }

  const response: WorkerResponse = {
    type: 'compute_result',
    requestId,
    vertexBuffer: result.vertexBuffer,
    moveTypeBuffer: result.moveTypeBuffer,
    gcode: result.gcode,
    estimatedSeconds: result.estimatedSeconds,
    stepFiles: result.stepFiles?.map(({ segments: _segs, ...meta }) => meta),
    simWidth,
    simHeight,
    simHeights,
  };

  self.postMessage(response, { transfer: transfers });
};
