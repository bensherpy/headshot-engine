/**
 * Headshot Engine — HTTP API for headshot assessment.
 * Primary surfaces: POST /assess/v2, /assess/v2_5 (engine code in ./src — works standalone).
 * Optional POST /assess (Signals v3) loads monorepo POC or vendored scripts if present — see legacy-assess-v1.ts.
 */

import * as fs from 'fs';
import * as path from 'path';
import { assessHeadshotV2, listProfiles } from './src/v2/index';
import { assessHeadshotV25 } from './src/v2_5/index';
import type { ProgramProfile } from './src/v2/types';
import { isLegacyV1Available, runLegacyAssessBuffer } from './legacy-assess-v1';

const PORT = parseInt(process.env.PORT ?? '3350', 10);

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

/** Fail fast if .env points at a missing key file (avoids spammy Vision unhandledRejections per request). */
function assertGoogleApplicationCredentialsPath(): void {
  const raw = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (!raw) return;
  const resolved = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return;
  } catch {
    /* fall through */
  }
  console.error(
    '[headshot-engine] GOOGLE_APPLICATION_CREDENTIALS is set but file not found:\n  %s\n' +
      'Use the real path to your service account JSON from GCP IAM, or remove this line to use ADC (gcloud auth application-default login).',
    resolved,
  );
  process.exit(1);
}

/** Credentials are read when the Vision client is first used — not live-reloaded from the shell. */
function logGoogleAuthSummary(): void {
  const gac = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const quota =
    process.env.GOOGLE_CLOUD_QUOTA_PROJECT?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    process.env.GCP_PROJECT?.trim() ||
    '';
  if (gac) {
    console.log('[headshot-engine] Vision auth: GOOGLE_APPLICATION_CREDENTIALS — %s', gac);
  } else {
    console.log(
      '[headshot-engine] Vision auth: Application Default Credentials (~/.config/gcloud/application_default_credentials.json)',
    );
  }
  console.log(
    '[headshot-engine] Vision quota project env: %s',
    quota || '(unset — vision.ts uses its own fallback)',
  );
  console.log(
    '[headshot-engine] After `gcloud auth application-default login`, restart this process so Vision loads new tokens.',
  );
}

