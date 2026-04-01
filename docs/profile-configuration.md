# Profile configuration — today and next steps

This document describes **how Lenient, New Zealand, and Brazil profiles are defined today**, and **practical ways** to make configuration simpler for production (without changing behavior until you choose to).

---

## How it works today

### 1. Selection at request time

Clients pick a profile with the **`profile` query parameter** on V2 / V2.5 / V3:

| Query value     | Human name              |
|----------------|-------------------------|
| `lenient`      | Lenient (General)       |
| `new_zealand`  | New Zealand Passport    |
| `brazil_evisa` | Brazil e-Visa           |

Example: `POST /assess/v2_5?profile=new_zealand&…`

Default if omitted: **`lenient`** (`DEFAULT_PROFILE_ID` in `src/v2/profiles/index.ts`).

### 2. What a profile contains (code)

Each profile is a **`ProgramProfile`** object in TypeScript (`src/v2/types.ts`):

| Field | Purpose |
|-------|--------|
| **`id` / `name`** | API id and display name |
| **`dimensions`** | Six **dials** (1–10) — one per CV dimension: `sharpness`, `lighting`, `framing`, `pose`, `background`, `technical` |
| **`extras`** | Extra checks (functions) — e.g. glasses, shoulders — not dial-scored |
| **`fixability`** | Which dimensions can become **fixable** tier + which auto-corrections apply |

Files:

- `src/v2/profiles/lenient.ts`
- `src/v2/profiles/new-zealand.ts`
- `src/v2/profiles/brazil-evisa.ts`
- Registry: `src/v2/profiles/index.ts` (add a profile here to expose it)

### 3. What the dials actually do

- **`scoreDimension`** (`src/v2/scoring.ts`): maps each dimension’s **raw score 0–100** (higher = worse) to **`pass` / `info` / `warning` / `fail`** using piecewise curves driven by the dial. **Higher dial = stricter** (fail kicks in at lower raw scores).
- **`dialToThreshold`** (`src/v2/llm/prompt-builder.ts`): maps the **same dial** to the LLM **confidence threshold** (stricter programs require higher model confidence to clear a borderline).

So one number per dimension controls **both** CV severity bands and LLM strictness for that dimension.

### 4. LLM “intent” text (not in the profile object)

Long-form instructions for Claude/Gemini are **`profileIntent()`** in `src/v2/llm/prompt-builder.ts`, keyed by **`profile.id`** in a `switch`. Brazil and NZ have large bespoke blocks; unknown profiles fall back to a generic line using `profile.name`.

**Implication:** Adding a profile in a `.ts` file is not enough for tailored LLM behavior unless you also add a **`case`** in `profileIntent` (or refactor — see below).

### 5. Global rules (not per-profile)

- **Quality floor** (`src/v2/metrics/quality-floor.ts`): fixed numeric thresholds; applies to **every** profile when ≥2 signals fail.
- **Correction IDs** allowed in `fixability` must match what `src/v2/corrections` implements.

---

## Suggestions to move toward production-friendly configuration

### A. Short term (low risk)

1. **Document dial meanings for PMs** — one table: dimension × dial 1 vs 10 behavior (link to `scoring.ts` curves). This repo: this file + `headshot-analysis-overview.md`.
2. **Tune in staging** — use batch + `forceLlm` to compare dial changes; keep profile IDs stable so clients don’t break.
3. **Align `profileIntent` with profile modules** — move intent strings next to each profile (e.g. `intent: string` on `ProgramProfile`) and have `profileIntent` return `profile.intent ?? defaultIntent(profile)` so new profiles only edit one file until you adopt JSON config.

### B. Medium term (operational simplicity)

1. **External config file** (e.g. `config/profiles.json` or YAML) **only for**: `id`, `name`, `dimensions` dials, optional flags for which extras run. Load and validate at startup; **merge** with built-in `ExtraCheck` implementations by id (`glasses_present`, `shoulders`, …).  
   - Pros: change numbers without redeploying TS; can add validation (dials 1–10).  
   - Cons: still need code for new extras; LLM intent either stays in code or moves to config as large strings.

2. **Version profiles** — e.g. `new_zealand@v2` or `new_zealand` + `configVersion` in API for backward-compatible changes.

3. **Feature flags** — toggle extras or quality floor per environment (e.g. disable quality floor for a specific pilot).

### C. Longer term (multi-tenant / admin UI)

1. **Store profiles in DB** with audit history and approval workflow.
2. **Admin UI** to edit dials and preview batch results on a golden image set.
3. **Per-organization overrides** — base profile + delta dials.

---

## Quick reference: changing behavior safely

| Goal | Where to look |
|------|----------------|
| Stricter/softer CV on one dimension | That profile’s `dimensions.{dimension}` dial in `src/v2/profiles/*.ts` |
| Stricter/softer LLM on same dimension | Same dial (coupled today) |
| Different LLM instructions | `profileIntent` in `src/v2/llm/prompt-builder.ts` |
| New gate (e.g. hat detection) | New `ExtraCheck` in `src/v2/extras/`, add to profile’s `extras` |
| Who can be “fixable” | `fixability` on `ProgramProfile` |
| Global minimum quality | `quality-floor.ts` constants |

---

## Summary

**Today:** configuration is **code-first**: TypeScript profiles + a separate **prompt switch** for LLM copy. API users choose behavior with **`?profile=`**.

**Tomorrow:** keep IDs stable; externalize **dials** (and optionally **intent** strings) once you need non-engineers to tune; keep **binary extras** and **quality floor** in code until you have a strong reason to data-drive them.
