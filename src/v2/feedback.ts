/**
 * Generate human-readable feedback bullets from dimension results.
 * Only surfaces actionable issues — keeps it concise for the customer.
 */

import type { DimensionResult, ExtraCheckResult, Severity, TierVerdict } from './types';

const SEVERITY_ORDER: Record<Severity, number> = { fail: 3, warning: 2, info: 1, pass: 0 };

const DIMENSION_FEEDBACK: Record<string, Record<string, string>> = {
  sharpness: {
    warning: 'Your photo appears slightly blurry. Try holding the camera steady or using better lighting.',
    fail: 'Your photo is too blurry. Please retake it with the camera held steady in good lighting.',
  },
  lighting: {
    warning: 'There appears to be uneven lighting or shadow on your face. Try facing a window or diffused light source.',
    fail: 'Strong shadow or poor lighting detected. Please retake with even, front-facing light.',
  },
  framing: {
    warning: 'Your face could be better centered or sized in the frame. Aim for your head and shoulders to fill most of the image.',
    fail: 'Poor framing: your face is too small, off-center, or cropped too tightly. Please retake with proper framing.',
  },
  pose: {
    warning: 'Please face the camera directly with a neutral expression and eyes open.',
    fail: 'Your head is turned or tilted too much, or your eyes appear closed. Please look straight at the camera.',
  },
  background: {
    warning: 'The background is somewhat busy. A plain, light-colored background works best.',
    fail: 'The background is too busy or distracting. Please retake against a plain wall or backdrop.',
  },
  technical: {
    warning: 'The image quality could be better — possible compression artifacts or low resolution.',
    fail: 'The image quality is too low. Please use a higher resolution photo without heavy compression.',
  },
};

export function generateFeedback(
  dimensions: DimensionResult[],
  extras: ExtraCheckResult[],
  verdict: TierVerdict,
): string[] {
  const bullets: string[] = [];

  if (verdict === 'fixable') {
    bullets.push(
      'This photo may be acceptable after automatic adjustments (contrast, brightness, or framing). Re-run assessment after corrections or upload a cleaner version if issues remain.',
    );
  }

  // Sort by severity (worst first), then by rawScore
  const sorted = [...dimensions]
    .filter((d) => d.severity === 'warning' || d.severity === 'fail')
    .sort((a, b) => {
      const sevDiff = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
      if (sevDiff !== 0) return sevDiff;
      return b.rawScore - a.rawScore;
    });

  for (const d of sorted.slice(0, 4)) {
    const templates = DIMENSION_FEEDBACK[d.dimension];
    const msg = templates?.[d.severity] ?? d.evidence;
    bullets.push(msg);
  }

  // Add extra check failures
  for (const extra of extras) {
    if (!extra.passed && bullets.length < 5) {
      bullets.push(extra.evidence);
    }
  }

  if (bullets.length === 0) {
    bullets.push('Your photo meets all requirements. Looking good!');
  }

  return bullets;
}
