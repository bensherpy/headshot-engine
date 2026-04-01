/**
 * Profile-independent quality floor check.
 * Flags photos that fail ≥2 baseline quality signals regardless of profile dials.
 * Catches genuinely poor-quality photos (webcam, dim room, extreme overhead light)
 * that might otherwise slip through on lenient profiles.
 */

import type { DimensionResult, ExtraCheckResult } from '../types';

const SOBEL_FLOOR = 130;     // < 130 → soft/webcam quality
const TOP_BOTTOM_FLOOR = 0.35; // > 0.35 → overhead hotspot / harsh top lighting
const CONTRAST_FLOOR = 80;   // < 80 → flat, washed-out face contrast

export function checkQualityFloor(dimensions: DimensionResult[]): ExtraCheckResult {
  const sharpness = dimensions.find((d) => d.dimension === 'sharpness');
  const lighting = dimensions.find((d) => d.dimension === 'lighting');
  const technical = dimensions.find((d) => d.dimension === 'technical');

  const sobelAcutance = sharpness?.metrics.sobelAcutance ?? 999;
  const topBottomDelta = lighting?.metrics.topBottomDelta ?? 0;
  const contrastSpread = technical?.metrics.contrastSpread ?? 999;

  const flags: string[] = [];

  if (sobelAcutance < SOBEL_FLOOR) {
    flags.push(`soft or low-resolution image (acutance: ${Math.round(sobelAcutance)})`);
  }
  if (topBottomDelta > TOP_BOTTOM_FLOOR) {
    flags.push(`harsh overhead lighting (top-bottom delta: ${topBottomDelta.toFixed(2)})`);
  }
  if (contrastSpread < CONTRAST_FLOOR) {
    flags.push(`flat, low-contrast face (contrast spread: ${Math.round(contrastSpread)})`);
  }

  const passed = flags.length < 2;

  return {
    id: 'quality_floor',
    passed,
    evidence: passed
      ? 'Photo meets minimum quality standards.'
      : `Photo quality is below the minimum standard: ${flags.join('; ')}. Please retake in better lighting with a sharp, in-focus camera.`,
  };
}
