import type { OutcomeCode, OutcomeResult } from './types';

const OUTCOME_MESSAGES: Record<OutcomeCode, string> = {
  HEAD_TILT: 'Your head looks tilted or turned away from the camera. Face the camera straight-on.',
  SHADOW_ON_FACE: 'There is uneven lighting or shadow on your face. Use soft, even, front-facing light.',
  WEARING_GLASSES: 'Glasses are visible. If your program requires no glasses, please retake without them.',
  BLURRY: 'The photo looks soft or out of focus. Retake with a steady camera and good lighting.',
  TOO_DARK: 'The image looks too dark or low-contrast. Retake with brighter, even lighting.',
  EXPRESSION_NOT_NEUTRAL: 'Use a neutral expression and keep your mouth relaxed.',
  EARS_OBSTRUCTED: 'Your ears may not be fully visible. Adjust framing so both ears show.',
  SHOULDERS_NOT_VISIBLE:
    'Your shoulders and upper chest should be visible — step back or widen the crop so more of your upper body shows.',
  DOCUMENT_PHOTO:
    'This looks like a scan or photo of a passport, ID page, or printed picture. Take a new photo with your camera — do not photograph an existing document.',
  HEAD_COVERING: 'Remove hats or items that cover your head unless required for religious/medical reasons.',
  BACKGROUND_CLUTTER: 'The background looks busy. Use a plain, light-colored wall or backdrop.',
  RESOLUTION_TOO_SMALL: 'The face is too small in the frame or resolution looks low. Move closer or use a higher-resolution photo.',
  FILE_SIZE_TOO_SMALL: 'The file looks heavily compressed or too small. Upload a higher-quality JPEG/PNG.',
  GREAT_PHOTO: 'Looks good — no major issues detected for the current checks.',
};

export function generateFeedbackV25(outcomes: OutcomeResult[]): string[] {
  const actionable = outcomes.filter((o) => o.severity === 'fail' || o.severity === 'warning');
  if (actionable.length === 0) {
    return [OUTCOME_MESSAGES.GREAT_PHOTO];
  }

  const ordered = [...actionable].sort((a, b) => {
    const rank = (s: OutcomeResult['severity']) => (s === 'fail' ? 2 : 1);
    return rank(b.severity) - rank(a.severity);
  });

  const bullets: string[] = [];
  const seen = new Set<OutcomeCode>();
  for (const o of ordered) {
    if (seen.has(o.code)) continue;
    seen.add(o.code);
    bullets.push(OUTCOME_MESSAGES[o.code] ?? o.reason);
    if (bullets.length >= 5) break;
  }
  return bullets;
}
