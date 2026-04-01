import { existsSync, statSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

type Provider = 'claude' | 'gemini';
type LlmMode = 'force' | 'borderline' | 'skip';
type ProfileId = 'lenient' | 'new_zealand' | 'brazil_evisa';
type Verdict = 'pass' | 'review' | 'fail';
type HumanLabel = 'good' | 'bad' | 'borderline';

interface BatchMeta {
  runAt: string;
  providers: Provider[];
  llmMode: LlmMode;
  imageCount: number;
  /** Set while run is incomplete; file still valid for viewer. Cleared when all images finish. */
  partial?: {
    processedCount: number;
    plannedTotal: number;
    lastSavedAt: string;
  };
  runConfig: {
    apiBase: string;
    profiles: ProfileId[];
    providers: Provider[];
    llmMode: LlmMode;
    reruns: number;
    expectedLabelToVerdict: Record<HumanLabel, Verdict>;
    expectedAccept: Record<HumanLabel, boolean>;
    /** Resolved absolute path of the image folder for this run. */
    imagesDir: string;
    /** Path relative to batch/ for <img src> in any HTML viewer you use. */
    imagesWebPath: string;
    /** If set, only the first N images (sorted by filename) were processed. */
    maxImages?: number;
    /** When true, API was called with omitDiagnostics=true (smaller JSON). */
    omitDiagnostics?: boolean;
  };
}

interface BatchEntry {
  filename: string;
  humanLabel: 'unlabelled' | 'good' | 'bad' | 'borderline' | null;
  notes: string;
  profiles: Record<ProfileId, Record<Provider, unknown> & { _stability?: ProviderStability }>;
}

interface ProviderStability {
  reruns: number;
  unanimousVerdict: boolean;
  verdicts: Verdict[];
  verdictCounts: Record<Verdict, number>;
}

interface Confusion3x3 {
  pass: Record<Verdict, number>;
  review: Record<Verdict, number>;
  fail: Record<Verdict, number>;
}

interface BatchOutput {
  meta: BatchMeta;
  analytics: {
    disagreements: {
      byProfile: Record<ProfileId, {
        total: number;
        agree: number;
        disagree: number;
        agreementRate: number;
        claudeStricter: number;
        geminiStricter: number;
        matrixClaudeVsGemini: Confusion3x3;
      }>;
      overall: {
        total: number;
        agree: number;
        disagree: number;
        agreementRate: number;
      };
    };
    groundTruth?: {
      includedRows: number;
      byProvider: Record<Provider, {
        byProfile: Record<ProfileId, {
          total: number;
          acceptance: {
            tp: number;
            fp: number;
            tn: number;
            fn: number;
            precision: number | null;
            recall: number | null;
            accuracy: number | null;
          };
          exactVerdictMatch: {
            matches: number;
            total: number;
            rate: number | null;
          };
        }>;
      }>;
    };
    stability?: {
      reruns: number;
      byProvider: Record<Provider, {
        byProfile: Record<ProfileId, {
          total: number;
          unanimous: number;
          unstable: number;
          unanimousRate: number;
        }>;
      }>;
    };
  };
  results: BatchEntry[];
}

const PROFILES: ProfileId[] = ['lenient', 'new_zealand', 'brazil_evisa'];

/** Base URL for POST /assess/v2 (no trailing slash). Env: HEADSHOT_BATCH_API_BASE or BATCH_API_BASE. */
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

function parseArgs(argv: string[]): {
  providers: Provider[];
  llmMode: LlmMode;
  reruns: number;
  imagesDir: string | undefined;
  outPath: string | undefined;
  checkpoint: boolean;
  maxImages: number | undefined;
  omitDiagnostics: boolean;
} {
  let providers: Provider[] = ['claude', 'gemini'];
  let llmMode: LlmMode = 'force';
  let reruns = 1;
  let imagesDir: string | undefined;
  let outPath: string | undefined;
  let checkpoint = true;
  let maxImages: number | undefined;
  let omitDiagnostics = false;

  for (const arg of argv) {
    if (arg.startsWith('--provider=')) {
      const v = arg.slice('--provider='.length);
      if (v === 'claude' || v === 'gemini') providers = [v];
    }
    if (arg.startsWith('--providers=')) {
      const raw = arg.slice('--providers='.length).split(',').map((x) => x.trim()).filter(Boolean);
      const next = raw.filter((x): x is Provider => x === 'claude' || x === 'gemini');
      if (next.length > 0) providers = Array.from(new Set(next));
    }
    if (arg.startsWith('--llm=')) {
      const v = arg.slice('--llm='.length);
      if (v === 'force' || v === 'borderline' || v === 'skip') llmMode = v;
    }
    if (arg.startsWith('--reruns=')) {
      const v = parseInt(arg.slice('--reruns='.length), 10);
      if (Number.isFinite(v) && v > 0) reruns = v;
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
  }

  return { providers, llmMode, reruns, imagesDir, outPath, checkpoint, maxImages, omitDiagnostics };
}

function isImageFile(name: string): boolean {
  return /\.(jpg|jpeg|png)$/i.test(name);
}

function payloadSummary(payload: unknown): string {
  if (payload === null || typeof payload !== 'object') return String(payload);
  const p = payload as Record<string, unknown>;
  if (p.success === false) {
    let detail = String(p.message ?? '');
    const inner = p.payload;
    if (inner !== null && typeof inner === 'object' && typeof (inner as { message?: unknown }).message === 'string') {
      detail += ` | ${(inner as { message: string }).message}`;
    }
    return `API_ERROR ${p.error ?? '?'}: ${detail}`.slice(0, 500);
  }
  const v = p.verdict ?? p.verdictLegacy;
  const fb = Array.isArray(p.feedback) ? String(p.feedback[0] ?? '') : '';
  return `verdict=${String(v)} feedback=${fb.slice(0, 120)}`;
}

function verdictOfResponse(payload: unknown): Verdict {
  const p = payload as { verdict?: string; verdictLegacy?: string };
  const leg = p.verdictLegacy;
  if (leg === 'fail' || leg === 'review' || leg === 'pass') return leg;
  const verdict = p.verdict;
  if (verdict === 'good') return 'pass';
  if (verdict === 'fixable') return 'review';
  if (verdict === 'bad') return 'fail';
  if (verdict === 'fail' || verdict === 'review' || verdict === 'pass') return verdict;
  return 'fail';
}

function verdictRank(v: Verdict): number {
  if (v === 'pass') return 1;
  if (v === 'review') return 2;
  return 3;
}

function buildEmptyMatrix(): Confusion3x3 {
  return {
    pass: { pass: 0, review: 0, fail: 0 },
    review: { pass: 0, review: 0, fail: 0 },
    fail: { pass: 0, review: 0, fail: 0 },
  };
}

function ratio(n: number, d: number): number | null {
  if (!d) return null;
  return Math.round((n / d) * 10000) / 10000;
}

/** Resolve a user-supplied directory: cwd first, then parent/cwd (repo root when npm runs from headshot-engine). */
function resolveImagesDirArg(cwd: string, imagesDirArg: string): string {
  const candidates = [path.resolve(cwd, imagesDirArg), path.resolve(cwd, '..', imagesDirArg)];
  for (const p of candidates) {
    try {
      if (existsSync(p) && statSync(p).isDirectory()) return p;
    } catch {
      /* ignore */
    }
  }
  console.error(
    'Images directory not found for --images-dir=%s\n  Tried: %s\n  Tried: %s\nTip: from headshot-engine use headshots → ../headshots, or run from repo root: npm run headshot-engine:batch --',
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
  provider: Provider,
  omitDiagnostics: boolean,
): string {
  const url = new URL('/assess/v2', base);
  url.searchParams.set('profile', profile);
  url.searchParams.set('llmProvider', provider);
  url.searchParams.set('omitCorrectedImage', 'true');
  if (llmMode === 'force') url.searchParams.set('forceLlm', 'true');
  if (llmMode === 'skip') url.searchParams.set('skipLlm', 'true');
  if (omitDiagnostics) url.searchParams.set('omitDiagnostics', 'true');
  return url.toString();
}

function emptyDisagreementsAnalytics(): BatchOutput['analytics']['disagreements'] {
  return {
    byProfile: {
      lenient: {
        total: 0,
        agree: 0,
        disagree: 0,
        agreementRate: 0,
        claudeStricter: 0,
        geminiStricter: 0,
        matrixClaudeVsGemini: buildEmptyMatrix(),
      },
      new_zealand: {
        total: 0,
        agree: 0,
        disagree: 0,
        agreementRate: 0,
        claudeStricter: 0,
        geminiStricter: 0,
        matrixClaudeVsGemini: buildEmptyMatrix(),
      },
      brazil_evisa: {
        total: 0,
        agree: 0,
        disagree: 0,
        agreementRate: 0,
        claudeStricter: 0,
        geminiStricter: 0,
        matrixClaudeVsGemini: buildEmptyMatrix(),
      },
    },
    overall: { total: 0, agree: 0, disagree: 0, agreementRate: 0 },
  };
}

/** Recompute analytics from `out.results` (for incremental saves). */
function refreshBatchAnalytics(out: BatchOutput, providers: Provider[], reruns: number): void {
  const disagreements = emptyDisagreementsAnalytics();
  for (const row of out.results) {
    for (const profile of PROFILES) {
      const cVerdict = verdictOfResponse(row.profiles[profile].claude);
      const gVerdict = verdictOfResponse(row.profiles[profile].gemini);
      const bucket = disagreements.byProfile[profile];
      bucket.total++;
      disagreements.overall.total++;
      bucket.matrixClaudeVsGemini[cVerdict][gVerdict]++;
      if (cVerdict === gVerdict) {
        bucket.agree++;
        disagreements.overall.agree++;
      } else {
        bucket.disagree++;
        disagreements.overall.disagree++;
        if (verdictRank(cVerdict) > verdictRank(gVerdict)) bucket.claudeStricter++;
        else if (verdictRank(gVerdict) > verdictRank(cVerdict)) bucket.geminiStricter++;
      }
    }
  }
  for (const profile of PROFILES) {
    const b = disagreements.byProfile[profile];
    b.agreementRate = ratio(b.agree, b.total) ?? 0;
  }
  disagreements.overall.agreementRate =
    ratio(disagreements.overall.agree, disagreements.overall.total) ?? 0;

  const next: BatchOutput['analytics'] = { disagreements };

  const labelled = out.results.filter(
    (r) => r.humanLabel === 'good' || r.humanLabel === 'bad' || r.humanLabel === 'borderline',
  );
  if (labelled.length > 0) {
    const gt = {
      includedRows: labelled.length,
      byProvider: {
        claude: { byProfile: {} as Record<ProfileId, any> },
        gemini: { byProfile: {} as Record<ProfileId, any> },
      } as Record<Provider, { byProfile: Record<ProfileId, any> }>,
    };

    for (const provider of providers) {
      for (const profile of PROFILES) {
        let tp = 0,
          fp = 0,
          tn = 0,
          fn = 0,
          exactMatches = 0,
          total = 0;
        for (const row of labelled) {
          const label = row.humanLabel as HumanLabel;
          const expectedVerdict = out.meta.runConfig.expectedLabelToVerdict[label];
          const expectedAccept = out.meta.runConfig.expectedAccept[label];
          const predicted = verdictOfResponse(row.profiles[profile][provider]);
          const predictedAccept = predicted === 'pass' || predicted === 'review';
          total++;
          if (predicted === expectedVerdict) exactMatches++;
          if (expectedAccept && predictedAccept) tp++;
          else if (!expectedAccept && predictedAccept) fp++;
          else if (!expectedAccept && !predictedAccept) tn++;
          else fn++;
        }
        gt.byProvider[provider].byProfile[profile] = {
          total,
          acceptance: {
            tp,
            fp,
            tn,
            fn,
            precision: ratio(tp, tp + fp),
            recall: ratio(tp, tp + fn),
            accuracy: ratio(tp + tn, total),
          },
          exactVerdictMatch: {
            matches: exactMatches,
            total,
            rate: ratio(exactMatches, total),
          },
        };
      }
    }
    next.groundTruth = gt;
  }

  if (reruns > 1) {
    const stability = {
      reruns,
      byProvider: {
        claude: { byProfile: {} as Record<ProfileId, any> },
        gemini: { byProfile: {} as Record<ProfileId, any> },
      } as Record<Provider, { byProfile: Record<ProfileId, any> }>,
    };
    for (const provider of providers) {
      for (const profile of PROFILES) {
        let total = 0;
        let unanimous = 0;
        for (const row of out.results) {
          const st = row.profiles[profile][provider] as { _stability?: ProviderStability };
          total++;
          if (st._stability?.unanimousVerdict) unanimous++;
        }
        stability.byProvider[provider].byProfile[profile] = {
          total,
          unanimous,
          unstable: total - unanimous,
          unanimousRate: ratio(unanimous, total) ?? 0,
        };
      }
    }
    next.stability = stability;
  }

  out.analytics = next;
}

async function writeBatchFile(outPath: string, out: BatchOutput): Promise<void> {
  await fs.writeFile(outPath, JSON.stringify(out, null, 2), 'utf8');
}

async function run(): Promise<void> {
  const argv = process.argv.slice(2);
  const {
    providers,
    llmMode,
    reruns,
    imagesDir: imagesDirArg,
    outPath: outArg,
    checkpoint,
    maxImages,
    omitDiagnostics,
  } = parseArgs(argv);
  const apiBase = resolveApiBase(argv);
  const root = path.resolve(__dirname);
  const cwd = process.cwd();
  const imagesDir =
    imagesDirArg !== undefined && imagesDirArg !== ''
      ? resolveImagesDirArg(cwd, imagesDirArg)
      : path.resolve(cwd, path.join(root, 'images'));
  const outPath = path.resolve(cwd, outArg ?? path.join(root, 'results.json'));
  const imagesWebPath = path.relative(root, imagesDir).replace(/\\/g, '/') || '.';

  try {
    const probeUrl = new URL('/profiles', apiBase);
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 8000);
    const probe = await fetch(probeUrl, { method: 'GET', signal: ac.signal });
    clearTimeout(t);
    if (!probe.ok) {
      console.warn('[batch-run] GET /profiles → HTTP %s at %s (continuing)', probe.status, apiBase);
    }
  } catch (e) {
    console.error(
      '[batch-run] Cannot reach headshot API at %s\n' +
        '  Start the server in another terminal:\n' +
        '    cd headshot-engine && npm run api\n' +
        '  Override URL: HEADSHOT_BATCH_API_BASE=https://host:port or --api-base=https://host:port\n' +
        '  Underlying: %s',
      apiBase,
      e instanceof Error ? e.message : String(e),
    );
    process.exit(1);
  }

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

  console.log('Batch: %d images from %s', images.length, imagesDir);
  if (omitDiagnostics) console.log('API: omitDiagnostics=true (smaller responses)');
  console.log('API: %s (batch posts to /assess/v2)', apiBase);

  const out: BatchOutput = {
    meta: {
      runAt: new Date().toISOString(),
      providers,
      llmMode,
      imageCount: images.length,
      runConfig: {
        apiBase,
        profiles: PROFILES,
        providers,
        llmMode,
        reruns,
        expectedLabelToVerdict: { good: 'pass', borderline: 'review', bad: 'fail' },
        expectedAccept: { good: true, borderline: true, bad: false },
        imagesDir,
        imagesWebPath,
        ...(maxImages != null && { maxImages }),
        ...(omitDiagnostics && { omitDiagnostics: true }),
      },
    },
    analytics: { disagreements: emptyDisagreementsAnalytics() },
    results: [],
  };
  refreshBatchAnalytics(out, providers, reruns);

  if (checkpoint) {
    console.log('Checkpoint after each image → %s (--no-checkpoint to disable)', outPath);
  }

  process.once('SIGINT', () => {
    console.error(
      '\n[batch] SIGINT: stopping. With checkpointing, %s already has every row finished so far.',
      outPath,
    );
    process.exit(130);
  });

  for (let i = 0; i < images.length; i++) {
    const filename = images[i];
    const absoluteImage = path.join(imagesDir, filename);
    const started = Date.now();
    const fileBuffer = await fs.readFile(absoluteImage);
    const ext = path.extname(filename).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';

    const profileCalls = PROFILES.map(async (profile) => {
      const providerCalls = providers.map(async (provider) => {
        const attempts: unknown[] = [];

        for (let attempt = 0; attempt < reruns; attempt++) {
          const form = new FormData();
          const blob = new Blob([fileBuffer], { type: mimeType });
          form.append('image', blob, filename);
          const res = await fetch(buildUrl(apiBase, profile, llmMode, provider, omitDiagnostics), {
            method: 'POST',
            body: form,
          });
          const json = (await res.json()) as unknown;
          if (!res.ok) {
            attempts.push({
              success: false,
              error: 'HTTP_ERROR',
              message: `HTTP ${res.status} ${res.statusText}`,
              payload: json,
            });
            continue;
          }
          attempts.push(json);
        }

        const first = attempts[0] as Record<string, unknown> | undefined;
        const verdicts = attempts.map((x) => verdictOfResponse(x));
        const verdictCounts: Record<Verdict, number> = { pass: 0, review: 0, fail: 0 };
        for (const v of verdicts) verdictCounts[v]++;
        const stability: ProviderStability = {
          reruns: attempts.length,
          unanimousVerdict: new Set(verdicts).size <= 1,
          verdicts,
          verdictCounts,
        };

        const enriched = {
          ...(first ?? {}),
          _stability: stability,
          _attempts: reruns > 1 ? attempts : undefined,
        };

        return [provider, enriched] as const;
      });

      const providerEntries = await Promise.all(providerCalls);
      const byProvider: Record<Provider, unknown> = { claude: { success: false, error: 'NOT_RUN' }, gemini: { success: false, error: 'NOT_RUN' } };
      for (const [provider, payload] of providerEntries) byProvider[provider] = payload;
      return [profile, byProvider] as const;
    });

    const profileResults = await Promise.all(profileCalls);
    const profiles = {
      lenient: profileResults[0][1],
      new_zealand: profileResults[1][1],
      brazil_evisa: profileResults[2][1],
    };

    out.results.push({
      filename,
      humanLabel: null,
      notes: '',
      profiles,
    });

    if (i === 0) {
      const c0 = profiles.lenient.claude as Record<string, unknown>;
      console.error('[batch] first-row sample (lenient/claude): %s', payloadSummary(c0));
    }

    const lVerdict = verdictOfResponse(profiles.lenient.claude);
    const nVerdict = verdictOfResponse(profiles.new_zealand.claude);
    const bVerdict = verdictOfResponse(profiles.brazil_evisa.claude);
    const elapsedS = ((Date.now() - started) / 1000).toFixed(1);

    console.log(
      '[%d/%d] %s — C[len:%s nz:%s br:%s] G[len:%s nz:%s br:%s] (%ss)',
      i + 1,
      images.length,
      filename,
      lVerdict,
      nVerdict,
      bVerdict,
      verdictOfResponse(profiles.lenient.gemini),
      verdictOfResponse(profiles.new_zealand.gemini),
      verdictOfResponse(profiles.brazil_evisa.gemini),
      elapsedS,
    );

    refreshBatchAnalytics(out, providers, reruns);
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

  refreshBatchAnalytics(out, providers, reruns);
  delete out.meta.partial;
  await writeBatchFile(outPath, out);
  console.log('Agreement rate overall: %s', out.analytics.disagreements.overall.agreementRate);
  if (out.analytics.groundTruth) console.log('Ground-truth rows: %d', out.analytics.groundTruth.includedRows);
  if (out.analytics.stability) console.log('Stability reruns: %d', out.analytics.stability.reruns);
  console.log('Saved batch results: %s', outPath);
}

run().catch((err) => {
  const cause = err instanceof Error ? err.cause : undefined;
  const code = cause && typeof cause === 'object' && 'code' in cause ? String((cause as { code: unknown }).code) : '';
  if (code === 'ECONNREFUSED' || (err instanceof Error && /fetch failed/i.test(err.message))) {
    console.error(
      '[batch-run] Connection failed — is the API running?\n' +
        '  cd headshot-engine && npm run api\n' +
        '  Or set HEADSHOT_BATCH_API_BASE / --api-base= if it is not on localhost:3350\n',
    );
  }
  console.error('[batch-run] failed:', err);
  process.exit(1);
});
