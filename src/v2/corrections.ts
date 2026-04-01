/**
 * Conservative Sharp-based auto-corrections for fixable-tier assessments.
 */

import { getSharp } from './preprocess';
import type { AssessmentContext, CorrectionId, DimensionResult } from './types';

const ORDER: CorrectionId[] = ['autoContrast', 'brightnessNormalise', 'cropAdjust'];

const JPEG_OPTS = { quality: 92, mozjpeg: true } as const;

function metricsFrom(dimensions: DimensionResult[]): {
  contrastSpread: number;
  faceMeanLuminance: number;
  centerOffset: number;
  minMargin: number;
} {
  const t = dimensions.find((d) => d.dimension === 'technical');
  const l = dimensions.find((d) => d.dimension === 'lighting');
  const f = dimensions.find((d) => d.dimension === 'framing');
  return {
    contrastSpread: Number(t?.metrics.contrastSpread ?? 0),
    faceMeanLuminance: Number(l?.metrics.faceMeanLuminance ?? 128),
    centerOffset: Number(f?.metrics.centerOffset ?? 0),
    minMargin: Number(f?.metrics.minMargin ?? 0),
  };
}

export async function applyCorrections(
  jpegBuffer: Buffer,
  ids: CorrectionId[],
  dimensions: DimensionResult[],
  frameCtx: Pick<AssessmentContext, 'faceBbox' | 'imgW' | 'imgH'>,
): Promise<{ buffer: Buffer; applied: CorrectionId[] }> {
  const Sharp = getSharp();
  const m = metricsFrom(dimensions);
  const applied: CorrectionId[] = [];
  let buf = jpegBuffer;

  for (const id of ORDER) {
    if (!ids.includes(id)) continue;

    if (id === 'autoContrast') {
      if (m.contrastSpread < 90) {
        buf = await Sharp(buf).clahe({ width: 64, height: 64 }).jpeg(JPEG_OPTS).toBuffer();
        applied.push(id);
      }
    } else if (id === 'brightnessNormalise') {
      const mean = m.faceMeanLuminance;
      const low = 108;
      const high = 148;
      const target = 128;
      if (mean < low || mean > high) {
        const factor = Math.max(0.82, Math.min(1.18, target / Math.max(1, mean)));
        buf = await Sharp(buf).modulate({ brightness: factor }).jpeg(JPEG_OPTS).toBuffer();
        applied.push(id);
      }
    } else if (id === 'cropAdjust') {
      if (m.centerOffset > 0.08 && m.minMargin >= 0.08) {
        const meta = await Sharp(buf).metadata();
        const iw = meta.width ?? frameCtx.imgW;
        const ih = meta.height ?? frameCtx.imgH;
        if (iw > 80 && ih > 80) {
          const { faceBbox } = frameCtx;
          const faceCx = (faceBbox.xMin + faceBbox.xMax) / 2;
          const delta = 0.5 - faceCx;
          const maxNudge = Math.min(iw * 0.04, m.minMargin * iw * 0.45);
          const shiftPx = Math.round(Math.sign(delta) * Math.min(Math.abs(delta) * iw * 0.35, maxNudge));
          const cropW = Math.floor(iw * 0.98);
          const cropH = Math.floor(ih * 0.98);
          let left = Math.floor((iw - cropW) / 2 + shiftPx);
          left = Math.max(0, Math.min(left, iw - cropW));
          const top = Math.max(0, Math.floor((ih - cropH) / 2));
          buf = await Sharp(buf)
            .extract({ left, top, width: cropW, height: cropH })
            .resize(iw, ih)
            .jpeg(JPEG_OPTS)
            .toBuffer();
          applied.push(id);
        }
      }
    }
  }

  return { buffer: buf, applied };
}
