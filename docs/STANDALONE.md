# Running Headshot Engine as its own repository

The **V2 / V2.5 assessment engine** lives entirely under `src/` (`src/v2`, `src/v2_5`). You can copy or publish **only the `headshot-engine` folder**, `npm install`, set credentials, and run `npm run api` — no parent monorepo required.

## What works standalone

| Surface | Notes |
|--------|--------|
| `POST /assess/v2`, `/assess/v2_5`, `/assess/v3` | Full pipeline: Vision, metrics, profiles, optional LLM |
| `GET /profiles`, `PATCH /profiles/:id` | List and tune dials in memory |
| `GET /demo` | Browser UI |
| `npm run analyze:v25 -- <image>` | CLI → V2.5 JSON (no POC) |
| `npm run batch:v25` | Batch runner (needs API up) |

## What is optional (legacy Signals v3)

`POST /assess` merges older v1 + v2 POC modules for **Signals v3** output. Those modules are **not** in this folder by default.

The server looks for them in two places (first match wins):

1. **Monorepo layout:** `../scripts/passport-enhance-poc/` (sibling of `headshot-engine/`).
2. **Vendored:** `headshot-engine/scripts/passport-enhance-poc/` (inside this repo).

If neither exists, `POST /assess` returns **503** with a short message; use **`/assess/v2_5`** instead.

The legacy CLI `npm run analyze` still imports that POC — use **`npm run analyze:v25`** when the POC is absent.

## Vendoring the POC (only if you need `/assess` or `npm run analyze`)

Copy the directory from a checkout that has `scripts/passport-enhance-poc/` into `headshot-engine/scripts/passport-enhance-poc/`, then fix any broken relative imports inside those files (prefer subtree copy from the same commit as this engine). See also **PACKAGING_NOTES.md** for a fuller extraction checklist.

## Environment

Same as **RUNBOOK_LOCAL.md** and **`.env.example`**: Google Vision (ADC or service account), optional `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` for LLM routes.
