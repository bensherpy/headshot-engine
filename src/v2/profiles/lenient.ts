import type { ProgramProfile } from '../types';

export const lenientProfile: ProgramProfile = {
  id: 'lenient',
  name: 'Lenient (General Professional)',
  dimensions: {
    sharpness: 3,
    lighting: 2,
    framing: 3,
    pose: 2,
    background: 1,
    technical: 2,
  },
  extras: [],
  fixability: {
    lighting: { fixableScoreMax: 58, corrections: ['brightnessNormalise'] },
    technical: { fixableScoreMax: 52, corrections: ['autoContrast', 'brightnessNormalise'] },
    framing: { fixableScoreMax: 48, corrections: ['cropAdjust'] },
  },
};
