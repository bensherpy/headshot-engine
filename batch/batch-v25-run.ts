import { existsSync, statSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

type ProfileId = 'lenient' | 'new_zealand' | 'brazil_evisa';
type LlmMode = 'force' | 'borderline' | 'skip';

interface V25BatchMeta {
  runAt: string;
  engine: 'v2.5';
  imageCount: number;
  partial?: {
    processedCount: number;
    plannedTotal: number;
    lastSavedAt: string;
  };
  runConfig: {
    apiBase: string;
    profiles: ProfileId[];
    llmMode: LlmMode;
    llmProvider: 'claude' | 'gemini';
    imagesDir: string;
    imagesWebPath: string;
    maxImages?: number;
    omitDiagnostics?: boolean;
    continueOnError?: boolean;
    /** Per POST /assess/v2_5 request (each profile is one request). */
    timeoutMs?: number;
    /** false = LLM advisory outcomes off (pre–fixable-tuning V2.5). Omitted when true (default). */
    advisoryOutcomes?: boolean;
    /** Present when this file is one leg of `--compare-advisory`. */
    comparePass?: 'pre-advisory' | 'post-advisory';
  };
  totalCost?: {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    estimatedUsdTotal: number;
    /** How many profile requests had a tokenCost (i.e. LLM ran). */
    requestCount: number;
    /** How many profile requests had no tokenCost (errors or skipLlm). */
    failedCount: number;
  };
}

interface V25BatchEntry {
  filename: string;
  humanLabel: 'unlabelled' | 'good' | 'bad' | 'borderline' | null;
  notes: string;
  profiles: Record<ProfileId, unknown>;
}

interface V25BatchOutput {
  meta: V25BatchMeta;
  results: V25BatchEntry[];
}

const PROFILES: ProfileId[] = ['lenient', 'new_zealand', 'brazil_evisa'];

const PROFILE_SHORT: Record<ProfileId, string> = {
  lenient: 'len',
  new_zealand: 'nz',
  brazil_evisa: 'br',
};

/**
 * Root `package.json` runs `cd headshot-engine && npm run batch:v25` while users often pass
 * `--out=./headshot-engine/batch/foo.json` (relative to repo root). That would otherwise resolve to
 * `.../headshot-engine/headshot-engine/batch/foo.json`.
 */
function collapseDoubleHeadshotEngine(p: string): string {
  const dup = `headshot-engine${path.sep}headshot-engine`;
  let out = p;
  while (out.includes(dup)) {
    out = out.replace(dup, 'headshot-engine');
  }
  return out;
}

function resolveApiBase(argv: string[]): string {
  for (const arg of argv) {
    if (arg.startsWith('--api-base=')) {
      const v = arg.slice('--api-base='.length).trim();
      if (v.length > 0) return v.replace(/\/+$/, '');
    }
  }
  const fromEnv = process.env.HEADSHOT_BATCH_API_BASE?.trim() || process.env.BATCH_API_BASE?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return 'http://localhost:3350';
}

const DEFAULT_TIMEOUT_MS = Math.max(
  60_000,
  parseInt(process.env.HEADSHOT_BATCH_TIMEOUT_MS ?? '180000', 10) || 180_000,
);

function parseArgs(argv: string[]): {
  llmMode: LlmMode;
  imagesDir: string | undefined;
  outPath: string | undefined;
  checkpoint: boolean;
  maxImages: number | undefined;
  omitDiagnostics: boolean;
  llmProvider: 'claude' | 'gemini';
  continueOnError: boolean;
  timeoutMs: number;
  compareAdvisory: boolean;
  /** undefined = default true; false = single pass with advisory off */
  advisoryOutcomesExplicit: boolean | undefined;
} {
  let llmMode: LlmMode = 'force';
  let imagesDir: string | undefined;
  let outPath: string | undefined;
  let checkpoint = true;
  let maxImages: number | undefined;
  let omitDiagnostics = false;
  let llmProvider: 'claude' | 'gemini' = 'claude';
  let continueOnError = false;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let compareAdvisory = false;
  let advisoryOutcomesExplicit: boolean | undefined = undefined;

  for (const arg of argv) {
    if (arg === '--compare-advisory') compareAdvisory = true;
    if (arg === '--advisory-outcomes=false' || arg === '--no-advisory-outcomes') advisoryOutcomesExplicit = false;
    if (arg === '--advisory-outcomes=true') advisoryOutcomesExplicit = true;
    if (arg.startsWith('--llm=')) {
      const v = arg.slice('--llm='.length);
      if (v === 'force' || v === 'borderline' || v === 'skip') llmMode = v;
    }
    if (arg.startsWith('--images-dir=')) {
      imagesDir = arg.slice('--images-dir='.length).trim();
    }
    if (arg.startsWith('--out=')) {
      outPath = arg.slice('--out='.length).trim();
    }
    if (arg === '--no-checkpoint') {
      checkpoint = false;
    }
    if (arg.startsWith('--max=')) {
      const v = parseInt(arg.slice('--max='.length), 10);
      if (Number.isFinite(v) && v > 0) maxImages = v;
    }
    if (arg === '--omit-diagnostics') {
      omitDiagnostics = true;
    }
    if (arg.startsWith('--llmProvider=')) {
      const v = arg.slice('--llmProvider='.length);
      if (v === 'claude' || v === 'gemini') llmProvider = v;
    }
    if (arg === '--continue-on-error') {
      continueOnError = true;
    }
    if (arg.startsWith('--timeout-ms=')) {
      const v = parseInt(arg.slice('--timeout-ms='.length), 10);
      if (Number.isFinite(v) && v >= 10_000) timeoutMs = v;
    }
  }

  return {
    llmMode,
    imagesDir,
    outPath,
    checkpoint,
    maxImages,
    omitDiagnostics,
    llmProvider,
    continueOnError,
    timeoutMs,
    compareAdvisory,
    advisoryOutcomesExplicit,
  };
}

function isImageFile(name: string): boolean {
  return /\.(jpg|jpeg|png)$/i.test(name);
}

function resolveImagesDirArg(cwd: string, imagesDirArg: string): string {
  const candidates = [
    collapseDoubleHeadshotEngine(path.resolve(cwd, imagesDirArg)),
    collapseDoubleHeadshotEngine(path.resolve(cwd, '..', imagesDirArg)),
  ];
  for (const p of candidates) {
    try {
      if (existsSync(p) && statSync(p).isDirectory()) return p;
    } catch {
      /* ignore */
    }
  }
  console.error(
    'Images directory not found for --images-dir=%s\n  Tried: %s\n  Tried: %s',
    imagesDirArg,
    candidates[0],
    candidates[1],
  );
  process.exit(1);
}

function buildUrl(
  base: string,
  profile: ProfileId,
  llmMode: LlmMode,
  omitDiagnostics: boolean,
  llmProvider: 'claude' | 'gemini',
  advisoryOutcomes: boolean,
): string {
  const url = new URL('/assess/v2_5', base);
  url.searchParams.set('profile', profile);
  url.searchParams.set('llmProvider', llmProvider);
  url.searchParams.set('omitCorrectedImage', 'true');
  if (llmMode === 'force') url.searchParams.set('forceLlm', 'true');
  if (llmMode === 'skip') url.searchParams.set('skipLlm', 'true');
  if (omitDiagnostics) url.searchParams.set('omitDiagnostics', 'true');
  if (!advisoryOutcomes) url.searchParams.set('advisoryOutcomes', 'false');
  return url.toString();
}

/** Successful API envelope from server.ts: `res.json({ success: true, ...result })` with `version: '2.5'`. */
function isV25ApiSuccess(body: unknown): body is Record<string, unknown> & { success: true; version: '2.5' } {
  if (!body || typeof body !== 'object') return false;
  const o = body as Record<string, unknown>;
  return o.success === true && o.version === '2.5';
}

async function postAssessV25(
  url: string,
  form: FormData,
  timeoutMs: number,
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; statusText: string; body: unknown }
> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    const msg = e instanceof Error ? e.message : String(e);
    if (name === 'AbortError' || /aborted|timeout/i.test(msg)) {
      return {
        ok: false,
        status: 408,
        statusText: 'Request Timeout',
        body: {
          error: 'FETCH_TIMEOUT',
          message: `No response within ${timeoutMs}ms (Vision + Claude can be slow; increase --timeout-ms=).`,
        },
      };
    }
    throw e;
  }
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text.length ? JSON.parse(text) : null;
  } catch {
    return {
      ok: false,
      status: res.status,
      statusText: res.statusText,
      body: { _jsonParseError: true, contentType: res.headers.get('content-type'), snippet: text.slice(0, 600) },
    };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, statusText: res.statusText, body: parsed };
  }
  if (!isV25ApiSuccess(parsed)) {
    return {
      ok: false,
      status: res.status,
      statusText: res.statusText,
      body: parsed ?? { _note: 'empty body' },
    };
  }
  return { ok: true, body: parsed };
}

