/**
 * Headshot Engine V2.5 outcomes: structured customer-facing issue codes + remediation effort.
 * This layer sits on top of the existing V2 dimension/extras pipeline.
 */

import type { DimensionId, DimensionResult, ExtraCheckResult, ProgramProfile, TierVerdict } from '../v2/types';
import { dialToThreshold } from '../v2/llm/prompt-builder';
import { getProfile } from '../v2/profiles/index';
import type { OutcomeCode, OutcomeResult, RemediationEffort, V25Decision } from './types';

const BYTE_SIZE_TOO_SMALL = 12 * 1024;

/**
 * LLM confidence above this (but below the per-profile confirmation ceiling) generates a soft advisory
 * outcome — severity 'warning', remediationEffort 'minor_edit' → routes to 'fixable', never 'bad'.
 * Matches GOOD_CEILING in llm-signals.ts so the advisory and llmSignal fields are always consistent.
 */
const ADVISORY_CONFIDENCE_THRESHOLD = 0.30;

function effortForCode(code: OutcomeCode): RemediationEffort {
  switch (code) {
    case 'HEAD_TILT':
    case 'SHADOW_ON_FACE':
    case 'TOO_DARK':
    case 'BLURRY':
      return 'minor_edit';
    case 'WEARING_GLASSES':
    case 'EXPRESSION_NOT_NEUTRAL':
    case 'EARS_OBSTRUCTED':
    case 'SHOULDERS_NOT_VISIBLE':
    case 'DOCUMENT_PHOTO':
    case 'HEAD_COVERING':
    case 'BACKGROUND_CLUTTER':
    case 'RESOLUTION_TOO_SMALL':
    case 'FILE_SIZE_TOO_SMALL':
      return 'retake';
    case 'GREAT_PHOTO':
      return 'minor_edit';
    default:
      return 'retake';
  }
}

function mapDimensionToOutcome(d: DimensionResult): OutcomeResult | null {
  if (d.severity === 'pass' || d.severity === 'info') return null;

  const effort = (code: OutcomeCode): OutcomeResult => ({
    code,
    severity: d.severity === 'fail' ? 'fail' : 'warning',
    source: 'cv',
    reason: d.evidence,
    remediationEffort: effortForCode(code),
  });

  switch (d.dimension) {
    case 'pose': {
      const roll = Math.abs(d.metrics.rollDeg ?? d.metrics.roll ?? 0);
      const mouth = d.metrics.mouthOpenRatio ?? 0;
      const evidence = d.evidence.toLowerCase();
      if (roll > 5 || evidence.includes('tilt')) {
        return { ...effort('HEAD_TILT'), confidence: roll > 8 ? 0.9 : 0.75 };
      }
      if (mouth > 0.2 || evidence.includes('mouth')) {
        return effort('EXPRESSION_NOT_NEUTRAL');
      }
      return effort('EXPRESSION_NOT_NEUTRAL');
    }
    case 'lighting':
      return effort('SHADOW_ON_FACE');
    case 'sharpness':
      return effort('BLURRY');
    case 'technical': {
      const contrast = d.metrics.contrastSpread ?? 0;
      const facePx = d.metrics.facePixelHeight ?? 0;
      if (facePx > 0 && facePx < 180) return effort('RESOLUTION_TOO_SMALL');
      if (contrast < 80) return effort('TOO_DARK');
      return effort('BLURRY');
    }
    case 'framing':
      return effort('EARS_OBSTRUCTED');
    case 'background':
      return effort('BACKGROUND_CLUTTER');
    default:
      return null;
  }
}

