/**
 * V2 Headshot Assessment — Main orchestrator.
 * Pipeline: preprocess → Vision API → build context → 6 metrics (parallel) → score → LLM confirm → feedback.
 */

import { preprocess, getSharp } from './preprocess';
import { detectFaces } from './vision';
import { assessSharpness } from './metrics/sharpness';
import { assessLighting } from './metrics/lighting';
import { assessFraming } from './metrics/framing';
import { assessPose } from './metrics/pose';
import { assessBackground } from './metrics/background';
import { assessTechnical } from './metrics/technical';
import { scoreDimension } from './scoring';
import { getProfile, listProfiles, DEFAULT_PROFILE_ID } from './profiles/index';
import { runConfirmationPass } from './llm/confirmation';
import { generateFeedback } from './feedback';
import { checkQualityFloor } from './metrics/quality-floor';
import { applyCorrections } from './corrections';
import { deriveTierVerdict, stampDimensionFixableFlags, tierToLegacyVerdict } from './derive-tier';
import { buildV2Diagnostics, cloneDimensionsSnapshot } from './diagnostics';
import type {
  AssessmentContext,
  V2AssessOptions,
  V2AssessmentResult,
  DimensionResult,
  DimensionId,
} from './types';

const NORMALIZED_FACE_HEIGHT = 256;

/** Compute histogram percentiles from a grayscale buffer. */
function computeHistogramStats(data: Buffer): {
  mean: number;
  median: number;
  p25: number;
  p75: number;
} {
  const n = data.length;
  if (n === 0) return { mean: 128, median: 128, p25: 64, p75: 192 };

  // Build histogram (faster than sorting for large buffers)
  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = data[i];
    hist[v]++;
    sum += v;
  }

  const mean = sum / n;

  // Percentiles from cumulative histogram
  function percentileFromHist(p: number): number {
    const target = Math.floor(p * n);
    let cumulative = 0;
    for (let i = 0; i < 256; i++) {
      cumulative += hist[i];
      if (cumulative >= target) return i;
    }
    return 255;
  }

  return {
    mean,
    median: percentileFromHist(0.5),
    p25: percentileFromHist(0.25),
    p75: percentileFromHist(0.75),
  };
}

