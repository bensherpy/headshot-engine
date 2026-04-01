# Cursor Handoff — Headshot Engine Next Steps

This document captures the agreed implementation plan from calibration sessions. Each task is scoped, with file references and explicit rules. Implement in order — later tasks depend on earlier ones.

---

## Context: How the system works today

- **V2 engine** (`src/v2/index.ts`): preprocesses image → Vision API face detection → 6 CV dimension scores → profile extras → LLM confirmation pass → derive tier verdict → feedback
- **V2.5 wrapper** (`src/v2_5/index.ts`): calls V2, adds outcomes, decision logic, token cost estimation, enriched feedback
- **Profiles** define per-dimension dials (1–10), extras (hard-gate checks), and fixability config (which dimensions can be auto-corrected)
- **LLM** (Claude Sonnet) gets the image + CV scores as context, returns per-dimension confidence (0–1) + observation + synopsis
- **Tier verdict**: `good | fixable | bad` — derived from dimension severities + extras. Extras failure → always `bad`.
- **Quality floor** (`src/v2/extras/quality-floor.ts`): profile-independent, fires when ≥2 of: acutance < 130, topBottomDelta > 0.35, contrastSpread < 80

---

## Task 1: Batch token cost aggregation

**Problem:** Token costs are returned per-request but not summarised across a batch run.

**Where:** `batch/batch-v25-run.ts`

**What to do:**
- Accumulate `tokenCost` from each successful profile result during the batch loop (lines 419–436)
- After the loop completes, add a `meta.totalCost` object to the batch output:

```typescript
meta.totalCost = {
  totalInputTokens: number,
  totalOutputTokens: number,
  totalTokens: number,
  estimatedUsdTotal: number,
  requestCount: number,    // how many LLM calls succeeded
  failedCount: number,     // how many had no tokenCost (errors/skips)
}
```

- Each profile result already has `tokenCost?: { inputTokens, outputTokens, totalTokens, estimatedUsdTotal }` — just sum them
- Also print the total cost summary to console at the end of the batch run

**Rule:** Do not change the per-result structure. Only add `meta.totalCost`.

---

## Task 2: Signal transparency — surface CV vs LLM independently

**Problem:** The verdict says `bad` but the synopsis says "you're all set" because the LLM never saw the quality floor result. Users (and developers reviewing batch results) can't tell what each system independently concluded.

**What to do:**

Add three fields to the V2.5 output (`src/v2_5/index.ts`):

```typescript
signals: {
  cv: 'good' | 'fixable' | 'bad',    // CV dimensions + extras, BEFORE LLM override
  llm: 'good' | 'fixable' | 'bad',   // what the LLM concluded independently
  consensus: 'good' | 'fixable' | 'bad',  // final verdict (same as verdict field)
}
```

### Deriving `cvSignal`

- Snapshot the dimension severities BEFORE `runConfirmationPass` runs in `src/v2/index.ts`
- Run `deriveTierVerdict()` on the pre-LLM dimensions + extras → that's your `cvSignal`
- This requires capturing the dimension state at step 6 (after metrics, before LLM) — clone the dimensions array at that point
- Return it from `assessHeadshotV2` as a new field: `cvSignal: TierVerdict`

### Deriving `llmSignal`

- After the LLM call, derive from the confidence scores:
  - For Claude: use `max(confidence values)`. If max < 0.3 → `good`. If max >= 0.3 and all flagged dimensions have corrections defined → `fixable`. Otherwise → `bad`.
  - For Gemini: use confirmation booleans. If no `true` confirmations → `good`. If any `true` and corrections exist → `fixable`. Otherwise → `bad`.
- Implement as `deriveLlmSignal()` in `src/v2/llm/confirmation.ts`
- If LLM was not called, `llmSignal` = `undefined`

### `consensus`

- This is just the existing `verdict` field. Map it into `signals.consensus` for explicitness.

**Files to change:**
- `src/v2/index.ts` — snapshot pre-LLM dimensions, pass to output
- `src/v2/llm/confirmation.ts` — add `deriveLlmSignal()`
- `src/v2_5/index.ts` — assemble `signals` object from `cvSignal`, `llmSignal`, verdict
- `src/v2/types.ts` — add `cvSignal?: TierVerdict` to `V2AssessmentResult`

