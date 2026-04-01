/**
 * V2.5-style diagnostic payload: separate “what CV scored before LLM” from “what the LLM concluded”,
 * plus static notes on CV blind spots. Intended for internal tooling / experiments; `feedback` stays applicant-oriented.
 */

import type {
  DimensionId,
  DimensionResult,
  ExtraCheckResult,
  V2AssessmentResult,
  V2DiagnosticsPayload,
  V2LlmDiagnostics,
} from './types';

export const CV_KNOWN_GAPS: string[] = [
  'Framing score = crop, face size, centering — not ear visibility, smile/teeth, or passport-specific rules.',
  'Pose uses Vision head angles (yaw/pitch/roll) — not expression, mouth open, or “neutral face” rules.',
  'Background is a simple heuristic — not document-style “plain white” enforcement.',
  'Technical aggregates contrast/compression proxies — not glasses (see extras / Vision flags where available).',
  'JPEG EXIF orientation is normalized in preprocess; bitmap-only sideways photos are not auto-fixed.',
  'Quality floor (extras) uses sharpness/lighting/technical metrics — independent of LLM synopsis.',
];

const ALL_DIMENSION_IDS: DimensionId[] = [
  'sharpness',
  'lighting',
  'framing',
  'pose',
  'background',
  'technical',
];

export function cloneDimensionsSnapshot(dimensions: DimensionResult[]): DimensionResult[] {
  return dimensions.map((d) => ({
    ...d,
    metrics: { ...d.metrics },
  }));
}

function extractLlmDiagnostics(
  llmConfirmations: Record<string, boolean> | undefined,
  modelComparison: V2AssessmentResult['modelComparison'],
): V2LlmDiagnostics | undefined {
  if (!llmConfirmations || Object.keys(llmConfirmations).length === 0) return undefined;

  const evaluatedDimensionIds = Object.keys(llmConfirmations).filter((k): k is DimensionId =>
    ALL_DIMENSION_IDS.includes(k as DimensionId),
  );

  let confidence: Record<string, number> | undefined;
  let observation: string | undefined;
  let synopsis: string | undefined;
  let llmSignal: V2LlmDiagnostics['llmSignal'];
  let provider: V2LlmDiagnostics['provider'];

  if (modelComparison && 'provider' in modelComparison && modelComparison.provider) {
    provider = modelComparison.provider;
    if (modelComparison.provider === 'claude') {
      confidence = modelComparison.sonnetConfidence;
      observation = modelComparison.sonnetObservation;
      synopsis = modelComparison.sonnetSynopsis;
      llmSignal = modelComparison.llmSignal;
    } else if (modelComparison.provider === 'gemini') {
      confidence = modelComparison.flashConfidence;
      synopsis = modelComparison.flashSynopsis;
      llmSignal = modelComparison.llmSignal;
    }
  }

  const byDimension: V2LlmDiagnostics['byDimension'] = {};
  for (const id of evaluatedDimensionIds) {
    byDimension[id] = {
      confirmedIssue: llmConfirmations[id] === true,
      confidence: confidence?.[id],
    };
  }

  return {
    evaluatedDimensionIds,
    byDimension,
    observation,
    synopsis,
    llmSignal,
    provider,
  };
}

export function buildV2Diagnostics(
  cvDimensionsBeforeLlm: DimensionResult[],
  extras: ExtraCheckResult[],
  llmConfirmations: Record<string, boolean> | undefined,
  modelComparison: V2AssessmentResult['modelComparison'],
): V2DiagnosticsPayload {
  return {
    schemaVersion: '2.5',
    cvDimensionsBeforeLlm: cloneDimensionsSnapshot(cvDimensionsBeforeLlm),
    cvKnownGaps: [...CV_KNOWN_GAPS],
    extrasSnapshot: extras.map((e) => ({ ...e })),
    llm: extractLlmDiagnostics(llmConfirmations, modelComparison),
  };
}
