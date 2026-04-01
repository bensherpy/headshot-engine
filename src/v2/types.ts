/**
 * V2 Headshot Assessment — Type definitions.
 * All types for the 6-dimension, profile-based assessment engine.
 */

export type DimensionId = 'sharpness' | 'lighting' | 'framing' | 'pose' | 'background' | 'technical';

export type Severity = 'pass' | 'info' | 'warning' | 'fail';

export type TierVerdict = 'good' | 'fixable' | 'bad';

/** Automated correction steps the server may apply for fixable-tier assessments. */
export type CorrectionId = 'autoContrast' | 'brightnessNormalise' | 'cropAdjust';

export interface DimensionFixability {
  /** Raw score at or below this (and severity not pass/info) is fixable if corrections is non-empty. */
  fixableScoreMax: number;
  corrections: CorrectionId[];
}

export interface DimensionResult {
  dimension: DimensionId;
  /** 0–100, higher = worse */
  rawScore: number;
  severity: Severity;
  /** Human-readable explanation */
  evidence: string;
  /** Raw intermediate values for debugging */
  metrics: Record<string, number>;
  /** Set after tiering: true = fixable band, false = not auto-fixable, undefined = good / N/A */
  fixable?: boolean;
}

export interface NormalizedBbox {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface VisionFaceResult {
  faceCount: number;
  primaryFace: {
    bbox: NormalizedBbox;
    landmarks: VisionLandmark[];
    rollDeg: number;
    yawDeg: number;
    pitchDeg: number;
    detectionConfidence: number;
  } | null;
  glassesDetected: boolean;
}

export interface VisionLandmark {
  type: number;
  position: { x: number; y: number };
}

/**
 * Shared context built once and passed to all metric modules.
 * All pixel buffers are single-channel grayscale.
 */
export interface AssessmentContext {
  /** Preprocessed JPEG buffer (for LLM pass) */
  imageBuffer: Buffer;
  /** Face ROI grayscale at original resolution */
  faceRoiGray: Buffer;
  faceRoiW: number;
  faceRoiH: number;
  /** Face ROI normalized to 256px height for resolution-invariant metrics */
  normRoiGray: Buffer;
  normRoiW: number;
  normRoiH: number;
  /** Full image grayscale */
  fullGray: Buffer;
  fullW: number;
  fullH: number;
  /** Processed image dimensions */
  imgW: number;
  imgH: number;
  /** Face bbox in normalized 0–1 coords */
  faceBbox: NormalizedBbox;
  /** Face pixel coords */
  facePixelBbox: { xMin: number; yMin: number; w: number; h: number };
  /** Anchor for relative metrics — avoids skin-tone bias */
  faceMeanLuminance: number;
  faceMedianLuminance: number;
  /** Luminance histogram stats */
  faceP25: number;
  faceP75: number;
  /** Vision API landmarks */
  landmarks: VisionLandmark[];
  /** Raw Vision face annotation for pose angles etc. */
  visionFace: VisionFaceResult;
}

export interface ExtraCheckResult {
  id: string;
  passed: boolean;
  evidence: string;
}

export type ExtraCheck = {
  id: string;
  evaluate: (ctx: AssessmentContext) => ExtraCheckResult;
};

export interface ProgramProfile {
  id: string;
  name: string;
  dimensions: Record<DimensionId, number>; // 1–10 dials
  extras: ExtraCheck[];
  /** Per-dimension auto-fix eligibility. Omit a dimension or use empty corrections → never fixable (bad). */
  fixability?: Partial<Record<DimensionId, DimensionFixability>>;
}

export interface V2AssessOptions {
  profileId?: string;
  /** When provided, used directly instead of looking up by profileId. Runtime override for in-memory profile tuning. */
  profile?: ProgramProfile;
  skipLlm?: boolean;
  /**
   * When false, LLM runs only on **borderline** dimensions (faster, not recommended for production).
   * When true or omitted, LLM evaluates **all** dimensions every time (default) — CV + full LLM review.
   */
  forceLlm?: boolean;
  llmProvider?: 'gemini' | 'claude';
  /** When true, do not run or return base64-corrected image (keeps batch JSON small). */
  omitCorrectedImage?: boolean;
  /** When true, omit `diagnostics` from the JSON (smaller payloads; default false). */
  omitDiagnostics?: boolean;
  /**
   * V2.5 only: when false, LLM soft band (confidence above advisory floor but below confirmation)
   * does not create advisory outcomes — matches pre–advisory-tuning behavior. Default true.
   */
  advisoryLlmOutcomes?: boolean;
}

/** Trial / internal: CV vs LLM split for tooling. See `buildV2Diagnostics` in diagnostics.ts. */
export type V2LlmDiagnostics = {
  evaluatedDimensionIds: DimensionId[];
  byDimension: Partial<
    Record<DimensionId, { confirmedIssue: boolean; confidence: number | undefined }>
  >;
  observation?: string;
  /** Applicant-facing; omit from internal dashboards if you only want structured LLM output. */
  synopsis?: string;
  llmSignal?: TierVerdict;
  provider?: 'claude' | 'gemini';
};

export type V2DiagnosticsPayload = {
  schemaVersion: '2.5';
  cvDimensionsBeforeLlm: DimensionResult[];
  cvKnownGaps: string[];
  extrasSnapshot: ExtraCheckResult[];
  llm?: V2LlmDiagnostics;
};

export interface V2AssessmentResult {
  verdict: TierVerdict;
  /** pass | review | fail for clients that still expect the legacy tri-state. */
  verdictLegacy: 'pass' | 'fail' | 'review';
  dimensions: DimensionResult[];
  extras: ExtraCheckResult[];
  /** Correction ids that apply to this fixable verdict (deduped, stable order). Empty when not fixable. */
  corrections: CorrectionId[];
  /** JPEG base64 (no data: prefix) when verdict is fixable and omitCorrectedImage is false. */
  correctedImageBase64?: string;
  /** Short applicant-facing bullets; prefer `diagnostics` for structured CV vs LLM comparison. */
  feedback: string[];
  llmUsed: boolean;
  llmConfirmations?: Record<string, boolean>;
  /** CV-only verdict derived BEFORE the LLM confirmation pass (dimensions + extras, no LLM override). */
  cvSignal?: TierVerdict;
  /** Optional LLM diagnostic payload (provider-specific shape). */
  modelComparison?:
    | {
        provider: 'claude';
        sonnet: Record<string, boolean>;
        sonnetConfidence?: Record<string, number>;
        /** Parsed from LLM JSON alongside dimensions; used for V2.5 outcomes. */
        auxiliaryConfidence?: { document_photo: number; shoulders: number };
        sonnetObservation?: string;
        sonnetSynopsis: string;
        sonnetUsage?: { inputTokens?: number; outputTokens?: number };
        /** Max per-dimension confidence (0–1) mapped to good | fixable | bad. */
        llmSignal?: TierVerdict;
        models: Array<{ model: 'sonnet'; durationMs: number; error?: string }>;
      }
    | {
        provider: 'gemini';
        flash: Record<string, boolean>;
        flashConfidence?: Record<string, number>;
        auxiliaryConfidence?: { document_photo: number; shoulders: number };
        flashSynopsis: string;
        llmSignal?: TierVerdict;
        models: Array<{ model: 'flash'; durationMs: number; error?: string }>;
      }
    | {
        // Legacy/transition shape retained for historical batch files.
        pro: Record<string, boolean>;
        flash: Record<string, boolean>;
        proSynopsis: string;
        flashSynopsis: string;
        models: Array<{ model: 'pro' | 'flash'; durationMs: number; error?: string }>;
      };
  profile: { id: string; name: string };
  timings: {
    preprocessMs: number;
    visionMs: number;
    metricsMs: number;
    llmMs?: number;
    correctionsMs?: number;
    totalMs: number;
  };
  raw: Record<string, unknown>;
  /** CV-before-LLM snapshot, known CV gaps, normalized LLM view (schema 2.5). Omitted when `omitDiagnostics` is set. */
  diagnostics?: V2DiagnosticsPayload;
}
