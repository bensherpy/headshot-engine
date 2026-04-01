/**
 * Background dimension: edge density (busyness), face-background separation, uniformity.
 */

import type { AssessmentContext, DimensionResult } from '../types';

/** Edge density in non-face region (mean absolute Laplacian, 0–1). */
function backgroundEdgeDensity(
  data: Buffer,
  w: number,
  h: number,
  faceXMin: number,
  faceYMin: number,
  faceW: number,
  faceH: number,
): number {
  const padding = Math.max(10, Math.min(faceW, faceH) >> 2);
  const xA = Math.max(0, faceXMin - padding);
  const yA = Math.max(0, faceYMin - padding);
  const xB = Math.min(w, faceXMin + faceW + padding);
  const yB = Math.min(h, faceYMin + faceH + padding);
  const kernel = [0, -1, 0, -1, 4, -1, 0, -1, 0];
  let sum = 0, count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (x >= xA && x < xB && y >= yA && y < yB) continue;
      let v = 0, ki = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          v += (data[(y + dy) * w + (x + dx)] ?? 0) * kernel[ki++];
        }
      }
      sum += Math.abs(v);
      count++;
    }
  }
  if (count === 0) return 0;
  return Math.min(1, (sum / count) / 128);
}

/** Face-background luminance contrast. */
function faceBackgroundContrast(
  fullData: Buffer,
  fullW: number,
  fullH: number,
  faceXMin: number,
  faceYMin: number,
  faceW: number,
  faceH: number,
  faceMean: number,
): number {
  const padding = Math.max(10, Math.min(faceW, faceH) >> 2);
  const xA = Math.max(0, faceXMin - padding);
  const yA = Math.max(0, faceYMin - padding);
  const xB = Math.min(fullW, faceXMin + faceW + padding);
  const yB = Math.min(fullH, faceYMin + faceH + padding);
  let bgSum = 0, bgN = 0;
  for (let y = 0; y < fullH; y++) {
    for (let x = 0; x < fullW; x++) {
      if (x >= xA && x < xB && y >= yA && y < yB) continue;
      bgSum += fullData[y * fullW + x] ?? 0;
      bgN++;
    }
  }
  if (bgN === 0) return 0;
  const bgMean = bgSum / bgN;
  const maxVal = Math.max(faceMean, bgMean, 1);
  return Math.abs(faceMean - bgMean) / maxVal;
}

/** Background luminance uniformity (lower std dev = more uniform). */
function backgroundUniformity(
  fullData: Buffer,
  fullW: number,
  fullH: number,
  faceXMin: number,
  faceYMin: number,
  faceW: number,
  faceH: number,
): number {
  const padding = Math.max(10, Math.min(faceW, faceH) >> 2);
  const xA = Math.max(0, faceXMin - padding);
  const yA = Math.max(0, faceYMin - padding);
  const xB = Math.min(fullW, faceXMin + faceW + padding);
  const yB = Math.min(fullH, faceYMin + faceH + padding);
  const vals: number[] = [];
  // Sample every 4th pixel for performance on large images
  for (let y = 0; y < fullH; y += 4) {
    for (let x = 0; x < fullW; x += 4) {
      if (x >= xA && x < xB && y >= yA && y < yB) continue;
      vals.push(fullData[y * fullW + x] ?? 0);
    }
  }
  if (vals.length === 0) return 0;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
  return Math.sqrt(variance) / 255; // 0–1, higher = less uniform
}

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

const EDGE_DENSITY_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.15, y: 15 }, { x: 0.30, y: 35 },
  { x: 0.45, y: 55 }, { x: 0.60, y: 80 }, { x: 0.80, y: 100 },
];

// Separation: lower = worse (inverted: 0 contrast = 100 score)
const SEPARATION_BREAKPOINTS = [
  { x: 0, y: 90 }, { x: 0.05, y: 70 }, { x: 0.15, y: 45 },
  { x: 0.30, y: 20 }, { x: 0.50, y: 5 }, { x: 0.80, y: 0 },
];

const UNIFORMITY_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.05, y: 10 }, { x: 0.10, y: 30 },
  { x: 0.15, y: 50 }, { x: 0.25, y: 75 }, { x: 0.40, y: 100 },
];

export function assessBackground(ctx: AssessmentContext): DimensionResult {
  const { fullGray, fullW, fullH, facePixelBbox, faceMeanLuminance } = ctx;
  const { xMin, yMin, w, h } = facePixelBbox;

  // If face fills most of the image, background analysis is not meaningful
  const faceCoverage = (w * h) / (fullW * fullH);
  if (faceCoverage > 0.60) {
    return {
      dimension: 'background',
      rawScore: 0,
      severity: 'pass',
      evidence: 'Face fills most of the frame — background not assessable.',
      metrics: { faceCoverage: Math.round(faceCoverage * 1000) / 1000, skipped: 1 },
    };
  }

  const edgeDensity = backgroundEdgeDensity(fullGray, fullW, fullH, xMin, yMin, w, h);
  const edgeScore = mapToScore(edgeDensity, EDGE_DENSITY_BREAKPOINTS);

  const separation = faceBackgroundContrast(fullGray, fullW, fullH, xMin, yMin, w, h, faceMeanLuminance);
  const separationScore = mapToScore(separation, SEPARATION_BREAKPOINTS);

  const uniformity = backgroundUniformity(fullGray, fullW, fullH, xMin, yMin, w, h);
  const uniformityScore = mapToScore(uniformity, UNIFORMITY_BREAKPOINTS);

  const rawScore = edgeScore * 0.35 + separationScore * 0.30 + uniformityScore * 0.35;

  let evidence: string;
  if (rawScore < 25) evidence = 'Clean, simple background.';
  else if (rawScore < 50) evidence = 'Background is somewhat busy or doesn\'t separate well from the face.';
  else if (rawScore < 75) evidence = 'Busy or distracting background. Use a plain, light-colored background.';
  else evidence = 'Very cluttered background. Please retake against a plain wall or backdrop.';

  return {
    dimension: 'background',
    rawScore: Math.round(rawScore * 10) / 10,
    severity: 'pass',
    evidence,
    metrics: {
      edgeDensity: Math.round(edgeDensity * 1000) / 1000,
      faceBackgroundContrast: Math.round(separation * 1000) / 1000,
      backgroundUniformity: Math.round(uniformity * 1000) / 1000,
      edgeScore: Math.round(edgeScore * 10) / 10,
      separationScore: Math.round(separationScore * 10) / 10,
      uniformityScore: Math.round(uniformityScore * 10) / 10,
    },
  };
}