async function main(): Promise<void> {
  const root = path.resolve(__dirname);
  loadEnv(root);
  loadEnv(path.resolve(root, '..'));
  assertGoogleApplicationCredentialsPath();
  logGoogleAuthSummary();

  const express = require('express') as typeof import('express');
  const multer = require('multer') as typeof import('multer');

  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

  // Mutable in-memory profile store. Initialised from static exports; reset on restart.
  const profileMap = new Map<string, ProgramProfile>(
    listProfiles().map((p) => [p.id, p]),
  );

  type ReqWithFile = import('express').Request & { file?: { buffer: Buffer; mimetype?: string } };
  type V2Defaults = { forceLlm?: boolean; llmProvider?: 'gemini' | 'claude' };

  app.post('/assess', upload.single('image') as import('express').RequestHandler, async (req, res) => {
    const r = req as ReqWithFile;
    if (!r.file?.buffer) {
      res.status(400).json({ success: false, error: 'NO_FILE', message: 'Multipart field "image" required' });
      return;
    }
    const ext = (r.file.originalname?.split('.').pop() ?? 'jpg').toLowerCase();
    if (ext === 'pdf') {
      res.status(400).json({ success: false, error: 'PDF_NOT_SUPPORTED', message: 'Use a raster image' });
      return;
    }
    if (!isLegacyV1Available()) {
      res.status(503).json({
        success: false,
        error: 'LEGACY_ASSESS_UNAVAILABLE',
        message:
          'POST /assess (Signals v3) requires optional POC scripts (see docs/STANDALONE.md). Use POST /assess/v2_5 for the self-contained engine.',
      });
      return;
    }
    try {
      const out = await runLegacyAssessBuffer(r.file.buffer, r.file.mimetype);
      res.json(out);
    } catch (e) {
      console.error('[POST /assess]', (e as Error).message);
      res.status(500).json({
        success: false,
        error: 'HEADSHOT_ASSESS_ERROR',
        message: (e as Error).message,
      });
    }
  });

  async function handleAssessV2(
    req: import('express').Request,
    res: import('express').Response,
    defaults: V2Defaults = {},
  ): Promise<void> {
    const r = req as ReqWithFile;
    if (!r.file?.buffer) {
      res.status(400).json({ success: false, error: 'NO_FILE', message: 'Multipart field "image" required' });
      return;
    }
    const ext = (r.file.originalname?.split('.').pop() ?? 'jpg').toLowerCase();
    if (ext === 'pdf') {
      res.status(400).json({ success: false, error: 'PDF_NOT_SUPPORTED', message: 'Use a raster image' });
      return;
    }
    const profileId = (req.query.profile as string) || undefined;
    const skipLlm = req.query.skipLlm === 'true';
    const fq = req.query.forceLlm;
    let forceLlm: boolean | undefined;
    if (skipLlm) forceLlm = false;
    else if (fq === 'false' || fq === '0' || String(fq).toLowerCase() === 'no') forceLlm = false;
    else if (fq === 'true' || fq === '1' || String(fq).toLowerCase() === 'yes') forceLlm = true;
    else forceLlm = defaults.forceLlm;
    const llmProvider = (req.query.llmProvider as 'gemini' | 'claude') || defaults.llmProvider || 'gemini';
    const omitCorrectedImage = req.query.omitCorrectedImage === 'true';
    const omitDiagnostics = req.query.omitDiagnostics === 'true';
    try {
      const result = await assessHeadshotV2(r.file.buffer, {
        profileId,
        profile: profileId ? profileMap.get(profileId) : undefined,
        skipLlm,
        forceLlm,
        llmProvider,
        omitCorrectedImage,
        omitDiagnostics,
      });
      res.json({ success: true, ...result });
    } catch (e) {
      console.error('[POST %s]', req.path, (e as Error).message);
      res.status(500).json({
        success: false,
        error: 'HEADSHOT_ASSESS_V2_ERROR',
        message: (e as Error).message,
      });
    }
  }

  async function handleAssessV25(req: import('express').Request, res: import('express').Response): Promise<void> {
    const r = req as ReqWithFile;
    if (!r.file?.buffer) {
      res.status(400).json({ success: false, error: 'NO_FILE', message: 'Multipart field "image" required' });
      return;
    }
    const ext = (r.file.originalname?.split('.').pop() ?? 'jpg').toLowerCase();
    if (ext === 'pdf') {
      res.status(400).json({ success: false, error: 'PDF_NOT_SUPPORTED', message: 'Use a raster image' });
      return;
    }
    const profileId = (req.query.profile as string) || undefined;
    const skipLlm = req.query.skipLlm === 'true';
    const fq25 = req.query.forceLlm;
    let forceLlm: boolean | undefined;
    if (skipLlm) forceLlm = false;
    else if (fq25 === 'false' || fq25 === '0' || String(fq25).toLowerCase() === 'no') forceLlm = false;
    else if (fq25 === 'true' || fq25 === '1' || String(fq25).toLowerCase() === 'yes') forceLlm = true;
    else forceLlm = undefined;
    const llmProvider = (req.query.llmProvider as 'gemini' | 'claude') || 'claude';
    const omitCorrectedImage = req.query.omitCorrectedImage === 'true';
    const omitDiagnostics = req.query.omitDiagnostics === 'true';
    const advisoryRaw = req.query.advisoryOutcomes ?? req.query.advisoryLlmOutcomes;
    const advisoryLlmOutcomes =
      advisoryRaw === undefined || advisoryRaw === ''
        ? true
        : !(
            advisoryRaw === 'false' ||
            advisoryRaw === '0' ||
            String(advisoryRaw).toLowerCase() === 'no'
          );
    try {
      const result = await assessHeadshotV25(r.file.buffer, {
        profileId,
        profile: profileId ? profileMap.get(profileId) : undefined,
        skipLlm,
        forceLlm,
        llmProvider,
        omitCorrectedImage,
        omitDiagnostics,
        advisoryLlmOutcomes,
      });
      res.json({ success: true, ...result });
    } catch (e) {
      console.error('[POST %s]', req.path, (e as Error).message);
      res.status(500).json({
        success: false,
        error: 'HEADSHOT_ASSESS_V25_ERROR',
        message: (e as Error).message,
      });
    }
  }

  // --- V2 Assessment Route ---
  app.post('/assess/v2', upload.single('image') as import('express').RequestHandler, async (req, res) => {
    await handleAssessV2(req, res);
  });

  // --- V2.5 Assessment Route (structured outcomes + token telemetry; Claude default) ---
  app.post('/assess/v2_5', upload.single('image') as import('express').RequestHandler, async (req, res) => {
    await handleAssessV25(req, res);
  });

  // --- V3 Alias Route ---
  // V3 currently uses the same engine with a stricter default: forceLlm=true (unless query overrides).
  app.post('/assess/v3', upload.single('image') as import('express').RequestHandler, async (req, res) => {
    await handleAssessV2(req, res, { forceLlm: true });
  });

  // --- V2 Profiles endpoints ---
  app.get('/profiles', (_req, res) => {
    const profiles = [...profileMap.values()].map((p) => ({
      id: p.id,
      name: p.name,
      dimensions: p.dimensions,
      extras: p.extras.map((e) => e.id),
      fixability: p.fixability,
    }));
    res.json({ profiles });
  });

  // PATCH /profiles/:id — merge dials/fixability into the in-memory profile.
  // Does NOT persist to disk; changes revert on restart. Runtime tuning only.
  app.patch('/profiles/:id', express.json(), (req, res) => {
    const { id } = req.params;
    const existing = profileMap.get(id);
    if (!existing) {
      res.status(404).json({ success: false, error: 'PROFILE_NOT_FOUND', message: `No profile with id "${id}"` });
      return;
    }
    const body = req.body as {
      dimensions?: Partial<Record<string, number>>;
      fixability?: Record<string, unknown>;
    };
    const updated: ProgramProfile = {
      ...existing,
      dimensions: body.dimensions
        ? { ...existing.dimensions, ...(body.dimensions as Record<string, number>) }
        : existing.dimensions,
      fixability: body.fixability
        ? { ...existing.fixability, ...(body.fixability as typeof existing.fixability) }
        : existing.fixability,
    };
    profileMap.set(id, updated);
    res.json({
      success: true,
      profile: { id: updated.id, name: updated.name, dimensions: updated.dimensions, fixability: updated.fixability },
    });
  });

  const demoPath = path.join(root, 'demo', 'index.html');
  const fixturesPath = path.join(root, 'fixtures');
  if (fs.existsSync(demoPath)) {
    app.get('/demo', (_req, res) => res.sendFile(demoPath));
  }
  if (fs.existsSync(fixturesPath)) {
    app.use('/fixtures', express.static(fixturesPath));
    console.log('  GET  /fixtures/*  sample images (if any)');
  }

  const server = app.listen(PORT, () => {
    console.log('Headshot Engine: http://localhost:%s', PORT);
    if (isLegacyV1Available()) {
      console.log('  POST /assess     v1 assessment (Signals v3 — optional POC)');
    } else {
      console.log('  POST /assess     (disabled — no POC; use /assess/v2_5)');
    }
    console.log('  POST /assess/v2  v2 assessment (?profile=lenient|new_zealand|brazil_evisa&skipLlm=true)');
    console.log('  POST /assess/v2_5 v2.5 assessment (structured outcomes; llmProvider=claude by default)');
    console.log('  POST /assess/v3  v3 alias (same engine, forceLlm=true by default)');
    console.log('  GET  /profiles   list available v2 profiles');
    if (fs.existsSync(demoPath)) console.log('  GET  /demo       tuning UI (v1 + v2 + v2.5)');
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[process] unhandledRejection:', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('[process] uncaughtException:', err);
  });

  process.on('SIGTERM', () => {
    console.error('[process] SIGTERM received, shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
