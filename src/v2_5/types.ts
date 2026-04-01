import type { TierVerdict, V2AssessmentResult } from '../v2/types';

export type OutcomeCode =
  | 'HEAD_TILT'
  | 'SHADOW_ON_FACE'
  | 'WEARING_GLASSES'
  | 'BLURRY'
  | 'TOO_DARK'
  | 'EXPRESSION_NOT_NEUTRAL'
  | 'EARS_OBSTRUCTED'
  | 'SHOULDERS_NOT_VISIBLE'
  | 'DOCUMENT_PHOTO'
  | 'HEAD_COVERING'
  | 'BACKGROUND_CLUTTER'
  | 'RESOLUTION_TOO_SMALL'
  | 'FILE_SIZE_TOO_SMALL'
  | 'GREAT_PHOTO';

export type OutcomeSource = 'cv' | 'llm' | 'extra' | 'policy';
export type RemediationEffort = 'minor_edit' | 'retake';

export interface OutcomeResult {
  code: OutcomeCode;
  severity: 'info' | 'warning' | 'fail';
  source: OutcomeSource;
  reason: string;
  confidence?: number;
  remediationEffort?: RemediationEffort;
}

export interface TokenCostTelemetry {
  provider: 'claude' | 'gemini';
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedUsdInput: number;
  estimatedUsdOutput: number;
  estimatedUsdTotal: number;
}

export interface V25Decision {
  hardFailCodes: OutcomeCode[];
  fixableCodes: OutcomeCode[];
  customerOutcome: 'GREAT_PHOTO' | 'FIXABLE_MINOR' | 'RETAKE_REQUIRED';
}

export interface V25Signals {
  /** CV-only verdict (dimensions + extras) before LLM confirmation. */
  cv: TierVerdict;
  /** What the LLM independently concluded from confidence scores. Undefined if LLM was not called. */
  llm?: TierVerdict;
  /** Final verdict after all overrides — always equals the top-level `verdict` field. */
  consensus: TierVerdict;
}

export interface V25AssessmentResult extends V2AssessmentResult {
  version: '2.5';
  outcomes: OutcomeResult[];
  decision: V25Decision;
  tokenCost?: TokenCostTelemetry;
  /** CV vs LLM signal transparency. Present when a full assessment ran (not on early-exit paths). */
  signals?: V25Signals;
  verdictV25: TierVerdict;
  /** Customer-facing bullets derived from structured outcomes (V2.5). */
  feedbackV25: string[];
  /** Original V2 feedback bullets (before V2.5 override of `feedback`). */
  feedbackV2: string[];
  /** Tier verdict from the underlying V2 scorer (before V2.5 override). */
  verdictV2: TierVerdict;
  verdictLegacyV2: V2AssessmentResult['verdictLegacy'];
}

