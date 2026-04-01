import type { ProgramProfile } from '../types';
import { lenientProfile } from './lenient';
import { newZealandProfile } from './new-zealand';
import { brazilEvisaProfile } from './brazil-evisa';

const profiles = new Map<string, ProgramProfile>();
profiles.set(lenientProfile.id, lenientProfile);
profiles.set(newZealandProfile.id, newZealandProfile);
profiles.set(brazilEvisaProfile.id, brazilEvisaProfile);

export const DEFAULT_PROFILE_ID = 'lenient';

export function getProfile(id: string): ProgramProfile {
  const p = profiles.get(id);
  if (!p) throw new Error(`Unknown profile "${id}". Available: ${[...profiles.keys()].join(', ')}`);
  return p;
}

export function listProfiles(): ProgramProfile[] {
  return [...profiles.values()];
}
