/**
 * Tier verdict (good | fixable | bad) from final dimension state + profile fixability.
 *
 * Tier is derived from final dimension state after LLM; fixable requires at least one applicable correction id; bad always wins; extras failures always bad.
 */

import type { CorrectionId, DimensionResult, ExtraCheckResult, ProgramProfile, TierVerdict } from './types';

const CORRECTION_ORDER: CorrectionId[] = ['autoContrast', 'brightnessNormalise', 'cropAdjust'];

export function classifyDimensionTier(
  d: DimensionResult,
  fixability: ProgramProfile['fixability'],
): TierVerdict {
  if (d.severity === 'pass' || d.severity === 'info') return 'good';
  const fix = fixability?.[d.dimension];
  if (!fix || !fix.corrections || fix.corrections.length === 0) return 'bad';
  return d.rawScore <= fix.fixableScoreMax ? 'fixable' : 'bad';
}

export function deriveTierVerdict(
  dimensions: DimensionResult[],
  extras: ExtraCheckResult[],
  profile: ProgramProfile,
): { verdict: TierVerdict; pendingCorrectionIds: CorrectionId[] } {
  if (extras.some((e) => !e.passed)) {
    return { verdict: 'bad', pendingCorrectionIds: [] };
  }

  const pending = new Set<CorrectionId>();
  let hasBad = false;
  let hasFixable = false;
  const fixability = profile.fixability;

  for (const d of dimensions) {
    const tier = classifyDimensionTier(d, fixability);
    if (tier === 'bad') hasBad = true;
    if (tier === 'fixable') {
      hasFixable = true;
      const spec = fixability?.[d.dimension];
      if (spec?.corrections?.length) {
        for (const c of spec.corrections) pending.add(c);
      }
    }
  }

  if (hasBad) return { verdict: 'bad', pendingCorrectionIds: [] };
  if (hasFixable) {
    const ids = CORRECTION_ORDER.filter((id) => pending.has(id));
    return { verdict: 'fixable', pendingCorrectionIds: ids };
  }
  return { verdict: 'good', pendingCorrectionIds: [] };
}

export function stampDimensionFixableFlags(
  dimensions: DimensionResult[],
  profile: ProgramProfile,
): DimensionResult[] {
  return dimensions.map((d) => {
    const tier = classifyDimensionTier(d, profile.fixability);
    const fixable: boolean | undefined =
      tier === 'fixable'
        ? true
        : tier === 'bad' && (d.severity === 'warning' || d.severity === 'fail')
          ? false
          : undefined;
    return { ...d, fixable };
  });
}

export function tierToLegacyVerdict(v: TierVerdict): 'pass' | 'review' | 'fail' {
  if (v === 'good') return 'pass';
  if (v === 'fixable') return 'review';
  return 'fail';
}

export function legacyVerdictToTier(v: 'pass' | 'review' | 'fail'): TierVerdict {
  if (v === 'pass') return 'good';
  if (v === 'review') return 'fixable';
  return 'bad';
}