function mapExtraToOutcome(extra: ExtraCheckResult): OutcomeResult | null {
  if (extra.passed) return null;
  if (extra.id === 'glasses_present') {
    return {
      code: 'WEARING_GLASSES',
      severity: 'fail',
      source: 'extra',
      reason: extra.evidence,
      remediationEffort: 'retake',
    };
  }
  if (extra.id === 'shoulders_not_visible') {
    return {
      code: 'SHOULDERS_NOT_VISIBLE',
      severity: 'fail',
      source: 'extra',
      reason: extra.evidence,
      remediationEffort: 'retake',
    };
  }
  if (extra.id === 'quality_floor') {
    const text = extra.evidence.toLowerCase();
    const codes: OutcomeCode[] = [];
    if (text.includes('acutance')) codes.push('BLURRY');
    if (text.includes('overhead') || text.includes('top-bottom')) codes.push('SHADOW_ON_FACE');
    if (text.includes('contrast')) codes.push('TOO_DARK');
    if (codes.length === 0) codes.push('BLURRY');
    return {
      code: codes[0],
      severity: 'fail',
      source: 'extra',
      reason: extra.evidence,
      remediationEffort: 'retake',
    };
  }
  return {
    code: 'BLURRY',
    severity: 'warning',
    source: 'extra',
    reason: extra.evidence,
    remediationEffort: 'retake',
  };
}

function mapLlmToOutcomes(
  llmConfirmations: Record<string, boolean> | undefined,
  confidence: Record<string, number> | undefined,
  dimensions: DimensionResult[],
  advisoryLlmOutcomes: boolean,
): OutcomeResult[] {
  if (!llmConfirmations) return [];
  const out: OutcomeResult[] = [];
  const dimById = new Map(dimensions.map((d) => [d.dimension, d]));

  (Object.keys(llmConfirmations) as DimensionId[]).forEach((dim) => {
    const confirmed = llmConfirmations[dim] === true;
    const conf = confidence?.[dim] ?? 0;
    // Advisory: LLM had notable confidence but below the per-profile confirmation ceiling.
    const isAdvisory =
      advisoryLlmOutcomes && !confirmed && conf > ADVISORY_CONFIDENCE_THRESHOLD;
    if (!confirmed && !isAdvisory) return;

    const base = dimById.get(dim);
    // If CV already flagged this dimension at warning/fail level, the advisory adds no information —
    // mapDimensionToOutcome already captured it; skip to avoid duplicate outcomes.
    if (isAdvisory && base && (base.severity === 'warning' || base.severity === 'fail')) return;

    const severity: 'warning' | 'fail' = confirmed
      ? (base?.severity === 'fail' ? 'fail' : 'warning')
      : 'warning';

    const push = (code: OutcomeCode, reason: string) => {
      out.push({
        code,
        severity,
        source: 'llm',
        reason,
        confidence: conf,
        // Advisory outcomes are always minor_edit → fixable, regardless of the code's usual effort.
        // Confirmed outcomes follow the code's natural effort (retake codes → bad, minor_edit → fixable).
        remediationEffort: isAdvisory ? 'minor_edit' : effortForCode(code),
      });
    };

    switch (dim) {
      case 'pose':
        push(
          isAdvisory ? 'HEAD_TILT' : 'EXPRESSION_NOT_NEUTRAL',
          isAdvisory
            ? `LLM advisory (${conf.toFixed(2)}): slight pose or angle concern.`
            : 'LLM: pose/expression issue detected.',
        );
        break;
      case 'lighting':
        push(
          'SHADOW_ON_FACE',
          isAdvisory
            ? `LLM advisory (${conf.toFixed(2)}): slightly uneven lighting noted.`
            : 'LLM: lighting issue detected.',
        );
        break;
      case 'sharpness':
        push(
          'BLURRY',
          isAdvisory
            ? `LLM advisory (${conf.toFixed(2)}): slight softness noted.`
            : 'LLM: sharpness/focus issue detected.',
        );
        break;
      case 'framing':
        push(
          'EARS_OBSTRUCTED',
          isAdvisory
            ? `LLM advisory (${conf.toFixed(2)}): slight framing concern.`
            : 'LLM: framing/ear visibility issue detected.',
        );
        break;
      case 'background':
        push(
          'BACKGROUND_CLUTTER',
          isAdvisory
            ? `LLM advisory (${conf.toFixed(2)}): background may be slightly distracting.`
            : 'LLM: background issue detected.',
        );
        break;
      case 'technical':
        push(
          'BLURRY',
          isAdvisory
            ? `LLM advisory (${conf.toFixed(2)}): minor technical quality concern.`
            : 'LLM: technical quality issue detected.',
        );
        break;
      default:
        break;
    }
  });

  return out;
}

