import { computeJob } from '../cam/engine';
import { fitContoursToStock, parseSvgToContours } from '../cam/importers/svg';
import { simulateStockCarving, ToolSegmentBatch } from '../cam/simulation';
import { Contour2D, JobConfig, PerStepToolpathFile } from '../cam/types';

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
    };

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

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
