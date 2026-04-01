/**
 * Headshot Engine V2.5 — structured outcomes + token telemetry on top of V2.
 */

import { assessHeadshotV2, getProfile } from '../v2/index';
import type { V2AssessOptions, V2AssessmentResult } from '../v2/types';
import { tierToLegacyVerdict } from '../v2/derive-tier';
import { buildOutcomes, buildV25Decision, verdictFromV25Decision } from './outcomes';
import { estimateClaudeSonnetCost } from './cost';
import { generateFeedbackV25 } from './feedback';
import type { V25AssessmentResult, V25Signals } from './types';
import type { TierVerdict } from '../v2/types';

function extractSonnetUsage(modelComparison: unknown): { inputTokens?: number; outputTokens?: number } | undefined {
  if (!modelComparison || typeof modelComparison !== 'object') return undefined;
  const mc = modelComparison as { provider?: string; sonnetUsage?: { inputTokens?: number; outputTokens?: number } };
  if (mc.provider !== 'claude') return undefined;
  return mc.sonnetUsage;
}

function extractLlmConfidence(modelComparison: unknown): Record<string, number> | undefined {
  if (!modelComparison || typeof modelComparison !== 'object') return undefined;
  const mc = modelComparison as { sonnetConfidence?: Record<string, number>; flashConfidence?: Record<string, number> };
  return mc.sonnetConfidence ?? mc.flashConfidence;
}

function extractAuxiliaryConfidence(
  modelComparison: unknown,
): { document_photo: number; shoulders: number } | undefined {
  if (!modelComparison || typeof modelComparison !== 'object') return undefined;
  const mc = modelComparison as { auxiliaryConfidence?: { document_photo?: number; shoulders?: number } };
  const a = mc.auxiliaryConfidence;
  if (!a || typeof a !== 'object') return undefined;
  return {
    document_photo: typeof a.document_photo === 'number' ? a.document_photo : 0,
    shoulders: typeof a.shoulders === 'number' ? a.shoulders : 0,
  };
}

/** Observation + applicant synopsis for inferring DOCUMENT_PHOTO when JSON scores are low. */
function extractLlmCopyForAuxiliary(
  modelComparison: unknown,
): { observation?: string; synopsis?: string } | undefined {
  if (!modelComparison || typeof modelComparison !== 'object') return undefined;
  const mc = modelComparison as {
    sonnetObservation?: string;
    sonnetSynopsis?: string;
    flashSynopsis?: string;
  };
  const observation = typeof mc.sonnetObservation === 'string' ? mc.sonnetObservation : undefined;
  const synopsis =
    typeof mc.sonnetSynopsis === 'string'
      ? mc.sonnetSynopsis
      : typeof mc.flashSynopsis === 'string'
        ? mc.flashSynopsis
        : undefined;
  if (observation === undefined && synopsis === undefined) return undefined;
  return { observation, synopsis };
}

function extractLlmSignal(modelComparison: unknown): TierVerdict | undefined {
  if (!modelComparison || typeof modelComparison !== 'object') return undefined;
  const mc = modelComparison as { llmSignal?: TierVerdict };
  const s = mc.llmSignal;
  return s === 'good' || s === 'fixable' || s === 'bad' ? s : undefined;
}

export async function assessHeadshotV25(inputBuffer: Buffer, options: V2AssessOptions = {}): Promise<V25AssessmentResult> {
  const base = await assessHeadshotV2(inputBuffer, {
    ...options,
    llmProvider: options.llmProvider ?? 'claude',
  });

  const verdictV2 = base.verdict ?? 'bad';
  const verdictLegacyV2 = base.verdictLegacy ?? 'fail';

  const llmConfidence = extractLlmConfidence(base.modelComparison);
  const auxiliaryConfidence = extractAuxiliaryConfidence(base.modelComparison);
  const llmCopyForAuxiliary = extractLlmCopyForAuxiliary(base.modelComparison);
  const profile = options.profile ?? getProfile(base.profile?.id ?? 'lenient');
  const outcomes = buildOutcomes({
    dimensions: base.dimensions,
    extras: base.extras,
    llmConfirmations: base.llmConfirmations,
    llmConfidence,
    auxiliaryConfidence,
    llmCopyForAuxiliary,
    profile,
    imageByteSize: inputBuffer.byteLength,
    advisoryLlmOutcomes: options.advisoryLlmOutcomes !== false,
  });

  const decision = buildV25Decision(outcomes);
  const verdictV25 = verdictFromV25Decision(decision);
  const verdictLegacy = tierToLegacyVerdict(verdictV25);
  const feedbackV25 = generateFeedbackV25(outcomes);
  const feedbackV2 = Array.isArray(base.feedback) ? base.feedback : [];

  const tokenCost = estimateClaudeSonnetCost(extractSonnetUsage(base.modelComparison) ?? {});

  let signals: V25Signals | undefined;
  if (base.cvSignal !== undefined) {
    const llmSignal = extractLlmSignal(base.modelComparison);
    signals = {
      cv: base.cvSignal,
      ...(llmSignal !== undefined && { llm: llmSignal }),
      consensus: verdictV25,
    };
  }

  const v25: V25AssessmentResult = {
    ...(base as V2AssessmentResult),
    version: '2.5',
    verdict: verdictV25,
    verdictLegacy,
    feedback: feedbackV25,
    outcomes,
    decision,
    tokenCost,
    ...(signals !== undefined && { signals }),
    verdictV25,
    feedbackV25,
    feedbackV2,
    verdictV2,
    verdictLegacyV2,
  };

  return v25;
}