/** LLM JSON fields parsed alongside per-dimension scores (not CV dimensions). */
export type AuxiliaryConfidence = {
  document_photo?: number;
  shoulders?: number;
};

/** Strong cues that the model already said (in prose) this is a scan/copy — use when JSON `document_photo` is missing or too low. */
const DOCUMENT_PHOTO_TEXT_PATTERNS: RegExp[] = [
  /\bpassport\s+photo\s+scan\b/i,
  /\bpassport\s+scan\b/i,
  /\bartifact\s+of\s+the\s+passport\s+scan\b/i,
  /\bphotocopy\b/i,
  /\bphoto(?:graph)?\s+of\s+(?:an\s+)?existing\b/i,
  /\bscan\s+of\s+(?:an\s+)?existing\b/i,
  /\bpicture\s+of\s+(?:an\s+)?existing\b/i,
  /\bnot\s+an\s+original\s+photograph\b/i,
  /\bcopy\s+rather\s+than\s+an\s+original\b/i,
  /\bphotograph\s+of\s+an\s+existing\s+passport\b/i,
  /\bexisting\s+passport\s+photo\b/i,
  /\bpicture[- ]of[- ]a[- ]picture\b/i,
];

/**
 * Returns a synthetic 0–1 confidence when observation/synopsis clearly describe a document scan/copy.
 * Does not fire on generic "passport photo" (valid headshot for a passport).
 */
export function inferDocumentPhotoConfidenceFromLlmText(observation?: string, synopsis?: string): number {
  const t = `${observation ?? ''}\n${synopsis ?? ''}`;
  if (t.trim().length < 12) return 0;
  for (const re of DOCUMENT_PHOTO_TEXT_PATTERNS) {
    if (re.test(t)) return 0.88;
  }
  return 0;
}

/** Tight crop / no shoulders in frame — matches Brazil-style LLM copy when JSON `shoulders` is low. */
const SHOULDERS_TEXT_PATTERNS: RegExp[] = [
  /\bshoulders\s+and\s+upper\s+chest\s+are\s+not\s+visible\b/i,
  /\bshoulders\s+and\s+upper\s+chest\s+are\s+not\s+included\b/i,
  /\bno\s+visible\s+shoulders\b/i,
  /\bcropped\s+very\s+tightly\s+to\s+the\s+face\s+with\s+no\s+visible\s+shoulders\b/i,
  /\bshoulders\s+and\s+upper\s+chest\s+must\s+be\s+visible\b/i,
];

export function inferShouldersConfidenceFromLlmText(observation?: string, synopsis?: string): number {
  const t = `${observation ?? ''}\n${synopsis ?? ''}`;
  if (t.trim().length < 12) return 0;
  for (const re of SHOULDERS_TEXT_PATTERNS) {
    if (re.test(t)) return 0.88;
  }
  return 0;
}

/** Shoulder-in-frame is only enforced for profiles that register the CV extra (e.g. Brazil e-Visa). */
function profileRequiresShouldersOutcome(profile: ProgramProfile): boolean {
  return profile.extras.some((e) => e.id === 'shoulders_not_visible');
}

/**
 * Map LLM `document_photo` / `shoulders` into outcomes.
 * Document uses **technical** dial threshold; shoulders use **framing** dial.
 * Optional observation/synopsis recover DOCUMENT_PHOTO when JSON scores are missing or inconsistent with the narrative.
 */