function v25ErrorPayload(args: {
  status: number;
  statusText: string;
  body: unknown;
  apiBase: string;
  timeoutMs?: number;
}): Record<string, unknown> {
  const { status, statusText, body, apiBase, timeoutMs } = args;
  let hint = 'Request did not return a valid V2.5 assessment JSON.';
  if (status === 408) {
    hint =
      `HTTP client timeout (${timeoutMs ?? '?'}ms per profile request). Increase --timeout-ms= or set HEADSHOT_BATCH_TIMEOUT_MS (default 180000).`;
  } else if (status === 404) {
    hint =
      'HTTP 404 — POST /assess/v2_5 not found. Restart the headshot API from this repo: cd headshot-engine && npm run api (server must register /assess/v2_5).';
  } else if (status === 500 && body && typeof body === 'object' && (body as { message?: string }).message) {
    const msg = String((body as { message?: string }).message);
    hint = `Server error: ${msg}`;
    if (/invalid_rapt|invalid_grant|Getting metadata from plugin/i.test(msg)) {
      hint +=
        ' — Vision credentials are loaded when the API server starts. (1) Stop and restart `npm run api` after `gcloud auth application-default login`. ' +
        '(2) If `.env` sets GOOGLE_APPLICATION_CREDENTIALS, that overrides ADC — fix or remove it to use user ADC. ' +
        '(3) Run `gcloud auth application-default set-quota-project YOUR_PROJECT` if you saw a quota-project warning. ' +
        '(4) Persistent Workspace `invalid_rapt`: use a service account key for GOOGLE_APPLICATION_CREDENTIALS.';
    }
  } else if (body && typeof body === 'object' && (body as { success?: boolean }).success === false) {
    hint = `API returned success:false — ${(body as { error?: string }).error ?? 'unknown'}: ${(body as { message?: string }).message ?? ''}`;
  }
  return {
    success: false,
    error: 'V25_BATCH_REQUEST_FAILED',
    httpStatus: status,
    httpStatusText: statusText,
    apiBase,
    hint,
    detail: body,
  };
}

