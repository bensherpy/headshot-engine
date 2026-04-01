/**
 * LLM confirmation pass orchestrator.
 * When `forceLlm` is true (default from assessHeadshotV2), the LLM scores **all** dimensions.
 * When `forceLlm` is false, only **borderline** dimensions are sent (faster).
 * If LLM denies an issue, severity is downgraded to 'info'.
 */

import type { DimensionResult, ProgramProfile, ExtraCheckResult } from '../types';
import { isBorderline } from '../scoring';
import { confirmWithGeminiFlash } from './gemini';
import { confirmWithClaude } from './claude';
import { mergeSynopsisWithFailedExtras } from './prompt-builder';
import { deriveLlmSignalFromMaxConfidence } from './llm-signals';

export interface ConfirmationResult {
  dimensions: DimensionResult[];
  llmUsed: boolean;
  confirmations?: Record<string, boolean>;
  llmMs: number;
  /** If parallel mode: both model results for comparison */
  modelComparison?: {
    provider?: 'claude' | 'gemini';
    pro?: Record<string, boolean>;
    flash?: Record<string, boolean>;
    proSynopsis?: string;
    flashSynopsis?: string;
    sonnet?: Record<string, boolean>;
    sonnetSynopsis?: string;
    sonnetUsage?: { inputTokens?: number; outputTokens?: number };
    models: Array<{ model: 'pro' | 'flash' | 'sonnet'; durationMs: number; error?: string }>;
  };
}

export async function runConfirmationPass(
  dimensions: DimensionResult[],
  profile: ProgramProfile,
  imageBuffer: Buffer,
  provider: 'gemini' | 'claude' = 'gemini',
  forceLlm = false,
  extras: ExtraCheckResult[] = [],
): Promise<ConfirmationResult> {
  const failedExtras = extras.filter((e) => !e.passed);

  // Find borderline dimensions, or all dimensions if forceLlm is set
  const borderline = forceLlm
    ? dimensions
    : dimensions.filter((d) => {
        const dial = profile.dimensions[d.dimension];
        return isBorderline(d.rawScore, dial);
      });

  if (borderline.length === 0) {
    return { dimensions, llmUsed: false, llmMs: 0 };
  }

  const flaggedPayload = borderline.map((d) => ({
    dimension: d.dimension,
    rawScore: d.rawScore,
    evidence: d.evidence,
  }));
  const evaluatedDims = borderline.map((d) => d.dimension);

  const start = Date.now();
  let confirmations: Record<string, boolean>;
  let modelComparison: any = undefined;

  try {
    if (provider === 'claude') {
      const result = await confirmWithClaude(imageBuffer, flaggedPayload, profile, failedExtras);
      confirmations = result.confirmations;
      const synopsisOut = mergeSynopsisWithFailedExtras(result.synopsis, failedExtras);
      modelComparison = {
        provider: 'claude',
        sonnet: result.confirmations,
        sonnetConfidence: result.confidence,
        auxiliaryConfidence: result.auxiliaryConfidence,
        sonnetObservation: result.observation,
        sonnetSynopsis: synopsisOut,
        sonnetUsage: result.usage,
        llmSignal: deriveLlmSignalFromMaxConfidence(result.confidence, evaluatedDims),
        models: [{ model: 'sonnet', durationMs: result.durationMs, error: result.error }],
      };
    } else {
      const result = await confirmWithGeminiFlash(imageBuffer, flaggedPayload, profile, failedExtras);
      confirmations = result.confirmations;
      const synopsisOut = mergeSynopsisWithFailedExtras(result.synopsis, failedExtras);
      modelComparison = {
        provider: 'gemini',
        flash: result.confirmations,
        flashConfidence: result.confidence,
        auxiliaryConfidence: result.auxiliaryConfidence,
        flashSynopsis: synopsisOut,
        llmSignal: deriveLlmSignalFromMaxConfidence(result.confidence, evaluatedDims),
        models: [{ model: 'flash', durationMs: result.durationMs, error: result.error }],
      };
    }
  } catch (err) {
    console.error('[v2] confirmation pass failed (%s): %s', provider, (err as Error)?.message ?? String(err));
    // LLM failed — keep original scores
    return { dimensions, llmUsed: false, llmMs: Date.now() - start };
  }

  const llmMs = Date.now() - start;

  // Apply LLM overrides
  const updated = dimensions.map((d) => {
    const llmConfirmed = confirmations[d.dimension];
    if (!(d.dimension in confirmations)) return d;

    if (llmConfirmed === false) {
      // LLM cleared it — downgrade to info
      return {
        ...d,
        severity: 'info' as const,
        evidence: d.evidence + ' (LLM review: appears acceptable)',
      };
    }

    if (llmConfirmed === true && d.severity === 'pass') {
      // LLM caught something CV missed — upgrade to warning with dimension-specific message
      const llmMessages: Record<string, string> = {
        sharpness: 'The photo may appear soft or blurry. Please retake with better focus.',
        lighting: 'Uneven lighting or shadows detected on your face. Try facing a window or diffused light source.',
        framing: 'The framing or angle looks off. Please shoot straight-on with your head and shoulders centred.',
        pose: 'Your pose needs adjustment — please look directly at the camera with eyes open and a neutral expression.',
        background: 'The background appears distracting or cluttered. Use a plain, light-coloured wall or backdrop.',
        technical: 'Technical quality issues detected. Try retaking in better lighting with a steady hand.',
      };
      return {
        ...d,
        severity: 'warning' as const,
        evidence: llmMessages[d.dimension] ?? 'Issue detected by visual review. Please retake this photo.',
      };
    }

    return d;
  });

  return {
    dimensions: updated,
    llmUsed: true,
    confirmations,
    modelComparison,
    llmMs,
  };
}