export function mapAuxiliaryLlmToOutcomes(
  auxiliary: AuxiliaryConfidence | undefined,
  profile: ProgramProfile,
  advisoryLlmOutcomes: boolean,
  llmCopy?: { observation?: string; synopsis?: string },
): OutcomeResult[] {
  const framingDial = profile.dimensions.framing ?? 5;
  const technicalDial = profile.dimensions.technical ?? 5;
  const shouldersThreshold = dialToThreshold(framingDial);
  const documentThreshold = dialToThreshold(technicalDial);
  const out: OutcomeResult[] = [];

  const fromJson = typeof auxiliary?.document_photo === 'number' ? auxiliary.document_photo : 0;
  const fromText = inferDocumentPhotoConfidenceFromLlmText(llmCopy?.observation, llmCopy?.synopsis);
  const doc = Math.max(fromJson, fromText);

  if (doc > 0) {
    const confirmed = doc >= documentThreshold;
    const isAdvisory =
      advisoryLlmOutcomes && !confirmed && doc > ADVISORY_CONFIDENCE_THRESHOLD;
    if (confirmed || isAdvisory) {
      const isLenient = profile.id === 'lenient';
      const narrativeBoost = fromText > fromJson;
      if (isAdvisory) {
        out.push({
          code: 'DOCUMENT_PHOTO',
          severity: 'warning',
          source: 'llm',
          reason: narrativeBoost
            ? `LLM advisory (${doc.toFixed(2)}): narrative suggests a scan or document photo — not a fresh capture.`
            : `LLM advisory (${doc.toFixed(2)}): may resemble a scan or photo of an ID document rather than a fresh headshot.`,
          confidence: doc,
          remediationEffort: 'minor_edit',
        });
      } else if (isLenient) {
        out.push({
          code: 'DOCUMENT_PHOTO',
          severity: 'warning',
          source: 'llm',
          reason: narrativeBoost
            ? 'LLM text indicates a passport/ID scan or copy — upload a normal camera headshot if possible.'
            : 'LLM: image may be a scan or photo of a document or printed photo — upload a normal camera headshot if possible.',
          confidence: doc,
          remediationEffort: 'minor_edit',
        });
      } else {
        out.push({
          code: 'DOCUMENT_PHOTO',
          severity: 'fail',
          source: 'llm',
          reason: narrativeBoost
            ? 'LLM text indicates a scan or photo of a document — a freshly taken digital headshot is required.'
            : 'LLM: appears to be a scan or photo of a passport/ID page or printed photo — a freshly taken digital headshot is required.',
          confidence: doc,
          remediationEffort: 'retake',
        });
      }
    }
  }

  if (profileRequiresShouldersOutcome(profile)) {
    const shJson = typeof auxiliary?.shoulders === 'number' ? auxiliary.shoulders : 0;
    const shText = inferShouldersConfidenceFromLlmText(llmCopy?.observation, llmCopy?.synopsis);
    const sh = Math.max(shJson, shText);
    if (sh > 0) {
      const confirmed = sh >= shouldersThreshold;
      const isAdvisory = advisoryLlmOutcomes && !confirmed && sh > ADVISORY_CONFIDENCE_THRESHOLD;
      if (confirmed || isAdvisory) {
        const narrativeBoost = shText > shJson;
        if (isAdvisory) {
          out.push({
            code: 'SHOULDERS_NOT_VISIBLE',
            severity: 'warning',
            source: 'llm',
            reason: narrativeBoost
              ? `LLM advisory (${sh.toFixed(2)}): narrative indicates shoulders/upper chest are not in frame.`
              : `LLM advisory (${sh.toFixed(2)}): shoulders may be cropped too tightly.`,
            confidence: sh,
            remediationEffort: 'minor_edit',
          });
        } else {
          out.push({
            code: 'SHOULDERS_NOT_VISIBLE',
            severity: 'fail',
            source: 'llm',
            reason: narrativeBoost
              ? 'LLM text: shoulders and upper chest are not sufficiently visible — step back or widen the crop.'
              : 'LLM: shoulders and upper chest are not sufficiently visible — step back or widen the crop.',
            confidence: sh,
            remediationEffort: 'retake',
          });
        }
      }
    }
  }

  return out;
}

function dedupeOutcomes(items: OutcomeResult[]): OutcomeResult[] {
  const map = new Map<OutcomeCode, OutcomeResult>();
  for (const item of items) {
    const prev = map.get(item.code);
    if (!prev) {
      map.set(item.code, item);
      continue;
    }
    const rank = (s: OutcomeResult['severity']) => (s === 'fail' ? 3 : s === 'warning' ? 2 : 1);
    if (rank(item.severity) > rank(prev.severity)) map.set(item.code, item);
  }
  return [...map.values()];
}

