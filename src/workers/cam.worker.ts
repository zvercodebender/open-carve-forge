import { computeJob } from '../cam/engine';
import { fitContoursToStock, parseSvgToContours } from '../cam/importers/svg';
import { Contour2D, JobConfig, PerStepToolpathFile } from '../cam/types';

export type WorkerRequest =
  | {
      type?: 'compute';
      requestId: number;
      job: JobConfig;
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

  const { requestId, job } = msg;
  const result = computeJob(job);

  const response: WorkerResponse = {
    type: 'compute_result',
    requestId,
    vertexBuffer: result.vertexBuffer,
    moveTypeBuffer: result.moveTypeBuffer,
    gcode: result.gcode,
    estimatedSeconds: result.estimatedSeconds,
    stepFiles: result.stepFiles?.map(({ segments: _segs, ...meta }) => meta),
  };

  self.postMessage(response, {
    transfer: [result.vertexBuffer.buffer, result.moveTypeBuffer.buffer],
  });
};
