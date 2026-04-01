import type { ProgramProfile, ExtraCheck } from '../types';

const glassesCheck: ExtraCheck = {
  id: 'glasses_present',
  evaluate: (ctx) => ({
    id: 'glasses_present',
    passed: !ctx.visionFace.glassesDetected,
    evidence: ctx.visionFace.glassesDetected
      ? 'Glasses detected. New Zealand passport photos must be taken without glasses.'
      : 'No glasses detected.',
  }),
};

export const newZealandProfile: ProgramProfile = {
  id: 'new_zealand',
  name: 'New Zealand Passport',
  dimensions: {
    sharpness: 6,
    lighting: 6,
    framing: 5,
    pose: 6,
    background: 1,
    technical: 4,
  },
  extras: [glassesCheck],
  fixability: {
    lighting: { fixableScoreMax: 48, corrections: ['brightnessNormalise'] },
    technical: { fixableScoreMax: 45, corrections: ['autoContrast'] },
    framing: { fixableScoreMax: 42, corrections: ['cropAdjust'] },
  },
};
