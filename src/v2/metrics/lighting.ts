/**
 * Lighting dimension: shadow detection, exposure, evenness.
 * ALL metrics are relative to the face's own luminance — skin-tone invariant.
 */

import type { AssessmentContext, DimensionResult } from '../types';

/** 3x3 grid of mean luminance (0–1 scale) over face ROI. */
function lightingGrid3x3(data: Buffer, w: number, h: number): number[][] {
  const grid: number[][] = [];
  const w3 = w / 3;
  const h3 = h / 3;
  for (let row = 0; row < 3; row++) {
    grid[row] = [];
    const y0 = Math.floor(row * h3);
    const y1 = Math.floor((row + 1) * h3);
    for (let col = 0; col < 3; col++) {
      const x0 = Math.floor(col * w3);
      const x1 = Math.floor((col + 1) * w3);
      let sum = 0, n = 0;
      for (let y = y0; y < y1 && y < h; y++) {
        for (let x = x0; x < x1 && x < w; x++) {
          sum += data[y * w + x] ?? 0;
          n++;
        }
      }
      grid[row][col] = n ? sum / n / 255 : 0;
    }
  }
  return grid;
}

/** Left/right shadow ratio, relative to face mean. */
function relativeShadowRatio(data: Buffer, w: number, h: number, faceMean: number): number {
  const halfW = Math.floor(w / 2);
  let leftSum = 0, leftN = 0, rightSum = 0, rightN = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < halfW; x++) {
      leftSum += data[y * w + x] ?? 0;
      leftN++;
    }
    for (let x = halfW; x < w; x++) {
      rightSum += data[y * w + x] ?? 0;
      rightN++;
    }
  }
  const leftMean = leftN ? leftSum / leftN : 0;
  const rightMean = rightN ? rightSum / rightN : 0;
  // Relative to face mean — same threshold works across skin tones
  const anchor = Math.max(1, faceMean);
  return Math.abs(leftMean - rightMean) / anchor;
}

/** Relative exposure: fraction of pixels beyond the face's own distribution. */
function relativeExposure(
  data: Buffer,
  w: number,
  h: number,
  faceMedian: number,
  faceP25: number,
  faceP75: number,
): { overPct: number; underPct: number } {
  const iqr = Math.max(10, faceP75 - faceP25); // minimum IQR of 10 to avoid zero-division
  const overThreshold = Math.min(255, faceMedian + 1.8 * iqr);
  const underThreshold = Math.max(0, faceMedian - 1.8 * iqr);
  const n = w * h;
  let over = 0, under = 0;
  for (let i = 0; i < n; i++) {
    const v = data[i] ?? 0;
    if (v > overThreshold) over++;
    if (v < underThreshold) under++;
  }
  return { overPct: n ? over / n : 0, underPct: n ? under / n : 0 };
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

// Shadow ratio (relative) → score
const SHADOW_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.04, y: 10 }, { x: 0.08, y: 30 },
  { x: 0.15, y: 55 }, { x: 0.25, y: 80 }, { x: 0.40, y: 100 },
];

// Grid variance (relative) → score
const GRID_VAR_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.002, y: 15 }, { x: 0.005, y: 35 },
  { x: 0.01, y: 55 }, { x: 0.02, y: 80 }, { x: 0.05, y: 100 },
];

// Exposure combined → score
const EXPOSURE_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.02, y: 15 }, { x: 0.06, y: 35 },
  { x: 0.12, y: 60 }, { x: 0.25, y: 85 }, { x: 0.50, y: 100 },
];

// Top-bottom delta (relative) → score
const TOP_BOTTOM_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.03, y: 10 }, { x: 0.08, y: 30 },
  { x: 0.15, y: 55 }, { x: 0.25, y: 80 }, { x: 0.40, y: 100 },
];

export function assessLighting(ctx: AssessmentContext): DimensionResult {
  const { faceRoiGray, faceRoiW, faceRoiH, faceMeanLuminance, faceMedianLuminance, faceP25, faceP75 } = ctx;

  // 1. Left/right shadow (relative to face mean)
  const shadowRatio = relativeShadowRatio(faceRoiGray, faceRoiW, faceRoiH, faceMeanLuminance);
  const shadowScore = mapToScore(shadowRatio, SHADOW_BREAKPOINTS);

  // 2. Grid evenness (normalized by face mean)
  const grid = lightingGrid3x3(faceRoiGray, faceRoiW, faceRoiH);
  const flat = grid.flat();
  const gridMean = flat.reduce((a, b) => a + b, 0) / flat.length;
  const gridVar = flat.reduce((s, v) => s + (v - gridMean) ** 2, 0) / flat.length;
  // Normalize: divide by face mean squared so dark faces don't inflate variance
  const faceMeanNorm = Math.max(0.01, faceMeanLuminance / 255);
  const relativeGridVar = gridVar / (faceMeanNorm * faceMeanNorm);
  const gridScore = mapToScore(relativeGridVar, GRID_VAR_BREAKPOINTS);

  // 3. Exposure (relative to face's own distribution)
  const { overPct, underPct } = relativeExposure(faceRoiGray, faceRoiW, faceRoiH, faceMedianLuminance, faceP25, faceP75);
  const exposureCombined = Math.max(overPct, underPct);
  const exposureScore = mapToScore(exposureCombined, EXPOSURE_BREAKPOINTS);

  // 4. Top-bottom delta (relative)
  const topRow = (grid[0][0] + grid[0][1] + grid[0][2]) / 3;
  const bottomRow = (grid[2][0] + grid[2][1] + grid[2][2]) / 3;
  const topBottomDelta = Math.abs(topRow - bottomRow) / faceMeanNorm;
  const topBottomScore = mapToScore(topBottomDelta, TOP_BOTTOM_BREAKPOINTS);

  // Weighted combination
  const rawScore = shadowScore * 0.35 + gridScore * 0.15 + exposureScore * 0.25 + topBottomScore * 0.25;

  let evidence: string;
  if (rawScore < 25) evidence = 'Lighting is even and well-balanced.';
  else if (rawScore < 50) evidence = 'Minor lighting unevenness detected.';
  else if (rawScore < 75) evidence = 'Noticeable shadow or uneven lighting on face. Try using diffused, front-facing light.';
  else evidence = 'Strong shadow or severe lighting issue. Please retake with even lighting from the front.';

  return {
    dimension: 'lighting',
    rawScore: Math.round(rawScore * 10) / 10,
    severity: 'pass',
    evidence,
    metrics: {
      shadowRatio: Math.round(shadowRatio * 1000) / 1000,
      relativeGridVariance: Math.round(relativeGridVar * 10000) / 10000,
      overExposurePct: Math.round(overPct * 1000) / 1000,
      underExposurePct: Math.round(underPct * 1000) / 1000,
      topBottomDelta: Math.round(topBottomDelta * 1000) / 1000,
      faceMeanLuminance: Math.round(faceMeanLuminance),
      faceMedianLuminance: Math.round(faceMedianLuminance),
      shadowScore: Math.round(shadowScore * 10) / 10,
      gridScore: Math.round(gridScore * 10) / 10,
      exposureScore: Math.round(exposureScore * 10) / 10,
      topBottomScore: Math.round(topBottomScore * 10) / 10,
    },
  };
}