export async function assessHeadshotV2(
  inputBuffer: Buffer,
  options: V2AssessOptions = {},
): Promise<V2AssessmentResult> {
  const totalStart = Date.now();
  const profileId = options.profileId || DEFAULT_PROFILE_ID;
  const profile = options.profile ?? getProfile(profileId);

  // 1. Preprocess
  const preprocessStart = Date.now();
  const pp = await preprocess(inputBuffer);
  const preprocessMs = Date.now() - preprocessStart;

  // 2. Vision API
  const visionStart = Date.now();
  const visionResult = await detectFaces(pp.buffer, pp.width, pp.height);
  const visionMs = Date.now() - visionStart;

  // Early exit: no face
  if (visionResult.faceCount === 0 || !visionResult.primaryFace) {
    return {
      verdict: 'bad',
      verdictLegacy: 'fail',
      dimensions: [],
      extras: [],
      corrections: [],
      feedback: visionResult.faceCount === 0
        ? ['No face detected in the photo. Please upload a clear headshot.']
        : ['Could not analyze the face. Please upload a clearer photo.'],
      llmUsed: false,
      profile: { id: profile.id, name: profile.name },
      timings: { preprocessMs, visionMs, metricsMs: 0, totalMs: Date.now() - totalStart },
      raw: { faceCount: visionResult.faceCount },
      ...(options.omitDiagnostics ? {} : { diagnostics: buildV2Diagnostics([], [], undefined, undefined) }),
    };
  }

  // Early exit: multiple faces
  if (visionResult.faceCount > 1) {
    return {
      verdict: 'bad',
      verdictLegacy: 'fail',
      dimensions: [],
      extras: [],
      corrections: [],
      feedback: [`${visionResult.faceCount} faces detected. Please upload a photo with only one person.`],
      llmUsed: false,
      profile: { id: profile.id, name: profile.name },
      timings: { preprocessMs, visionMs, metricsMs: 0, totalMs: Date.now() - totalStart },
      raw: { faceCount: visionResult.faceCount },
      ...(options.omitDiagnostics ? {} : { diagnostics: buildV2Diagnostics([], [], undefined, undefined) }),
    };
  }

  // 3. Build AssessmentContext
  const metricsStart = Date.now();
  const Sharp = getSharp();
  const face = visionResult.primaryFace;
  const bbox = face.bbox;

  const xMinPx = Math.max(0, Math.floor(bbox.xMin * pp.width));
  const yMinPx = Math.max(0, Math.floor(bbox.yMin * pp.height));
  const wPx = Math.min(pp.width - xMinPx, Math.ceil((bbox.xMax - bbox.xMin) * pp.width));
  const hPx = Math.min(pp.height - yMinPx, Math.ceil((bbox.yMax - bbox.yMin) * pp.height));

  if (wPx < 10 || hPx < 10) {
    return {
      verdict: 'bad',
      verdictLegacy: 'fail',
      dimensions: [],
      extras: [],
      corrections: [],
      feedback: ['Face region is too small to analyze. Please upload a larger, clearer photo.'],
      llmUsed: false,
      profile: { id: profile.id, name: profile.name },
      timings: { preprocessMs, visionMs, metricsMs: 0, totalMs: Date.now() - totalStart },
      raw: { facePixelW: wPx, facePixelH: hPx },
      ...(options.omitDiagnostics ? {} : { diagnostics: buildV2Diagnostics([], [], undefined, undefined) }),
    };
  }

  // Extract face ROI, normalized ROI, and full image grayscale in parallel
  const [faceRoi, fullGray] = await Promise.all([
    Sharp(pp.buffer)
      .extract({ left: xMinPx, top: yMinPx, width: wPx, height: hPx })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true }),
    Sharp(pp.buffer)
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);

  const faceRoiGray = faceRoi.data;
  const faceRoiW = faceRoi.info.width;
  const faceRoiH = faceRoi.info.height;

  // Normalized ROI (256px height)
  let normRoiGray: Buffer, normRoiW: number, normRoiH: number;
  if (faceRoiH > NORMALIZED_FACE_HEIGHT) {
    const scale = NORMALIZED_FACE_HEIGHT / faceRoiH;
    const targetW = Math.max(8, Math.round(faceRoiW * scale));
    const norm = await Sharp(faceRoiGray, { raw: { width: faceRoiW, height: faceRoiH, channels: 1 } })
      .resize(targetW, NORMALIZED_FACE_HEIGHT, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    normRoiGray = norm.data;
    normRoiW = norm.info.width;
    normRoiH = norm.info.height;
  } else {
    normRoiGray = faceRoiGray;
    normRoiW = faceRoiW;
    normRoiH = faceRoiH;
  }

  // Compute face luminance stats (the anchor for relative metrics)
  const faceStats = computeHistogramStats(faceRoiGray);

  const ctx: AssessmentContext = {
    imageBuffer: pp.buffer,
    faceRoiGray,
    faceRoiW,
    faceRoiH,
    normRoiGray,
    normRoiW,
    normRoiH,
    fullGray: fullGray.data,
    fullW: fullGray.info.width,
    fullH: fullGray.info.height,
    imgW: pp.width,
    imgH: pp.height,
    faceBbox: bbox,
    facePixelBbox: { xMin: xMinPx, yMin: yMinPx, w: wPx, h: hPx },
    faceMeanLuminance: faceStats.mean,
    faceMedianLuminance: faceStats.median,
    faceP25: faceStats.p25,
    faceP75: faceStats.p75,
    landmarks: face.landmarks,
    visionFace: visionResult,
  };

  // 4. Run all 6 metric modules
  const rawDimensions: DimensionResult[] = [
    assessSharpness(ctx),
    assessLighting(ctx),
    assessFraming(ctx),
    assessPose(ctx),
    assessBackground(ctx),
    assessTechnical(ctx),
  ];

  // 5. Apply scoring from profile dials
  let dimensions = rawDimensions.map((d) => ({
    ...d,
    severity: scoreDimension(d.rawScore, profile.dimensions[d.dimension]),
  }));

  const cvDimensionsBeforeLlm = cloneDimensionsSnapshot(dimensions);

  // 6. Run extras (profile-specific) + profile-independent quality floor
  const extras = [
    ...profile.extras.map((check) => check.evaluate(ctx)),
    checkQualityFloor(dimensions),
  ];

  // CV signal: tier derived from pre-LLM dimension scores + extras (before any LLM override)
  const cvSignal = deriveTierVerdict(cvDimensionsBeforeLlm, extras, profile).verdict;

  const metricsMs = Date.now() - metricsStart;

  // 7. LLM confirmation pass (if enabled and borderline cases exist)
  let llmUsed = false;
  let llmConfirmations: Record<string, boolean> | undefined;
  let modelComparison: any = undefined;
  let llmMs: number | undefined;

  const llmProvider = options.llmProvider || 'gemini';
  const hasLlmKey = llmProvider === 'claude' ? !!process.env.ANTHROPIC_API_KEY : !!process.env.GEMINI_API_KEY;
  /** Default true: every successful assess runs the LLM on all dimensions (with API keys). Set forceLlm:false for borderline-only. */
  const forceLlm =
    options.skipLlm || !hasLlmKey ? false : options.forceLlm !== undefined ? options.forceLlm : true;
  if (!options.skipLlm && hasLlmKey) {
    const confirmation = await runConfirmationPass(
      dimensions,
      profile,
      pp.buffer,
      llmProvider,
      forceLlm,
      extras,
    );
    dimensions = confirmation.dimensions;
    llmUsed = confirmation.llmUsed;
    llmConfirmations = confirmation.confirmations;
    modelComparison = confirmation.modelComparison;
    llmMs = confirmation.llmMs;
  }

  /**
   * Tier is derived from final dimension state after LLM; fixable requires at least one applicable correction id; bad always wins; extras failures always bad.
   */
  dimensions = stampDimensionFixableFlags(dimensions, profile);
  const { verdict, pendingCorrectionIds } = deriveTierVerdict(dimensions, extras, profile);
  const verdictLegacy = tierToLegacyVerdict(verdict);
  const corrections = verdict === 'fixable' ? pendingCorrectionIds : [];

  let correctionsMs: number | undefined;
  let correctedImageBase64: string | undefined;
  if (verdict === 'fixable' && !options.omitCorrectedImage && corrections.length > 0) {
    const c0 = Date.now();
    const { buffer: corrected, applied } = await applyCorrections(pp.buffer, corrections, dimensions, {
      faceBbox: ctx.faceBbox,
      imgW: ctx.imgW,
      imgH: ctx.imgH,
    });
    correctionsMs = Date.now() - c0;
    if (applied.length > 0) correctedImageBase64 = corrected.toString('base64');
  }

  const feedback = generateFeedback(dimensions, extras, verdict);

  const totalMs = Date.now() - totalStart;

  const diagnostics = !options.omitDiagnostics
    ? buildV2Diagnostics(cvDimensionsBeforeLlm, extras, llmConfirmations, modelComparison)
    : undefined;

  return {
    verdict,
    verdictLegacy,
    dimensions,
    extras,
    corrections,
    correctedImageBase64,
    feedback,
    llmUsed,
    llmConfirmations,
    cvSignal,
    modelComparison,
    profile: { id: profile.id, name: profile.name },
    timings: { preprocessMs, visionMs, metricsMs, llmMs, correctionsMs, totalMs },
    raw: {
      faceCount: visionResult.faceCount,
      faceBbox: bbox,
      faceMeanLuminance: faceStats.mean,
      faceMedianLuminance: faceStats.median,
      glassesDetected: visionResult.glassesDetected,
      detectionConfidence: face.detectionConfidence,
    },
    ...(diagnostics != null && { diagnostics }),
  };
}

export { listProfiles, getProfile } from './profiles/index';
