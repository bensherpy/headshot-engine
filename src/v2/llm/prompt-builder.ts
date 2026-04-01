/**
 * Shared prompt builder for all LLM providers.
 */

import type { ProgramProfile, DimensionId, ExtraCheckResult } from '../types';

export interface FlaggedDimension {
  dimension: DimensionId;
  rawScore: number;
  evidence: string;
}

/** Convert a profile dial (1–10) to a confidence threshold (0–1). */
export function dialToThreshold(dial: number): number {
  // Dial 1 (lenient) → 0.75: only flag if very confident
  // Dial 10 (strict) → 0.30: flag if moderately confident
  return Math.max(0.30, Math.min(0.75, 0.80 - dial * 0.05));
}

function profileIntent(profile: ProgramProfile): string {
  switch (profile.id) {
    case 'lenient':
      return `This is a general professional review with a low bar. The only real question is: "Is this a clear, identifiable photo of a person's face?" Natural indoor lighting, slight angles, informal backgrounds, mild shadows — all fine. Only flag something if it genuinely gets in the way of identifying the person.`;

    case 'new_zealand':
      return `New Zealand passport photo. What matters: the photo is sharp, the person is facing forward, and nothing obscures the face. Head tilt and glasses glare are the main practical failure points. For lighting — flag if there is a noticeable shadow or uneven light falling across the face. The standard is reasonably even illumination: one side noticeably darker than the other, a bright hotspot on the forehead, or a shadow cast across part of the face are all worth flagging. A very subtle gradient is fine; anything a reviewer would notice is not. Background does not matter for New Zealand — ignore background content entirely. Multiple faces in the frame are already caught by CV; do not score background for this.`;

    case 'brazil_evisa':
      return `Brazilian e-Visa photo. Stricter than most. Key things to check:

- EARS (maps to "framing"): both ears must be clearly visible. Note: the CV framing score measures crop and centering only — it does NOT detect ear visibility. You must check ears visually yourself. Hair fully covering both ears = high confidence issue (0.8+). One ear partially cut off by frame edge = flag it (0.7+). Ears clearly visible = low score (0.1).
- EXPRESSION (maps to "pose"): strictly neutral, mouth fully closed, absolutely no teeth showing. Any smile or open mouth = high confidence issue (0.8+).
- GLASSES (maps to "technical"): not allowed, even clear lenses.
- HEAD LEVEL (maps to "pose"): eyes must be on the same horizontal plane.
- SHOULDERS (maps to "framing"): shoulders and upper chest must be visible in frame. If the photo is cropped to face only with no shoulders showing, flag it (0.7+).
- SHADOW (maps to "lighting"): only flag if one side is significantly darker AND feature edges are degraded.`;

    default:
      return `Review for: "${profile.name}". Be proportionate — only flag issues that would genuinely cause this photo to be rejected.`;
  }
}

function formatFailedExtrasForPrompt(failed: ExtraCheckResult[]): string {
  return failed.map((e) => `  • **${e.id}** (cannot be overridden by visual review): ${e.evidence}`).join('\n');
}

function failedExtrasPromptBlock(failedExtras: ExtraCheckResult[]): string {
  if (failedExtras.length === 0) return '';
  return `

IMPORTANT — AUTOMATED CHECKS THAT ALREADY FAILED
These results come from measured image signals (not from your dimension scores below). The product treats them as **hard gates**: the applicant may still be rejected even if the photo looks fine to you.

${formatFailedExtrasForPrompt(failedExtras)}

Your "synopsis" must acknowledge these failures honestly. Do not say the applicant is "all set", that the photo fully passes, or equivalent if any check above failed. You may still mention what looks good visually, but the synopsis must include why processing may still fail.
`;
}

/**
 * When the LLM ran but automated extras failed, prepend honest copy so user-facing text matches the non-overridable gate.
 */
export function mergeSynopsisWithFailedExtras(synopsis: string, failedExtras: ExtraCheckResult[]): string {
  if (failedExtras.length === 0) return synopsis;
  const floor = failedExtras.find((e) => e.id === 'quality_floor');
  const prefix = floor
    ? 'The photo may look clear and sharp to you, but our automated quality scanner flagged technical issues that can affect processing even when they are hard to see. '
    : 'An automated check did not pass for this photo and may block submission until it is addressed. ';
  const rest = synopsis.trim();
  return rest ? `${prefix}${rest}` : prefix.trim();
}

export function buildLlmPrompt(
  profile: ProgramProfile,
  flaggedDimensions: FlaggedDimension[],
  failedExtras: ExtraCheckResult[] = [],
): string {
  const cvContext = flaggedDimensions
    .map((d) => `  ${d.dimension}: CV score ${d.rawScore}/100 — "${d.evidence}"`)
    .join('\n');

  const dimensionKeys = flaggedDimensions.map((d) => `"${d.dimension}"`).join(', ');

  return `Look at this photo carefully.

Orientation: JPEG/TIFF EXIF orientation is already applied before this image reaches you — pixels are shown upright. Do **not** penalize "the file was rotated 90°" if the subject appears correctly upright; that case is auto-corrected. Only treat rotation as an issue if the **capture** is wrong (e.g. person truly sideways relative to an upright frame) or head roll/tilt is severe.

${profileIntent(profile)}
${failedExtrasPromptBlock(failedExtras)}
Before scoring, note in one sentence what stands out visually — good or bad.

The CV system measured these signals as supporting context (CV can be wrong — use your own eyes):
${cvContext}

Now score each dimension with a confidence value from 0.0 to 1.0:
- 0.0 = definitely not an issue
- 1.0 = definitely a real problem
- 0.5 = genuinely uncertain

Be calibrated. A smooth lighting gradient is not a shadow problem (0.1–0.2). Hair fully covering both ears for a Brazilian visa is a clear failure (0.9).

Respond ONLY with a JSON object with these keys:
- "observation": one sentence on what you notice visually
- ${dimensionKeys}: confidence score 0.0–1.0
- "document_photo": confidence 0.0–1.0 that this image is a **scan or photo of a passport/ID page, visa sticker, or printed photograph** rather than an **original, freshly taken** digital headshot (0.0 = clearly a normal camera photo of a person; 1.0 = clearly a picture-of-a-picture or document). **If your observation or synopsis mentions a passport scan, photocopy, or photo-of-an-existing-document, this score must be 0.85+** — do not give a low score while describing a scan in prose.
- "shoulders": confidence 0.0–1.0 that **shoulders and upper chest are missing from the frame** when the program expects them visible (0.0 = shoulders clearly visible; 1.0 = tight face-only crop). Use ~0.0 if the program does not require shoulders.
- "synopsis": 2–3 sentences directly to the applicant — lead with what looks good, mention issues only if confidence is high

Example: {"observation": "Sharp, well-lit photo facing forward.", "sharpness": 0.05, "lighting": 0.15, "document_photo": 0.02, "shoulders": 0.1, "synopsis": "Your photo looks great — clear, sharp, and well-framed. You're all set."}`;
}
