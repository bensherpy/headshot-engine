/**
 * Derive a coarse LLM tier from per-dimension confidence (0–1), using **max** across evaluated dimensions.
 * Aligns Gemini and Claude after both return the same numeric schema.
 */

import type { DimensionId, TierVerdict } from '../types';

/** Max confidence below this → treat as LLM "all clear" on evaluated dimensions. */
const GOOD_CEILING = 0.3;
/** Up to this → fixable-ish concern; above → strong issue signal from the model. */
const FIXABLE_CEILING = 0.7;

export function deriveLlmSignalFromMaxConfidence(
  confidence: Record<string, number>,
  evaluatedDimensions: DimensionId[],
): TierVerdict {
  const vals = evaluatedDimensions
    .map((id) => confidence[id])
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (vals.length === 0) return 'good';
  const m = Math.max(...vals);
  if (m <= GOOD_CEILING) return 'good';
  if (m <= FIXABLE_CEILING) return 'fixable';
  return 'bad';
}