**Rule:** `consensus` must always equal the existing `verdict` field. This is a transparency layer, not a new decision path.

---

## Task 3: Synopsis honesty when extras fail

**Problem:** The LLM writes "you're all set" and then quality floor overrides to `bad`. The synopsis contradicts the verdict.

**Current state:** `prompt-builder.ts` already has `failedExtrasPromptBlock()` and `mergeSynopsisWithFailedExtras()` — these were recently added. The `failedExtrasPromptBlock` injects failed extras into the LLM prompt so it knows about them. The `mergeSynopsisWithFailedExtras` prepends a disclaimer if the LLM still wrote optimistic copy.

**What to verify:**
1. Confirm `failedExtras` is actually being passed to `buildLlmPrompt()` in the call chain. Trace from `index.ts` → `confirmation.ts` → `claude.ts` / `gemini.ts` → `buildLlmPrompt()`. If `failedExtras` is not threaded through, wire it.
2. Confirm `mergeSynopsisWithFailedExtras()` is called on the final synopsis before it's returned in the result. If not, add it in `index.ts` after the LLM pass and extras are both complete.
3. Test with a photo that triggers quality floor — the synopsis should NOT say "you're all set" or "no issues."

**Files to check:**
- `src/v2/index.ts` — where extras and LLM results are combined
- `src/v2/llm/confirmation.ts` — does it pass failedExtras to buildLlmPrompt?
- `src/v2/llm/claude.ts` — does it accept and forward failedExtras?

**Rule:** Do not add a second LLM call. The fix is: (a) make sure the LLM prompt includes failed extras, and (b) apply `mergeSynopsisWithFailedExtras()` as a safety net on the output.

---

## Task 4: Profile fine-tuning — make dials adjustable without code changes

**Problem:** Changing a dial from 5 to 6 requires editing TypeScript and restarting the server. During calibration this is too slow.

**What to do:**

Add a `GET /profiles` and `PATCH /profiles/:id` endpoint to `server.ts`:

```
GET /profiles
→ returns all profiles with their current dials, extras, fixability

PATCH /profiles/:id
Body: { dimensions?: { lighting?: 7 }, fixability?: { ... } }
→ merges into the in-memory profile, returns updated profile
→ does NOT persist to disk (revert on restart)
```

This lets the developer hit the API to adjust dials during a demo or calibration session without redeploying.

**Implementation:**
- Store profiles in a mutable `Map<string, ProgramProfile>` initialised from the static profile exports
- `assessHeadshotV2` already receives `profile` — just look it up from the map instead of the static import
- Add the two endpoints to `server.ts`

**Rule:** Do not persist changes to disk. This is a runtime tuning tool, not a config system. On restart, profiles reset to their coded defaults.

---

## Task 5: Shoulder detection refinement (Brazil only)

**Already implemented.** `src/v2/extras/shoulders-check.ts` exists and is wired into `brazil-evisa.ts`. The Brazil LLM rubric in `prompt-builder.ts` also includes a SHOULDERS instruction.

**What to verify:**
- Run a batch with Brazil profile on photos where shoulders are clearly visible vs face-only crops
- Check that the CV heuristic (`faceHeightRatio > 0.75 AND yMax > 0.88`) fires correctly
- Check that the LLM also flags shoulder absence when the CV misses it (e.g. face fills frame but shoulders are just barely cut)

**Rule:** Shoulders check is Brazil-only. Do NOT add to NZL or lenient profiles.

---

## Task 6: Batch viewer updates

**Where:** `batch/viewer-v25.html`

**What to add:**
- Display `signals.cv`, `signals.llm`, `signals.consensus` as three small badges per result (colour-coded: green/amber/red)
- Display `tokenCost.estimatedUsdTotal` per profile result (small text, e.g. "$0.003")
- Display `meta.totalCost.estimatedUsdTotal` in the batch header
- Add a filter: "Show only CV/LLM disagreements" — where `signals.cv !== signals.llm`

**Rule:** The viewer is a static HTML file. Keep it self-contained — no build step, no external dependencies beyond what's already there.

---

## Architecture rules (do not violate)

