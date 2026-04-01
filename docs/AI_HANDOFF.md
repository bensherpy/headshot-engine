# AI handoff — Headshot Engine

This document is for **coding agents and engineers** who need to work on this package without prior context. Read this before changing behavior, adding features, or debugging.

---

## What this package is

- **Purpose:** Run **deterministic headshot quality assessment** (CV + Vision API + Sharp). Output is **Signals v3**: compliance flags, numeric intensities (blur, lighting, compression, exposure, clarity, microtexture, etc.), human-readable summary bullets, and a structured signal list. **No Nana, no Gemini, no LLM** in the assessment path.
- **Shape:** Standalone **Express** server + **CLI** + static **demo** HTML — same product pattern as `passport-quality-engine/` in this monorepo (API-first, optional UI).
- **Not in scope here:** Image enhancement, passport/MRZ pipelines, Next.js app routes. Those live elsewhere in the repo.

---

## Where the real implementation lives

**Critical:** This folder is mostly a **thin runner**. The assessment logic is imported from the parent repo:

```
headshot-engine/server.ts
headshot-engine/scripts/analyze.ts
    → import from ../scripts/passport-enhance-poc/
```

Key modules under `scripts/passport-enhance-poc/` (paths relative to **monorepo root**, not `headshot-engine/`):

| Module | Role |
|--------|------|
| `headshotAssessmentPreprocess.ts` | Resize/normalize input → processed JPEG buffer for consistent metrics |
| `headshotAssessment.ts` | **v1:** Vision (faces, labels, text hints) + Sharp face-ROI metrics → tags, metrics, observations |
| `headshotAssessmentV2.ts` | **v2:** Perceptual intensities, additional checks, `metricsV2` |
| `deriveHeadshotSignalsV3.ts` | **Merger:** v1 + v2 → canonical `HeadshotSignalsV3` (compliance, intensity, signals[], summaryBullets, documentDetection, raw.v1/raw.v2) |
| `headshotAssessmentTypes.ts` | v1 config presets (`DEFAULT_HEADSHOT_ASSESSMENT_CONFIG`) |
| `headshotAssessmentV2Types.ts` | v2 breakpoints / `DEFAULT_HEADSHOT_ASSESSMENT_V2_CONFIG` |
| `headshotSignalsV3Types.ts` | TypeScript types for Signals v3 output |
| `perceptualIntensity.ts`, `perceptualMeasurement.ts`, … | Supporting math for v2 |

If you **move or rename** POC files, update imports in `headshot-engine/server.ts` and `headshot-engine/scripts/analyze.ts`.

See also **`docs/PACKAGING_NOTES.md`** for how to vendor POC code into this package for a fully standalone repo.

---

## How to run (local)

1. **From `headshot-engine/`:** `npm install` (once), copy `.env.example` → `.env`, set **`GOOGLE_CLOUD_QUOTA_PROJECT`** (Vision + user ADC requires a quota project).
2. **API:** `npm run api` → default **http://localhost:3350**
3. **Demo UI:** open **http://localhost:3350/demo** (upload image, calls `POST /assess`).
4. **CLI:** `npm run analyze -- /absolute/or/relative/path/to/image.jpg` → JSON on stdout.
5. **From monorepo root:** `npm run headshot-engine:api` / `npm run headshot-engine:analyze -- path/to.jpg`

**Auth:** Same as other GCP tools — typically `gcloud auth application-default login`. Failures mentioning “quota project” mean `GOOGLE_CLOUD_QUOTA_PROJECT` is missing or the account lacks `serviceusage.services.use` on that project.

---

## HTTP API contract

- **Endpoint:** `POST /assess`
- **Body:** `multipart/form-data`, field name **`image`** (not `file`; Next.js route uses `file` — intentional difference here; demo and docs use `image`).
- **Success JSON (high level):**
  - `success: true`
  - `signalsV3` — compliance object, intensity object, `signals[]`, `summaryBullets[]`, optional `documentDetection`, `backgroundBusy`, `raw: { v1, v2 }`
  - `imageInfo` — original vs processed dimensions, scale factor, mime hints
  - `timings` — `preprocessMs`, `assessMs`, `totalMs`
