# Headshot Engine

Self-contained **headshot assessment** service: Google Vision + Sharp-based CV scores, optional **LLM confirmation** (Claude Sonnet or Gemini Flash), and **V2.5 structured outcomes** (issue codes, remediation, applicant-facing feedback).

Use it to **tune program rules** (passport / visa / general) and batch-evaluate photos without a full app stack.

---

## Quick start (clone → run)

**Requirements:** Node **18+**, [Google Cloud Vision](https://cloud.google.com/vision/docs) access, and Application Default Credentials or a service account JSON.

```bash
git clone <your-repo-url> headshot-engine
cd headshot-engine
npm install
cp .env.example .env
# Edit .env: GOOGLE_CLOUD_QUOTA_PROJECT, and at least one of ANTHROPIC_API_KEY or GEMINI_API_KEY for LLM routes
gcloud auth application-default login   # if using user ADC
npm run api
```

Open **http://localhost:3350/demo** — upload an image, pick **V2.5**, choose a profile, inspect JSON.

**CLI (single image, no extra monorepo files):**

```bash
npm run analyze:v25 -- ./path/to/photo.jpg
PROFILE=new_zealand npm run analyze:v25 -- ./path/to/photo.jpg
```

---

## What to run in production

| Endpoint | Purpose |
|----------|---------|
| **`POST /assess/v2_5`** | Recommended: CV + LLM + **structured outcomes**, `decision`, token estimate when using Claude |
| `POST /assess/v2` | Same CV + LLM pipeline without V2.5 outcome layer |
| `POST /assess/v3` | Same as v2 with `forceLlm` default on |
| `POST /assess` | Optional legacy **Signals v3** merge — needs extra POC scripts; see [docs/STANDALONE.md](docs/STANDALONE.md) |

Example:

```bash
curl -s -X POST -F "image=@photo.jpg" \
  "http://localhost:3350/assess/v2_5?profile=brazil_evisa&llmProvider=claude&omitCorrectedImage=true" | jq .
```

**CV + LLM:** Vision and metrics always run. With API keys set, the LLM **reviews every dimension** by default (same as `forceLlm=true`). Use `forceLlm=false` only for a faster **borderline-only** pass, or `skipLlm=true` for CV-only (not recommended for production).

Query parameters (subset): `profile`, `skipLlm`, `forceLlm`, `llmProvider`, `omitCorrectedImage`, `omitDiagnostics`, `advisoryOutcomes` (V2.5 advisory band; default true).

---

## Tuning a program

1. **Pick or copy a profile** — `src/v2/profiles/` (`lenient`, `new_zealand`, `brazil_evisa`). Register new profiles in `src/v2/profiles/index.ts`.
2. **Adjust dials** — `dimensions` (1–10 per CV axis: stricter = higher number). Same dials feed **LLM confidence thresholds** for borderline dimensions.
3. **Extras** — Hard gates (e.g. glasses, shoulders): `src/v2/extras/`, attached per profile.
4. **LLM wording** — `profileIntent()` in `src/v2/llm/prompt-builder.ts` (add a `case` for `profile.id`, or rely on the generic fallback using `profile.name`).
5. **Runtime tuning (no redeploy of TS)** — `GET /profiles`, `PATCH /profiles/:id` to merge dials/fixability in memory (resets on restart).

**Deep dive:** [docs/profile-configuration.md](docs/profile-configuration.md)

**Batch evaluation:** [docs/headshot-v25.md](docs/headshot-v25.md), [batch/BATCH_RUNS.md](batch/BATCH_RUNS.md)

---

## Auth & environment

```bash
gcloud auth application-default login
# Optional: gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

- **`GOOGLE_CLOUD_QUOTA_PROJECT`** — Required for user ADC (billing / API enablement).
- **`GOOGLE_APPLICATION_CREDENTIALS`** — Optional path to service account JSON (overrides ADC).
- **`ANTHROPIC_API_KEY`** / **`GEMINI_API_KEY`** — For LLM confirmation (v2 / v2.5 unless `skipLlm=true`).
- **`PORT`** — Default **3350**.

Restart **`npm run api`** after credential changes.

Full notes: [docs/RUNBOOK_LOCAL.md](docs/RUNBOOK_LOCAL.md) · [`.env.example`](.env.example)

---

## Layout

```
headshot-engine/
├── README.md                 ← you are here
├── .env.example
├── package.json
├── server.ts                 Express: /assess*, /profiles, /demo
├── legacy-assess-v1.ts       Optional Signals v3 — loads POC if present
├── src/v2/                   CV + scoring + LLM + profiles (standalone)
├── src/v2_5/                 Outcomes + feedback on top of v2
├── scripts/
│   ├── analyze.ts            Legacy CLI (needs POC)
│   └── analyze-v25.ts        CLI → V2.5 JSON (standalone)
├── demo/index.html           Tuning UI
├── batch/                    `batch-v25-run.ts`, `viewer-v25.html`, optional sample JSON
├── fixtures/                 Optional test images
└── docs/
    ├── STANDALONE.md         Clone without monorepo
    ├── profile-configuration.md
    ├── headshot-v25.md
    ├── RUNBOOK_LOCAL.md
    └── AI_HANDOFF.md         Architecture for maintainers / agents
```

---

## Relationship to a larger monorepo

If this folder lives inside a bigger repo, an optional **`../scripts/passport-enhance-poc/`** tree can power legacy **`POST /assess`** and **`npm run analyze`**. That dependency is **not** required for **V2 / V2.5**. See [docs/STANDALONE.md](docs/STANDALONE.md) and [docs/PACKAGING_NOTES.md](docs/PACKAGING_NOTES.md).

---

## More documentation

| Doc | Audience |
|-----|----------|
| [docs/STANDALONE.md](docs/STANDALONE.md) | Publishing this folder as its own Git repo |
| [docs/profile-configuration.md](docs/profile-configuration.md) | Dials, extras, LLM intent, tuning safely |
| [docs/headshot-v25.md](docs/headshot-v25.md) | V2.5 batch commands & viewer |
| [docs/AI_HANDOFF.md](docs/AI_HANDOFF.md) | Architecture & API contract for developers |