1. **Extras failure → always `bad`.** The LLM cannot override an extras failure. Quality floor, glasses check, shoulders check — these are hard gates.
2. **`fixable` requires at least one applicable correction.** If `corrections: []` for a dimension, it cannot be `fixable` — it's either `good` or `bad`. This is already enforced in `derive-tier.ts` but verify it.
3. **Synopsis must match verdict.** If verdict is `bad`, the synopsis must not say "you're all set" or equivalent. The `mergeSynopsisWithFailedExtras()` function is the safety net.
4. **LLM is confirmation, not decision.** The LLM confirms or clears CV flags. It does not independently decide the verdict. The tier is derived from dimension severities + extras + fixability config.
5. **Profiles are the policy layer.** Dials, fixability thresholds, and extras define what matters per program. The LLM prompt adapts to the profile but does not invent new rules.
6. **Temperature 0 on all LLM calls.** Do not change this.
7. **Do not modify existing metric modules** (`sharpness.ts`, `lighting.ts`, etc.) unless explicitly asked. They are calibrated.
8. **Claude is the primary provider.** Gemini support remains but Claude is the default path. Token cost estimation assumes Claude pricing.

---

## V2.5: LLM-only checks (e.g. passport/ID artifact, monochrome) — **schema uniformity**

**Decision (replaces ad-hoc “telemetry” fields):** Anything the Sonnet pass detects that should affect the product must appear in the **existing V2.5 surface**, same as “shadow on face” and other issues:

1. **`OutcomeCode`** — Add new string literals to the `OutcomeCode` union in `src/v2_5/types.ts` (names TBD, e.g. artifact vs monochrome as **two** codes).
2. **`outcomes[]`** — Each issue is one `OutcomeResult` (`code`, `severity`, `source: 'llm'`, `reason`, `confidence?`, `remediationEffort`).
3. **`decision`** — `hardFailCodes` / `fixableCodes` / `customerOutcome` derived from those outcomes via the existing `buildV25Decision()` rules (`minor_edit` → fixable path, `retake` → hard fail path).
4. **Batch / API consumers** — Filter or report using **`outcomes` and `decision`**, not new parallel top-level booleans such as `isPassportPhoto`. That keeps one uniform schema and matches how batch viewers already work.

**Profile policy** (product): Lenient may map one or both codes to **fixable** (warning-style); New Zealand and Brazil map **official ID/passport artifact** to **fail** when confident; uncertainty handling and monochrome rules are configured via **severity + `remediationEffort`**, not separate API shapes.

**Implementation sketch:** Extend the Sonnet JSON contract in `src/v2/llm/claude.ts` + `prompt-builder.ts` with the same 0–1 (or boolean + confidence) pattern used for dimensions; map parsed values into **additional** `OutcomeResult` entries inside `buildOutcomes()` / `mapLlmToOutcomes()` (or a small sibling helper), so V2.5 stays a thin layer on top of the same types.

---

## File reference

| File | Role |
|---|---|
| `src/v2/index.ts` | Main V2 orchestrator — preprocessing through verdict |
| `src/v2_5/index.ts` | V2.5 wrapper — outcomes, decisions, token cost |
| `src/v2_5/cost.ts` | Token cost estimation (Claude pricing) |
| `src/v2/derive-tier.ts` | Tier verdict logic (good/fixable/bad) |
| `src/v2/llm/prompt-builder.ts` | Single source of truth for LLM prompts |
| `src/v2/llm/claude.ts` | Claude adapter — sends prompt, parses response |
| `src/v2/llm/confirmation.ts` | LLM orchestrator — decides what to send, applies overrides |
| `src/v2/llm/gemini-parallel.ts` | Gemini Pro+Flash adapter (secondary) |
| `src/v2/types.ts` | All shared types |
| `src/v2/profiles/lenient.ts` | Lenient profile config |
| `src/v2/profiles/new-zealand.ts` | NZL profile config |
| `src/v2/profiles/brazil-evisa.ts` | Brazil profile config |
| `src/v2/extras/shoulders-check.ts` | Shoulder visibility check (Brazil only) |
| `src/v2/extras/quality-floor.ts` | Minimum quality floor (profile-independent) |
| `batch/batch-v25-run.ts` | Batch runner script |
| `batch/viewer-v25.html` | Static V2.5 batch results viewer |
| `server.ts` | Express API server |