- **Errors:** `success: false`, `error` code, `message` string; HTTP 400 for missing file / PDF; 500 on pipeline throw.

**Parity note:** The Next.js route `app/api/passport/headshot-assess-signals-v3/route.ts` implements the **same pipeline** (preprocess → v1 ∥ v2 → deriveHeadshotSignalsV3) but writes intermediates under `document_ai_results/...`. The headshot-engine server uses a **temp directory** and deletes it after the request.

---

## Demo UI (`demo/index.html`)

- Single-page, no build step. Fetches **`/assess`** relative to current origin (must be served from the same server — do not open the HTML file as `file://` and expect API calls to work).
- Surfaces: compliance checklist, intensity progress bars, summary bullets, signal list, collapsible raw `signalsV3` JSON.
- To extend: keep the page boring and diagnostic; avoid pulling in a framework unless the product goal changes.

---

## Tuning and “what it’s thinking”

- **Thresholds and presets:** Edit **`headshotAssessmentTypes.ts`** (v1) and **`headshotAssessmentV2Types.ts`** (v2). **`deriveHeadshotSignalsV3.ts`** controls how v1/v2 merge into compliance bullets and severities.
- **After edits:** Restart `npm run api`. No hot reload on POC files when running from `headshot-engine` (Node loads TS via `tsx`).
- **Batch-scale review:** Monorepo script `runSignalsV3Batch.ts` + UI `playground/signals-batch-review` (run IDs prefixed `v3-...`). That is **not** inside `headshot-engine/` but uses the same derivation.

---

## Test images

- **`fixtures/`** — Intended for small, non-sensitive samples; see **`fixtures/README.md`**. Served at **`GET /fixtures/*`** when the API runs.
- Large corpora (e.g. `headshots/` at repo root) stay outside this package; symlink or copy selectively into `fixtures/` if needed.

---

## Dependencies (`headshot-engine/package.json`)

- **Runtime:** `express`, `multer`, `sharp`, `@google-cloud/vision`
- **Dev:** `tsx`, `typescript`, `@types/*`

POC code may pull **transitive** expectations (e.g. Sharp native binary). Run `npm install` inside **`headshot-engine/`**, not only at monorepo root.

---

## Ports and collisions

- **Headshot Engine default:** `3350` (`PORT` env overrides).
- **Passport Quality Engine default:** `3340`.
- **Next.js app:** usually `3000`.

---

## Common failure modes

| Symptom | Likely cause |
|---------|----------------|
| `PERMISSION_DENIED` / quota project | Set `GOOGLE_CLOUD_QUOTA_PROJECT`; check IAM on project |
| Import error from `../scripts/passport-enhance-poc` | CWD or folder moved outside monorepo layout |
| `sharp` install errors | Run `npm install` in `headshot-engine/` on correct OS/arch |
| Demo works but CLI fails | Different `.env` loading order; ensure `.env` in `headshot-engine/` or parent |
| PDF uploaded | API rejects; only raster images supported |

---

## Related monorepo surfaces (not this package)

- **Next playground:** `app/playground/headshot-live/page.tsx` — webcam + post-capture Signals v3 (uses Next API routes).
- **Headshot-hot-bg:** `headshot-hot-bg/` — **Nana/Gemini** enhancement pipeline; **not** the same as headshot-engine assessment-only path.
- **Batch without Nana:** `npm run batch:headshot-cv` / `runSignalsV3Batch.ts` → `batch-out-signals-v3/`.

---

## Files in this package (checklist for agents)

```
headshot-engine/
├── README.md                 Human quickstart
├── docs/
│   ├── AI_HANDOFF.md         This file
│   ├── RUNBOOK_LOCAL.md      Env + troubleshooting
│   └── PACKAGING_NOTES.md    Extraction / vendoring
├── .env.example
├── package.json
├── tsconfig.json
├── server.ts                 Express: /assess, /demo, /fixtures
├── scripts/analyze.ts        CLI
├── demo/index.html           Minimal tuning UI
└── fixtures/                 Optional test images (+ README)
```

When you complete a task, update **README.md** or this handoff if you changed contracts (ports, field names, env vars) or moved the POC dependency.