function formatProfileLineTag(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '?';
  const o = payload as Record<string, unknown>;
  if (o.success === false) {
    const st = o.httpStatus;
    const err = o.error ?? 'ERR';
    if (st === 408) return 'TIMEOUT';
    return typeof st === 'number' ? `${err}(${st})` : String(err);
  }
  const v = o.verdictV25 ?? o.verdict;
  return typeof v === 'string' ? v : '?';
}

async function writeBatchFile(outPath: string, out: V25BatchOutput): Promise<void> {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(out, null, 2), 'utf8');
}

type ExecuteBatchCtx = {
  images: string[];
  imagesDir: string;
  imagesWebPath: string;
  apiBase: string;
  llmMode: LlmMode;
  omitDiagnostics: boolean;
  llmProvider: 'claude' | 'gemini';
  timeoutMs: number;
  checkpoint: boolean;
  continueOnError: boolean;
  maxImages: number | undefined;
  outPath: string;
  advisoryOutcomes: boolean;
  comparePass?: 'pre-advisory' | 'post-advisory';
  passLabel: string;
};

async function executeBatchPass(ctx: ExecuteBatchCtx): Promise<boolean> {
  const {
    images,
    imagesDir,
    imagesWebPath,
    apiBase,
    llmMode,
    omitDiagnostics,
    llmProvider,
    timeoutMs,
    checkpoint,
    continueOnError,
    maxImages,
    outPath,
    advisoryOutcomes,
    comparePass,
    passLabel,
  } = ctx;

  console.log('%s — API query advisoryOutcomes=%s', passLabel, advisoryOutcomes ? 'true (default)' : 'false');

  let batchHadErrors = false;

  const out: V25BatchOutput = {
    meta: {
      runAt: new Date().toISOString(),
      engine: 'v2.5',
      imageCount: images.length,
      runConfig: {
        apiBase,
        profiles: PROFILES,
        llmMode,
        llmProvider,
        imagesDir,
        imagesWebPath,
        ...(maxImages != null && { maxImages }),
        ...(omitDiagnostics && { omitDiagnostics: true }),
        continueOnError,
        timeoutMs,
        advisoryOutcomes,
        ...(comparePass && { comparePass }),
      },
    },
    results: [],
  };

  if (checkpoint) {
    console.log('Checkpoint after each image → %s (--no-checkpoint to disable)', outPath);
  }

  let accInputTokens = 0;
  let accOutputTokens = 0;
  let accTotalTokens = 0;
  let accUsd = 0;
  let accRequests = 0;
  let accFailed = 0;

  for (let i = 0; i < images.length; i++) {
    const filename = images[i];
    const absoluteImage = path.join(imagesDir, filename);
    const started = Date.now();
    const fileBuffer = await fs.readFile(absoluteImage);
    const ext = path.extname(filename).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';

    console.log(
      '→ [%d/%d] %s  (3× POST /assess/v2_5, %ds timeout each)',
      i + 1,
      images.length,
      filename,
      Math.round(timeoutMs / 1000),
    );

    const profileCalls = PROFILES.map(async (profile) => {
      const form = new FormData();
      const blob = new Blob([fileBuffer], { type: mimeType });
      form.append('image', blob, filename);
      const url = buildUrl(apiBase, profile, llmMode, omitDiagnostics, llmProvider, advisoryOutcomes);
      const result = await postAssessV25(url, form, timeoutMs);
      if (!result.ok) {
        batchHadErrors = true;
        return v25ErrorPayload({
          status: result.status,
          statusText: result.statusText,
          body: result.body,
          apiBase,
          timeoutMs,
        });
      }
      return result.body;
    });

    const profileResults = await Promise.all(profileCalls);

    for (const pr of profileResults) {
      const r = pr as Record<string, unknown>;
      if (r.success === false) {
        accFailed++;
        continue;
      }
      const tc = r.tokenCost as Record<string, unknown> | undefined;
      if (tc && typeof tc.inputTokens === 'number') {
        accInputTokens += tc.inputTokens as number;
        accOutputTokens += typeof tc.outputTokens === 'number' ? (tc.outputTokens as number) : 0;
        accTotalTokens += typeof tc.totalTokens === 'number' ? (tc.totalTokens as number) : 0;
        accUsd += typeof tc.estimatedUsdTotal === 'number' ? (tc.estimatedUsdTotal as number) : 0;
        accRequests++;
      } else {
        accFailed++;
      }
    }

    const profiles = {
      lenient: profileResults[0],
      new_zealand: profileResults[1],
      brazil_evisa: profileResults[2],
    };

    out.results.push({
      filename,
      humanLabel: null,
      notes: '',
      profiles,
    });

    const elapsedS = ((Date.now() - started) / 1000).toFixed(1);
    const sample = profiles.lenient as Record<string, unknown>;
    const tags = PROFILES.map((p) => `${PROFILE_SHORT[p]}:${formatProfileLineTag(profiles[p])}`).join(' ');
    let llmInfo = '';
    if (sample.success !== false && sample.version === '2.5') {
      const llmUsed = sample.llmUsed === true;
      const tok =
        sample.tokenCost && typeof sample.tokenCost === 'object'
          ? (sample.tokenCost as { totalTokens?: number }).totalTokens
          : undefined;
      llmInfo = ` llm:${llmUsed ? 'yes' : 'no'}${typeof tok === 'number' ? ` tokens:${tok}` : ''}`;
    }
    console.log('[%d/%d] %s — %s (%ss)%s', i + 1, images.length, filename, tags, elapsedS, llmInfo);

    if (sample.success === false && sample.hint) {
      console.error('  %s', String(sample.hint));
    }

    if (out.results.length < images.length) {
      out.meta.partial = {
        processedCount: out.results.length,
        plannedTotal: images.length,
        lastSavedAt: new Date().toISOString(),
      };
    } else {
      delete out.meta.partial;
    }
    if (checkpoint) {
      await writeBatchFile(outPath, out);
      console.log('  → saved %d/%d', out.results.length, images.length);
    }
  }

  delete out.meta.partial;

  out.meta.totalCost = {
    totalInputTokens: accInputTokens,
    totalOutputTokens: accOutputTokens,
    totalTokens: accTotalTokens,
    estimatedUsdTotal: accUsd,
    requestCount: accRequests,
    failedCount: accFailed,
  };
  console.log(
    'Total cost: $%s | input: %d | output: %d | total tokens: %d | LLM calls: %d | no-cost: %d',
    accUsd.toFixed(6),
    accInputTokens,
    accOutputTokens,
    accTotalTokens,
    accRequests,
    accFailed,
  );

  await writeBatchFile(outPath, out);
  console.log('Saved batch results: %s', outPath);

  if (batchHadErrors && !continueOnError) {
    console.error(
      '[batch-v25] One or more requests failed (see hints above). Fix the API or use --continue-on-error to keep a partial JSON.',
    );
    process.exit(1);
  }

  return batchHadErrors;
}

