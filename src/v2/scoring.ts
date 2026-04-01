/**
 * Scoring engine: maps raw 0–100 scores + 1–10 sensitivity dials to severity levels.
 * Also provides borderline detection for LLM confirmation pass.
 */

import type { Severity } from './types';

/**
 * Piecewise linear interpolation. Points must be sorted by x.
 */
function piecewiseLinear(x: number, points: { x: number; y: number }[]): number {
  if (points.length === 0) return 0;
  if (x <= points[0].x) return points[0].y;
  if (x >= points[points.length - 1].x) return points[points.length - 1].y;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (x >= a.x && x <= b.x) {
      const t = b.x - a.x > 0 ? (x - a.x) / (b.x - a.x) : 0;
      return a.y + t * (b.y - a.y);
    }
  }
  return points[points.length - 1].y;
}

/**
 * Given a 1–10 dial value, returns the threshold ceilings for each severity.
 * rawScore <= passCeiling → 'pass'
 * rawScore <= infoCeiling → 'info'
 * rawScore <= warningCeiling → 'warning'
 * rawScore > warningCeiling → 'fail'
 *
 * Higher dial = stricter (lower thresholds).
 */
function dialToThresholds(dial: number): { pass: number; info: number; warning: number } {
  const d = Math.max(1, Math.min(10, dial));
  // Dial → ceiling curves (piecewise linear)
  const passPoints = [
    { x: 1, y: 90 }, { x: 3, y: 70 }, { x: 5, y: 55 },
    { x: 7, y: 40 }, { x: 10, y: 20 },
  ];
  const infoPoints = [
    { x: 1, y: 95 }, { x: 3, y: 80 }, { x: 5, y: 65 },
    { x: 7, y: 55 }, { x: 10, y: 35 },
  ];
  const warningPoints = [
    { x: 1, y: 98 }, { x: 3, y: 90 }, { x: 5, y: 80 },
    { x: 7, y: 70 }, { x: 10, y: 50 },
  ];

  return {
    pass: piecewiseLinear(d, passPoints),
    info: piecewiseLinear(d, infoPoints),
    warning: piecewiseLinear(d, warningPoints),
  };
}

/**
 * Score a dimension's raw 0–100 score against a 1–10 sensitivity dial.
 */
export function scoreDimension(rawScore: number, dial: number): Severity {
  const t = dialToThresholds(dial);
  const s = Math.max(0, Math.min(100, rawScore));
  if (s <= t.pass) return 'pass';
  if (s <= t.info) return 'info';
  if (s <= t.warning) return 'warning';
  return 'fail';
}

/**
 * Check if a score falls in the borderline zone (within ±margin of the fail threshold).
 * Used to decide whether to invoke LLM confirmation.
 */
export function isBorderline(rawScore: number, dial: number, margin: number = 15): boolean {
  const t = dialToThresholds(dial);
  const s = Math.max(0, Math.min(100, rawScore));
  return Math.abs(s - t.warning) <= margin;
}

/** Expose thresholds for debugging/logging. */
export function getThresholdsForDial(dial: number) {
  return dialToThresholds(dial);
}
