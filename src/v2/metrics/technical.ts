/**
 * Technical dimension: compression artifacts, resolution, JPEG blockiness.
 */

import type { AssessmentContext, DimensionResult } from '../types';

/** 8x8 block boundary discontinuity (blockiness). Returns 0–1; higher = more artifacts. */
function blockinessScore(data: Buffer, w: number, h: number): number {
  const block = 8;
  if (w < block * 2 || h < block * 2) return 0;
  const nbx = Math.floor(w / block);
  const nby = Math.floor(h / block);
  const means: number[][] = [];
  for (let by = 0; by < nby; by++) {
    means[by] = [];
    for (let bx = 0; bx < nbx; bx++) {
      let sum = 0, n = 0;
      for (let y = by * block; y < (by + 1) * block && y < h; y++) {
        for (let x = bx * block; x < (bx + 1) * block && x < w; x++) {
          sum += data[y * w + x] ?? 0;
          n++;
        }
      }
      means[by][bx] = n ? sum / n : 0;
    }
  }
  let sumDiff = 0, count = 0;
  for (let by = 0; by < nby; by++) {
    for (let bx = 0; bx < nbx; bx++) {
      if (bx + 1 < nbx) { sumDiff += Math.abs(means[by][bx] - means[by][bx + 1]); count++; }
      if (by + 1 < nby) { sumDiff += Math.abs(means[by][bx] - means[by + 1][bx]); count++; }
    }
  }
  if (count === 0) return 0;
  return Math.min(1, (sumDiff / count) / 60);
}

/** Contrast spread: P95 - P5 luminance (0–255). */
function contrastSpread(data: Buffer, w: number, h: number): number {
  const n = w * h;
  if (n === 0) return 0;
  const sorted = Array.from(data.subarray(0, n)).sort((a, b) => a - b);
  const p5 = sorted[Math.floor(n * 0.05)] ?? 0;
  const p95 = sorted[Math.floor(n * 0.95)] ?? 255;
  return p95 - p5;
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

// Blockiness → score
const BLOCKINESS_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.08, y: 15 }, { x: 0.20, y: 40 },
  { x: 0.35, y: 65 }, { x: 0.50, y: 85 }, { x: 0.70, y: 100 },
];

// Face pixel height → score (smaller = worse)
const RESOLUTION_BREAKPOINTS = [
  { x: 30, y: 100 }, { x: 60, y: 85 }, { x: 100, y: 55 },
  { x: 150, y: 30 }, { x: 250, y: 10 }, { x: 400, y: 0 },
];

// Low contrast → score (inverted: low spread = bad)
const CONTRAST_BREAKPOINTS = [
  { x: 20, y: 100 }, { x: 50, y: 75 }, { x: 80, y: 50 },
  { x: 120, y: 25 }, { x: 160, y: 10 }, { x: 200, y: 0 },
];

export function assessTechnical(ctx: AssessmentContext): DimensionResult {
  const { normRoiGray, normRoiW, normRoiH, faceRoiH } = ctx;

  // 1. Compression artifacts (blockiness)
  const blockiness = blockinessScore(normRoiGray, normRoiW, normRoiH);
  const blockinessScoreVal = mapToScore(blockiness, BLOCKINESS_BREAKPOINTS);

  // 2. Resolution (face pixel height)
  const facePixelHeight = faceRoiH;
  const resolutionScore = mapToScore(facePixelHeight, RESOLUTION_BREAKPOINTS);

  // 3. Contrast / tonal range
  const contrast = contrastSpread(normRoiGray, normRoiW, normRoiH);
  const contrastScore = mapToScore(contrast, CONTRAST_BREAKPOINTS);

  // Weighted combination
  const rawScore = blockinessScoreVal * 0.45 + resolutionScore * 0.35 + contrastScore * 0.20;

  let evidence: string;
  if (rawScore < 25) evidence = 'Good technical quality.';
  else if (rawScore < 50) evidence = 'Minor technical issues (slight compression or low resolution).';
  else if (rawScore < 75) evidence = 'Noticeable compression artifacts or low resolution. Use a higher quality image.';
  else evidence = 'Poor technical quality: heavy compression or very low resolution. Please use a high-quality photo.';

  return {
    dimension: 'technical',
    rawScore: Math.round(rawScore * 10) / 10,
    severity: 'pass',
    evidence,
    metrics: {
      blockiness: Math.round(blockiness * 1000) / 1000,
      facePixelHeight: facePixelHeight,
      contrastSpread: Math.round(contrast),
      blockinessScore: Math.round(blockinessScoreVal * 10) / 10,
      resolutionScore: Math.round(resolutionScore * 10) / 10,
      contrastScore: Math.round(contrastScore * 10) / 10,
    },
  };
}
