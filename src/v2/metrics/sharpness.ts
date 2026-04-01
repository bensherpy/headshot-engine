/**
 * Sharpness dimension: Laplacian variance + Sobel acutance + microtexture.
 * All measured on the resolution-normalized face ROI for consistency.
 */

import type { AssessmentContext, DimensionResult } from '../types';

/** Laplacian variance (3x3 kernel) — higher = sharper. */
function laplacianVariance(data: Buffer, w: number, h: number): number {
  const kernel = [0, -1, 0, -1, 4, -1, 0, -1, 0];
  const out: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let v = 0;
      let ki = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          v += (data[(y + dy) * w + (x + dx)] ?? 0) * kernel[ki++];
        }
      }
      out.push(v * v);
    }
  }
  if (out.length === 0) return 0;
  const mean = out.reduce((a, b) => a + b, 0) / out.length;
  return out.reduce((a, b) => a + (b - mean) ** 2, 0) / out.length;
}

/** Sobel gradient magnitude — higher = sharper edges. */
function sobelAcutance(data: Buffer, w: number, h: number): number {
  const sobelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
  const sobelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
  let sum = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let gx = 0, gy = 0, ki = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = data[(y + dy) * w + (x + dx)] ?? 0;
          gx += v * sobelX[ki];
          gy += v * sobelY[ki];
          ki++;
        }
      }
      sum += Math.sqrt(gx * gx + gy * gy);
      count++;
    }
  }
  return count ? sum / count : 0;
}

/** Microtexture: 8-neighbor high-pass energy. Higher = more fine detail (good). */
function microtexture(data: Buffer, w: number, h: number): number {
  let sum = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const c = data[y * w + x];
      const hp = 8 * c
        - data[(y - 1) * w + x] - data[(y + 1) * w + x]
        - data[y * w + (x + 1)] - data[y * w + (x - 1)]
        - data[(y - 1) * w + (x + 1)] - data[(y - 1) * w + (x - 1)]
        - data[(y + 1) * w + (x + 1)] - data[(y + 1) * w + (x - 1)];
      sum += Math.abs(hp);
      count++;
    }
  }
  return count ? (sum / count) / 255 : 0;
}

/** Piecewise linear interpolation, clamped to [0, 100]. */
function mapToScore(x: number, points: { x: number; y: number }[]): number {
  if (x <= points[0].x) return Math.max(0, Math.min(100, points[0].y));
  if (x >= points[points.length - 1].x) return Math.max(0, Math.min(100, points[points.length - 1].y));
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (x >= a.x && x <= b.x) {
      const t = b.x - a.x > 0 ? (x - a.x) / (b.x - a.x) : 0;
      return Math.max(0, Math.min(100, a.y + t * (b.y - a.y)));
    }
  }
  return Math.max(0, Math.min(100, points[points.length - 1].y));
}

// Breakpoints: raw metric → 0–100 score (higher = worse)
// Laplacian variance is compensated for face median luminance
const LAP_BREAKPOINTS = [
  { x: 500, y: 95 }, { x: 2000, y: 75 }, { x: 8000, y: 50 },
  { x: 30000, y: 25 }, { x: 100000, y: 10 }, { x: 500000, y: 0 },
];

const ACUTANCE_BREAKPOINTS = [
  { x: 5, y: 95 }, { x: 15, y: 70 }, { x: 30, y: 45 },
  { x: 50, y: 20 }, { x: 80, y: 5 }, { x: 120, y: 0 },
];

const MICROTEXTURE_BREAKPOINTS = [
  { x: 0, y: 100 }, { x: 0.02, y: 80 }, { x: 0.05, y: 55 },
  { x: 0.10, y: 30 }, { x: 0.20, y: 10 }, { x: 0.40, y: 0 },
];

export function assessSharpness(ctx: AssessmentContext): DimensionResult {
  const { normRoiGray, normRoiW, normRoiH, faceMedianLuminance } = ctx;

  const rawLap = laplacianVariance(normRoiGray, normRoiW, normRoiH);
  // Compensate for skin tone: darker faces have lower absolute variance
  // Normalize relative to median luminance (128 is neutral)
  const lumFactor = Math.max(0.5, faceMedianLuminance / 128);
  const adjustedLap = rawLap / (lumFactor * lumFactor);

  const rawAcutance = sobelAcutance(normRoiGray, normRoiW, normRoiH);
  const adjustedAcutance = rawAcutance / lumFactor;

  const rawMicro = microtexture(normRoiGray, normRoiW, normRoiH);

  const lapScore = mapToScore(adjustedLap, LAP_BREAKPOINTS);
  const acutanceScore = mapToScore(adjustedAcutance, ACUTANCE_BREAKPOINTS);
  const microScore = mapToScore(rawMicro, MICROTEXTURE_BREAKPOINTS);

  // Weighted combination
  const rawScore = lapScore * 0.45 + acutanceScore * 0.30 + microScore * 0.25;

  let evidence: string;
  if (rawScore < 25) evidence = 'Image is sharp with good detail.';
  else if (rawScore < 50) evidence = 'Slight softness detected but acceptable.';
  else if (rawScore < 75) evidence = 'Photo appears moderately blurry. Consider retaking with steady hands and good lighting.';
  else evidence = 'Photo is significantly blurry. Please retake with the camera held steady.';

  return {
    dimension: 'sharpness',
    rawScore: Math.round(rawScore * 10) / 10,
    severity: 'pass', // Placeholder — scoring.ts assigns real severity
    evidence,
    metrics: {
      laplacianVariance: Math.round(rawLap),
      adjustedLaplacianVariance: Math.round(adjustedLap),
      sobelAcutance: Math.round(rawAcutance * 100) / 100,
      microtexture: Math.round(rawMicro * 1000) / 1000,
      lumCompensationFactor: Math.round(lumFactor * 100) / 100,
      lapScore: Math.round(lapScore * 10) / 10,
      acutanceScore: Math.round(acutanceScore * 10) / 10,
      microScore: Math.round(microScore * 10) / 10,
    },
  };
}
