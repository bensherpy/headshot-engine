import type { ProgramProfile, ExtraCheck } from '../types';
import { shouldersCheck } from '../extras/shoulders-check';

const glassesCheck: ExtraCheck = {
  id: 'glasses_present',
  evaluate: (ctx) => ({
    id: 'glasses_present',
    passed: !ctx.visionFace.glassesDetected,
    evidence: ctx.visionFace.glassesDetected
      ? 'Glasses detected. Some programs require photos without glasses.'
      : 'No glasses detected.',
  }),
};

export const brazilEvisaProfile: ProgramProfile = {
  id: 'brazil_evisa',
  name: 'Brazil e-Visa',
  dimensions: {
    sharpness: 5,
    lighting: 5,
    framing: 6,
    pose: 7,
    background: 3,
    technical: 3,
  },
  extras: [glassesCheck, shouldersCheck],
  fixability: {
    lighting: { fixableScoreMax: 48, corrections: ['brightnessNormalise'] },
    technical: { fixableScoreMax: 45, corrections: ['autoContrast'] },
    // No framing fixability: Brazilian rules (e.g. both ears visible) are often flagged via LLM on
    // framing while CV rawScore stays low — auto crop cannot fix hair covering ears, so any
    // framing warning/fail must be bad (retake), not fixable.
  },
};
