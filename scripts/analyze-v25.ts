/**
 * CLI: one image → full V2.5 JSON (stdout). No monorepo POC — uses ./src only.
 *
 *   npm run analyze:v25 -- path/to/photo.jpg
 *   PROFILE=new_zealand npm run analyze:v25 -- path/to/photo.jpg
 */

import * as fs from 'fs';
import * as path from 'path';
import { assessHeadshotV25 } from '../src/v2_5/index';
import { getProfile } from '../src/v2/index';

function loadEnv(dir: string): void {
  for (const name of ['.env', '.env.local']) {
    const envPath = path.join(dir, name);
    if (!fs.existsSync(envPath)) continue;
    const content = fs.readFileSync(envPath, 'utf-8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
        value = value.slice(1, -1);
      if (!process.env[key]) process.env[key] = value;
    }
    break;
  }
}

function resolveImagePathFromArgv(): string | undefined {
  const raw = process.argv.slice(2);
  const d = raw.lastIndexOf('--');
  const tail = d >= 0 ? raw.slice(d + 1) : [raw[raw.length - 1]].filter(Boolean);
  const candidate = tail[0];
  return candidate && fs.existsSync(candidate) ? path.resolve(candidate) : undefined;
}

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '..');
  loadEnv(root);

  const imagePath = resolveImagePathFromArgv();
  if (!imagePath) {
    console.error('Usage: npm run analyze:v25 -- <path-to-image.jpg>');
    console.error('Optional: PROFILE=lenient|new_zealand|brazil_evisa (default: lenient)');
    process.exit(1);
  }

  const profileId = (process.env.PROFILE ?? 'lenient').trim();
  const profile = getProfile(profileId);

  const buffer = fs.readFileSync(imagePath);
  const result = await assessHeadshotV25(buffer, {
    profile,
    profileId,
    llmProvider: 'claude',
    forceLlm: process.env.FORCE_LLM !== 'false',
  });

  console.log(JSON.stringify({ success: true, input: path.resolve(imagePath), ...result }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