async function run(): Promise<void> {
  const argv = process.argv.slice(2);
  const {
    llmMode,
    imagesDir: imagesDirArg,
    outPath: outArg,
    checkpoint,
    maxImages,
    omitDiagnostics,
    llmProvider,
    continueOnError,
    timeoutMs,
    compareAdvisory,
    advisoryOutcomesExplicit,
  } = parseArgs(argv);
  const apiBase = resolveApiBase(argv);
  const root = path.resolve(__dirname);
  const cwd = process.cwd();
  const imagesDir =
    imagesDirArg !== undefined && imagesDirArg !== ''
      ? resolveImagesDirArg(cwd, imagesDirArg)
      : path.resolve(cwd, path.join(root, 'images'));
  const defaultOutFile = path.join(root, 'results-v25.json');
  const outPath = collapseDoubleHeadshotEngine(path.resolve(cwd, outArg ?? defaultOutFile));
  const imagesWebPath = path.relative(root, imagesDir).replace(/\\/g, '/') || '.';

  if (compareAdvisory && advisoryOutcomesExplicit !== undefined) {
    console.error('[batch-v25] Use either --compare-advisory OR --advisory-outcomes=false, not both.');
    process.exit(1);
  }

  if (compareAdvisory && !outArg) {
    console.error(
      '[batch-v25] --compare-advisory requires --out=.../stem.json (writes stem-pre-advisory.json and stem-post-advisory.json).',
    );
    process.exit(1);
  }

  try {
    const probeUrl = new URL('/profiles', apiBase);
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 8000);
    const probe = await fetch(probeUrl, { method: 'GET', signal: ac.signal });
    clearTimeout(t);
    if (!probe.ok) {
      console.warn('[batch-v25] GET /profiles → HTTP %s at %s (continuing)', probe.status, apiBase);
    }
  } catch (e) {
    console.error(
      '[batch-v25] Cannot reach headshot API at %s\n' +
        '  Start the server: cd headshot-engine && npm run api\n' +
        '  Underlying: %s',
      apiBase,
      e instanceof Error ? e.message : String(e),
    );
    process.exit(1);
  }

  process.once('SIGINT', () => {
    console.error('\n[batch-v25] SIGINT: stopping (checkpoint file may be partial).');
    process.exit(130);
  });

  const allFiles = await fs.readdir(imagesDir);
  const sorted = allFiles.filter(isImageFile).sort((a, b) => a.localeCompare(b));
  const images = maxImages != null ? sorted.slice(0, maxImages) : sorted;

  if (sorted.length === 0) {
    console.log('No images found in %s (expected .jpg/.jpeg/.png)', imagesDir);
    return;
  }

  if (maxImages != null && images.length < sorted.length) {
    console.log('Limit: first %d of %d image(s) (--max=%d)', images.length, sorted.length, maxImages);
  }

  console.log('Batch V2.5: %d images from %s', images.length, imagesDir);
  if (omitDiagnostics) console.log('API: omitDiagnostics=true (smaller responses)');
  console.log('API: %s (batch posts to /assess/v2_5, llmProvider=%s)', apiBase, llmProvider);
  console.log(
    'Timeout: %ds per profile request (--timeout-ms=%d or HEADSHOT_BATCH_TIMEOUT_MS)',
    Math.round(timeoutMs / 1000),
    timeoutMs,
  );
  if (llmMode === 'force') {
    console.log('LLM: forceLlm=true (Claude confirmation runs on all dimensions when ANTHROPIC_API_KEY is set).');
  } else if (llmMode === 'skip') {
    console.warn('LLM: skipLlm=true — Claude will NOT run (no token cost; CV-only).');
  }

  const baseCtx = {
    images,
    imagesDir,
    imagesWebPath,
    apiBase,
    llmMode,
    omitDiagnostics,
    llmProvider,
    timeoutMs,
    checkpoint,
    continueOnError,
    maxImages,
  };

  if (compareAdvisory) {
    const stem = outPath.replace(/\.json$/i, '');
    const prePath = `${stem}-pre-advisory.json`;
    const postPath = `${stem}-post-advisory.json`;
    console.log(
      '\n========== COMPARE ADVISORY: two full passes (6× POST /assess/v2_5 per image) ==========\n  Pre (advisoryOutcomes=false):  %s\n  Post (advisoryOutcomes=true): %s\n',
      prePath,
      postPath,
    );
    await executeBatchPass({
      ...baseCtx,
      outPath: prePath,
      advisoryOutcomes: false,
      comparePass: 'pre-advisory',
      passLabel: '[1/2] Pre-advisory',
    });
    await executeBatchPass({
      ...baseCtx,
      outPath: postPath,
      advisoryOutcomes: true,
      comparePass: 'post-advisory',
      passLabel: '[2/2] Post-advisory',
    });
    console.log('\nCompare run complete. Load both JSON files in viewer-v25.html.\n');
    return;
  }

  const advisoryOutcomes = advisoryOutcomesExplicit !== false;
  if (advisoryOutcomesExplicit === false) {
    console.log('Single pass: advisoryOutcomes=false (pre–advisory-tuning V2.5).');
  }

  await executeBatchPass({
    ...baseCtx,
    outPath,
    advisoryOutcomes,
    passLabel: '[batch]',
  });
}

run().catch((err) => {
  console.error('[batch-v25] failed:', err);
  process.exit(1);
});
