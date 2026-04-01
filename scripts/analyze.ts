/**
 * CLI: single image → Signals v3 JSON (stdout). Requires monorepo `scripts/passport-enhance-poc` (same as optional POST /assess).
 * For a POC-free CLI, use: `npm run analyze:v25 -- <path>`
 *   node --import tsx scripts/analyze.ts path/to/photo.jpg
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runHeadshotAssessment } from '../../scripts/passport-enhance-poc/headshotAssessment';
import { runHeadshotAssessmentV2 } from '../../scripts/passport-enhance-poc/headshotAssessmentV2';
import { deriveHeadshotSignalsV3 } from '../../scripts/passport-enhance-poc/deriveHeadshotSignalsV3';
import { preprocessForHeadshotAssessment } from '../../scripts/passport-enhance-poc/headshotAssessmentPreprocess';
import { DEFAULT_HEADSHOT_ASSESSMENT_CONFIG } from '../../scripts/passport-enhance-poc/headshotAssessmentTypes';
import { DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG } from '../../scripts/passport-enhance-poc/headshotAssessmentV2Types';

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

async function main() {
  const root = path.resolve(__dirname, '..');
  loadEnv(root);
  loadEnv(path.resolve(root, '..'));

  const imagePath = process.argv[2];
  if (!imagePath || !fs.existsSync(imagePath)) {
    console.error('Usage: npm run analyze -- <path-to-image.jpg>');
    process.exit(1);
  }

  const buffer = fs.readFileSync(imagePath);
  const preprocessStart = Date.now();
  const preprocess = await preprocessForHeadshotAssessment(buffer);
  const preprocessMs = Date.now() - preprocessStart;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'headshot-cli-'));
  const processedPath = path.join(tmpDir, 'p.jpg');
  fs.writeFileSync(processedPath, preprocess.buffer);

  try {
    const assessStart = Date.now();
    const [v1Result, v2Result] = await Promise.all([
      runHeadshotAssessment(processedPath, DEFAULT_HEADSHOT_ASSESSMENT_CONFIG),
      runHeadshotAssessmentV2(processedPath, DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG),
    ]);
    const assessMs = Date.now() - assessStart;
    const signalsV3 = deriveHeadshotSignalsV3(v1Result, v2Result);

    console.log(
      JSON.stringify(
        {
          success: true,
          input: path.resolve(imagePath),
          signalsV3,
          timings: { preprocessMs, assessMs },
        },
        null,
        2
      )
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