export function buildOutcomes(args: {
  dimensions: DimensionResult[];
  extras: ExtraCheckResult[];
  llmConfirmations?: Record<string, boolean>;
  llmConfidence?: Record<string, number>;
  /** From LLM JSON when confirmation ran; drives DOCUMENT_PHOTO / SHOULDERS_NOT_VISIBLE. */
  auxiliaryConfidence?: AuxiliaryConfidence;
  /** Observation + synopsis when LLM ran; used to infer DOCUMENT_PHOTO if JSON scores are low. */
  llmCopyForAuxiliary?: { observation?: string; synopsis?: string };
  /** Used for auxiliary thresholds; defaults to lenient. */
  profile?: ProgramProfile;
  imageByteSize?: number;
  /** When false, skip LLM advisory outcomes (pre–advisory-tuning). Default true. */
  advisoryLlmOutcomes?: boolean;
}): OutcomeResult[] {
  const {
    dimensions,
    extras,
    llmConfirmations,
    llmConfidence,
    auxiliaryConfidence,
    llmCopyForAuxiliary,
    profile: profileArg,
    imageByteSize,
    advisoryLlmOutcomes = true,
  } = args;

  const profile = profileArg ?? getProfile('lenient');

  const cvOut = dimensions.map(mapDimensionToOutcome).filter(Boolean) as OutcomeResult[];
  const extraOut = extras.map(mapExtraToOutcome).filter(Boolean) as OutcomeResult[];

  if (typeof imageByteSize === 'number' && imageByteSize > 0 && imageByteSize < BYTE_SIZE_TOO_SMALL) {
    extraOut.push({
      code: 'FILE_SIZE_TOO_SMALL',
      severity: 'fail',
      source: 'policy',
      reason: `Image file size is very small (${imageByteSize} bytes).`,
      remediationEffort: 'retake',
    });
  }

  const llmOut = mapLlmToOutcomes(llmConfirmations, llmConfidence, dimensions, advisoryLlmOutcomes);
  const auxOut = mapAuxiliaryLlmToOutcomes(
    auxiliaryConfidence,
    profile,
    advisoryLlmOutcomes,
    llmCopyForAuxiliary,
  );

  const merged = dedupeOutcomes([...cvOut, ...extraOut, ...llmOut, ...auxOut]);
  const hasActionable = merged.some((o) => o.severity === 'fail' || o.severity === 'warning');
  if (!hasActionable) {
    merged.push({
      code: 'GREAT_PHOTO',
      severity: 'info',
      source: 'policy',
      reason: 'No major headshot issues detected for the current checks.',
    });
  }
  return merged;
}

export function buildV25Decision(outcomes: OutcomeResult[]): V25Decision {
  const hardFailCodes: OutcomeCode[] = [];
  const fixableCodes: OutcomeCode[] = [];

  for (const o of outcomes) {
    if (o.code === 'GREAT_PHOTO') continue;
    if (o.severity !== 'fail' && o.severity !== 'warning') continue;
    if (o.remediationEffort === 'minor_edit') {
      fixableCodes.push(o.code);
    } else {
      hardFailCodes.push(o.code);
    }
  }

  const uniqHard = Array.from(new Set(hardFailCodes));
  const uniqFix = Array.from(new Set(fixableCodes));

  let customerOutcome: V25Decision['customerOutcome'] = 'GREAT_PHOTO';
  if (uniqHard.length) customerOutcome = 'RETAKE_REQUIRED';
  else if (uniqFix.length) customerOutcome = 'FIXABLE_MINOR';

  return {
    hardFailCodes: uniqHard,
    fixableCodes: uniqFix,
    customerOutcome,
  };
}

export function verdictFromV25Decision(decision: V25Decision): TierVerdict {
  if (decision.customerOutcome === 'GREAT_PHOTO') return 'good';
  if (decision.customerOutcome === 'FIXABLE_MINOR') return 'fixable';
  return 'bad';
}
