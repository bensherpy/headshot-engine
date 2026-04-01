/**
 * Framing dimension: face size, centering, crop tightness.
 * Uses normalized face bbox (0–1 coords).
 */

import type { AssessmentContext, DimensionResult } from '../types';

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

// Face height ratio (of image) → score (smaller = worse)
const SIZE_BREAKPOINTS = [
  { x: 0.05, y: 100 }, { x: 0.10, y: 85 }, { x: 0.15, y: 60 },
  { x: 0.20, y: 35 }, { x: 0.30, y: 10 }, { x: 0.50, y: 0 },
];

// Centering offset (0 = centered, 0.5 = fully off-center) → score
const CENTER_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.05, y: 5 }, { x: 0.10, y: 20 },
  { x: 0.20, y: 50 }, { x: 0.35, y: 80 }, { x: 0.50, y: 100 },
];

// Min margin to border → score (tighter = worse)
const CROP_BREAKPOINTS = [
  { x: 0, y: 100 }, { x: 0.01, y: 85 }, { x: 0.03, y: 60 },
  { x: 0.06, y: 30 }, { x: 0.10, y: 10 }, { x: 0.20, y: 0 },
];

export function assessFraming(ctx: AssessmentContext): DimensionResult {
  const { faceBbox, visionFace } = ctx;
  const faceH = faceBbox.yMax - faceBbox.yMin;
  const faceW = faceBbox.xMax - faceBbox.xMin;

  // 1. Face size relative to image
  const sizeScore = mapToScore(faceH, SIZE_BREAKPOINTS);

  // 2. Horizontal centering
  const faceCenterX = (faceBbox.xMin + faceBbox.xMax) / 2;
  const centerOffset = Math.abs(faceCenterX - 0.5);
  const centerScore = mapToScore(centerOffset, CENTER_BREAKPOINTS);

  // 3. Crop tightness (minimum margin from face to any edge)
  const marginTop = faceBbox.yMin;
  const marginBottom = 1 - faceBbox.yMax;
  const marginLeft = faceBbox.xMin;
  const marginRight = 1 - faceBbox.xMax;
  const minMargin = Math.min(marginTop, marginBottom, marginLeft, marginRight);
  // Suppress crop warning if face is slightly turned (they often get tighter crops)
  const yawAbs = Math.abs(visionFace.primaryFace?.yawDeg ?? 0);
  const cropSuppression = yawAbs > 15 ? 0.7 : 1.0;
  const cropScore = mapToScore(minMargin, CROP_BREAKPOINTS) * cropSuppression;

  // Weighted combination
  const rawScore = sizeScore * 0.40 + centerScore * 0.25 + cropScore * 0.35;

  let evidence: string;
  if (rawScore < 25) evidence = 'Face is well-framed and centered.';
  else if (rawScore < 50) evidence = 'Framing could be improved — face may be slightly off-center or small.';
  else if (rawScore < 75) evidence = 'Poor framing: face is too small, off-center, or cropped too tightly.';
  else evidence = 'Very poor framing. Please retake with face centered and filling most of the frame.';

  return {
    dimension: 'framing',
    rawScore: Math.round(rawScore * 10) / 10,
    severity: 'pass',
    evidence,
    metrics: {
      faceHeightRatio: Math.round(faceH * 1000) / 1000,
      faceWidthRatio: Math.round(faceW * 1000) / 1000,
      centerOffset: Math.round(centerOffset * 1000) / 1000,
      minMargin: Math.round(minMargin * 1000) / 1000,
      marginTop: Math.round(marginTop * 1000) / 1000,
      marginBottom: Math.round(marginBottom * 1000) / 1000,
      marginLeft: Math.round(marginLeft * 1000) / 1000,
      marginRight: Math.round(marginRight * 1000) / 1000,
      sizeScore: Math.round(sizeScore * 10) / 10,
      centerScore: Math.round(centerScore * 10) / 10,
      cropScore: Math.round(cropScore * 10) / 10,
    },
  };
}
