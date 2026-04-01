# Headshot Engine — local runbook

## Prerequisites

- **Node 18+**
- Google **Vision API** access (Application Default Credentials or a service account JSON)
- **`GOOGLE_CLOUD_QUOTA_PROJECT`** set when using user ADC

## Environment

1. Copy **`.env.example`** → **`.env`** in this directory.
2. Set at least:
   - `GOOGLE_CLOUD_QUOTA_PROJECT=your-project-id`
   - For LLM assessment: `ANTHROPIC_API_KEY` and/or `GEMINI_API_KEY`

The server also loads **parent** `../.env` if present (monorepo convenience only).

## Commands

| Command | Purpose |
|---------|---------|
| `npm install` | Install dependencies (run once after clone) |
| `npm run api` | HTTP server (default port **3350**) |
| `npm run analyze:v25 -- <image.jpg>` | **Standalone** CLI → full V2.5 JSON (no extra monorepo files) |
| `npm run analyze -- <image.jpg>` | Legacy Signals v3 CLI — requires optional POC (see **STANDALONE.md**) |
| `npm run batch:v25` | Batch against a running API — see **headshot-v25.md** |

## URLs

- **Demo UI:** http://localhost:3350/demo  
- **Assess:** `POST http://localhost:3350/assess/v2_5` (multipart field `image`)

## Troubleshooting

- **`PERMISSION_DENIED` / quota project** — Set `GOOGLE_CLOUD_QUOTA_PROJECT` to a project where Vision is enabled and your principal can call it.
- **`invalid_rapt` / Workspace user credentials** — Prefer a **service account** JSON via `GOOGLE_APPLICATION_CREDENTIALS` (see `.env.example`).
- **`sharp` install errors** — Run `npm install` on the same OS/arch you deploy to; Sharp ships native binaries.
- **`POST /assess` returns 503** — Expected on a **standalone** clone without vendored POC. Use **`/assess/v2_5`** — see **STANDALONE.md**.
- **Restart the server** after changing credentials or `.env`.

## Tuning without editing files

Use **`GET /profiles`** and **`PATCH /profiles/:id`** (JSON body with `dimensions` / `fixability` partials). Changes are **in-memory** until the next restart.
