/**
 * Optional legacy POST /assess (Signals v3) — merged v1 + old v2 POC from the parent monorepo.
 * When this folder is cloned as its own repo, those modules are usually absent: V2/V2.5 stay fully working.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

function resolvePocRoot(): string | null {
  const fromMonorepoSibling = path.resolve(__dirname, '..', 'scripts', 'passport-enhance-poc');
  const vendoredInRepo = path.resolve(__dirname, 'scripts', 'passport-enhance-poc');
  for (const dir of [fromMonorepoSibling, vendoredInRepo]) {
    if (fs.existsSync(path.join(dir, 'headshotAssessment.ts'))) return dir;
  }
  return null;
}

export function isLegacyV1Available(): boolean {
  return resolvePocRoot() !== null;
}

type LegacyResult = {
  success: true;
  signalsV3: unknown;
  imageInfo: unknown;
  timings: { preprocessMs: number; assessMs: number; totalMs: number };
};

let cachedPoc:
  | null
  | {
      runHeadshotAssessment: (path: string, config: unknown) => Promise<unknown>;
      runHeadshotAssessmentV2: (path: string, config: unknown) => Promise<unknown>;
      deriveHeadshotSignalsV3: (a: unknown, b: unknown) => unknown;
      preprocessForHeadshotAssessment: (buffer: Buffer, mimeHint?: string) => Promise<unknown>;
      DEFAULT_HEADSHOT_ASSESSMENT_CONFIG: unknown;
      DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG: unknown;
    } = null;

async function loadPocModules() {
  if (cachedPoc) return cachedPoc;
  const root = resolvePocRoot();
  if (!root) return null;

  const u = (name: string) => pathToFileURL(path.join(root, name)).href;
  const [
    ha,
    ha2,
    d3,
    pre,
    types1,
    types2,
  ] = await Promise.all([
    import(u('headshotAssessment.ts')),
    import(u('headshotAssessmentV2.ts')),
    import(u('deriveHeadshotSignalsV3.ts')),
    import(u('headshotAssessmentPreprocess.ts')),
    import(u('headshotAssessmentTypes.ts')),
    import(u('headshotAssessmentV2Types.ts')),
  ]);

  cachedPoc = {
    runHeadshotAssessment: ha.runHeadshotAssessment as (path: string, config: unknown) => Promise<unknown>,
    runHeadshotAssessmentV2: ha2.runHeadshotAssessmentV2 as (path: string, config: unknown) => Promise<unknown>,
    deriveHeadshotSignalsV3: d3.deriveHeadshotSignalsV3 as (a: unknown, b: unknown) => unknown,
    preprocessForHeadshotAssessment: pre.preprocessForHeadshotAssessment as (
      buffer: Buffer,
      mimeHint?: string,
    ) => Promise<unknown>,
    DEFAULT_HEADSHOT_ASSESSMENT_CONFIG: types1.DEFAULT_HEADSHOT_ASSESSMENT_CONFIG,
    DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG: types2.DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG,
  };
  return cachedPoc;
}

export async function runLegacyAssessBuffer(buffer: Buffer, mimeHint?: string): Promise<LegacyResult> {
  const poc = await loadPocModules();
  if (!poc) {
    throw new Error('LEGACY_V1_UNAVAILABLE');
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'headshot-engine-'));
  try {
    const preprocessStart = Date.now();
    const preprocess = (await poc.preprocessForHeadshotAssessment(buffer, mimeHint)) as {
      buffer: Buffer;
      originalWidth: number;
      originalHeight: number;
      originalByteSize: number;
      originalMimeType?: string | null;
      width: number;
      height: number;
      processedByteSize: number;
      processedMimeType: string;
      scaleFactor: number;
    };
    const preprocessMs = Date.now() - preprocessStart;

    const processedPath = path.join(tmpRoot, 'processed.jpg');
    fs.writeFileSync(processedPath, preprocess.buffer);

    const assessStart = Date.now();
    const [v1Result, v2Result] = await Promise.all([
      poc.runHeadshotAssessment(processedPath, poc.DEFAULT_HEADSHOT_ASSESSMENT_CONFIG),
      poc.runHeadshotAssessmentV2(processedPath, poc.DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG),
    ]);
    const signalsV3 = poc.deriveHeadshotSignalsV3(v1Result, v2Result);
    const assessMs = Date.now() - assessStart;

    const imageInfo = {
      original: {
        width: preprocess.originalWidth,
        height: preprocess.originalHeight,
        byteSize: preprocess.originalByteSize,
        mimeType: preprocess.originalMimeType ?? undefined,
      },
      processed: {
        width: preprocess.width,
        height: preprocess.height,
        byteSize: preprocess.processedByteSize,
        mimeType: preprocess.processedMimeType,
      },
      scaleFactor: preprocess.scaleFactor,
    };

    return {
      success: true as const,
      signalsV3,
      imageInfo,
      timings: { preprocessMs, assessMs, totalMs: preprocessMs + assessMs },
    };
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
