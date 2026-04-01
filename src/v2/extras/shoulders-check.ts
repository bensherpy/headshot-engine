/**
 * Shoulders visibility check.
 * Uses face bbox metrics as a CV pre-filter: if the face fills most of the
 * image height and extends close to the bottom edge, shoulders cannot be visible.
 *
 * Applied to programs that require shoulders in frame (Brazil e-Visa, NZ Passport).
 */

import type { ExtraCheck } from '../types';

/**
 * If face height > this fraction of image height AND face bbox extends
 * past this y-coordinate, there is no room for shoulders.
 */
const FACE_HEIGHT_RATIO_THRESHOLD = 0.75;
const FACE_BOTTOM_THRESHOLD = 0.88; // yMax > 0.88 → face reaches near bottom of image

export const shouldersCheck: ExtraCheck = {
  id: 'shoulders_not_visible',
  evaluate: (ctx) => {
    const faceH = ctx.faceBbox.yMax - ctx.faceBbox.yMin;
    const faceBottom = ctx.faceBbox.yMax;

    const shouldersLikelyMissing =
      faceH > FACE_HEIGHT_RATIO_THRESHOLD && faceBottom > FACE_BOTTOM_THRESHOLD;

    return {
      id: 'shoulders_not_visible',
      passed: !shouldersLikelyMissing,
      evidence: shouldersLikelyMissing
        ? `Shoulders do not appear to be in frame — face fills ${Math.round(faceH * 100)}% of the image height. Please retake from further back so your shoulders and upper chest are visible.`
        : 'Sufficient space below face for shoulders to be visible.',
    };
  },
};
