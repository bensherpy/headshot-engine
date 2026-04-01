# Implementation Plan — Headshot Scanner V2 Refinement

## Context

505-image batch test complete. Claude outperforms Gemini on every metric: fewer false positives, better program-specific catches (Brazil smile, ears), more actionable synopses, faster response times. Gemini over-flags a single dimension per profile (lighting on NZL, sharpness on lenient, framing on Brazil) and misses the actual rejection reasons.

Decision: **Claude-only** as the primary provider. Gemini removed from the verdict path.

---

## 1. Go Claude-only

### What changes
- `index.ts`: Remove the Gemini code path from `assessHeadshotV2`. The `llmProvider` parameter stays (for future flexibility) but default and only active path is Claude.
- `confirmation.ts`: Remove `confirmWithGeminiParallel` call and the Gemini branch. Keep the function file for now but don't invoke it.
- Remove `gemini-parallel.ts` import from the active flow.
- `batch-run.ts`: Remove `gemini` from default providers list. Keep it as an optional flag (`--providers=claude,gemini`) for comparison runs.
- Environment: `GEMINI_API_KEY` becomes optional. `ANTHROPIC_API_KEY` is the only required key.

### What stays
- Gemini files stay in the codebase (not deleted) — useful for future A/B testing.
- `modelComparison` field in output stays but only populates Claude data.

---

## 2. Token cost tracking

### What to track
Per API call to Claude:
- `inputTokens`: tokens sent (image + prompt)
- `outputTokens`: tokens received (JSON response)
- `estimatedCostUsd`: computed from Anthropic pricing (Sonnet: $3/MTok input, $15/MTok output as of current pricing — **store the rate in config so it's updatable**)

### Where it lives
- `claude.ts`: After the API call, read `response.usage.input_tokens` and `response.usage.output_tokens` from the Anthropic SDK response. Compute cost.
- Return as part of the Claude result: `{ ...existing, tokenUsage: { inputTokens, outputTokens, estimatedCostUsd } }`
- Surface in `V2AssessmentResult` under `timings` or a new `cost` field:
  ```
  cost: {
    inputTokens: 1847,
    outputTokens: 312,
    estimatedCostUsd: 0.0102
  }
  ```
- `batch-run.ts`: Aggregate total cost across all runs in `analytics`:
  ```
  analytics.cost: {
    totalInputTokens: 234000,
    totalOutputTokens: 41000,
    totalEstimatedCostUsd: 1.32,
    avgCostPerImage: 0.0026
  }
  ```

### Implementation notes
- Anthropic SDK returns `usage` on the response object. No extra API call needed.
- Store pricing as a constant in a config file, not hardcoded in claude.ts.

---

## 3. Rethink what the LLM is actually doing

### Current problem
The LLM is being asked to confirm/deny CV flags using confidence scores (0–1) against dial-derived thresholds. This creates:
- A complex dual-scoring system (CV scores + LLM confidence + threshold math)
- Synopsis contradictions when CV extras override the LLM's judgment
- Difficulty tuning — you're calibrating dials, thresholds, fixability scores, AND prompt language simultaneously

### Proposed shift: LLM as visual judge, CV as pre-filter

**CV role (unchanged):** Compute objective metrics. Flag dimensions that are borderline or worse. Detect glasses, face count, quality floor. These are hard gates and pre-filters.

**LLM role (simplified):** Look at the photo with the program requirements in mind. Answer one question per flagged dimension: **"Is this actually a problem for this program, and if so, how bad?"**

The LLM should return:
```json
{
  "observation": "One sentence of what I see before checking anything specific.",
  "dimensions": {
    "lighting": {
      "isIssue": true,
      "severity": "minor",       // "none" | "minor" | "major"
      "detail": "Slight shadow on right side of face from overhead light"
    },
    "framing": {
      "isIssue": true,
      "severity": "major",
      "detail": "Left ear is cut off by the frame edge"
    },
    ...
  },
  "synopsis": "Plain language paragraph to the applicant."
}
```

**Severity mapping:**
- `none` → LLM clears the flag (CV was wrong or too sensitive)
- `minor` → fixable territory (if a correction exists for this dimension)
- `major` → bad territory (retake needed)

This replaces the confidence score system. Instead of "0.45 confidence against a 0.50 threshold," you get "minor — slight shadow on right side." More interpretable, easier to calibrate, and the synopsis naturally aligns with the verdict because the LLM is making the actual call.

### What about the dials?

Dials still control **which dimensions get sent to the LLM** (via the borderline detection from CV scoring). A lenient profile with lighting dial=2 means the CV score needs to be very high before lighting even reaches the LLM. But once it reaches the LLM, the LLM makes the call based on the program rubric, not a numeric threshold.

Dials also control **what the LLM considers "minor" vs "major"** via the prompt. The profile intent section tells the LLM:
- Lenient: "Only flag things that would make this photo genuinely unusable as a headshot. Minor lighting or framing imperfections are acceptable."
- NZL: "Flag uneven lighting, non-neutral expression, glasses, and non-frontal pose. Background issues are secondary unless extreme."
- Brazil: "Strictly flag: ears not fully visible, any smile or teeth, glasses, non-neutral expression, shadows on face. These are common rejection reasons."

### Benefits
- No more confidence-vs-threshold math to calibrate
- Synopsis always matches the verdict (the LLM made both decisions)
- Profile tuning happens in plain language, not numeric dials
- The `detail` field gives the applicant specific, actionable information
- Easier to add new profiles (write the rubric, done)

### What stays unchanged
- CV metrics still compute and score all 6 dimensions
- CV scoring + dials still determine what's "borderline" (triggers LLM)
- Quality floor and extras (glasses) still hard-gate to `bad`
- `forceLlm` mode still sends all dimensions

---

## 4. Profile rubrics — grounded in actual requirements

### Lenient (General Professional)
**Intent:** Is this a clear, usable photo of a person? Not a passport application — just a professional headshot or ID photo.

**What matters:**
- Face clearly visible and identifiable
- Not blurry or extremely low quality
- Person is looking roughly at the camera
- No extreme lighting issues that obscure features

**What doesn't matter:**
- Background (within reason)
- Minor shadows or uneven lighting
- Glasses
- Exact framing or cropping
- Expression (smile is fine)

**LLM rubric for prompt:**
> You are checking if this is a clear, usable photo of a person's face. Only flag issues that would make the photo genuinely hard to use — extreme blur, face not visible, completely wrong lighting that obscures features. Minor imperfections are fine. This is NOT a passport photo check.

### New Zealand Passport
**Intent:** Meet NZ Internal Affairs passport photo requirements.

**Actual requirements (verified):**
- Plain, light-coloured background (not necessarily white)
- No shadows on face or behind head
- Even lighting across face
- Neutral expression, mouth closed, eyes open
- Face not tilted or turned sideways (ICAO: ±5° tolerance)
- Hair out of eyes and away from face
- Glasses: allowed if no tint, not thick-framed, no glare, clear gap between eyes and frames
- Include shoulders and upper chest
- Head centered with clear gap around sides and top
- No selfie distortion, no filters, no AI enhancement

**What NZ actually cares about vs what they say they care about (from user feedback):**
- Background: they say they care, but in practice they don't unless it's extreme. Multiple faces would be flagged.
- Lighting: they do care about even lighting on the face
- Glasses: they do care — but allowed with conditions
- Expression: neutral required

**LLM rubric for prompt:**
> New Zealand passport photo. Check for: (1) Uneven lighting or shadows falling across the face — light should be reasonably even. (2) Expression must be neutral with mouth closed. (3) Eyes must be clearly open and visible. (4) Face should be straight-on, not tilted or turned. (5) Shoulders should be visible. (6) Glasses: flag if there is glare/reflection covering the eyes, or if frames are very thick/dark. Clear prescription glasses with no glare are acceptable. Background is low priority unless there are other faces in the frame.

### Brazil e-Visa
**Intent:** Meet Brazilian e-Visa requirements. This is the strictest profile.

**Actual requirements (verified):**
- Plain white background (stricter than NZ)
- Neutral expression, mouth closed, no smile, no teeth
- Both ears must be clearly visible (hair tied back if needed)
- No glasses at all (stricter than NZ and ICAO)
- Shoulders must be visible in frame
- Face should occupy 70-80% of image height
- Head straight, centered, looking directly at camera
- No shadows on face

**LLM rubric for prompt:**
> Brazilian e-Visa photo. This is strict. Check for: (1) Both ears must be fully and clearly visible — if either ear is cut off, covered by hair, or obscured, flag as major. (2) Expression must be strictly neutral — any smile, visible teeth, or non-neutral expression is major. (3) No glasses of any kind. (4) Shoulders must be visible in the frame. (5) Face should be straight-on and centered. (6) Lighting should be even with no shadows on the face. (7) Background should be plain and light. Note: the CV framing score measures crop/centering only — it does NOT detect ear visibility. You must check ears visually.

---

## 5. Verdict logic with the new LLM response

```
For each dimension sent to LLM:
  if llm.severity === 'none'     → dimension severity = 'info' (cleared)
  if llm.severity === 'minor'    → check fixability rules
    if fixable correction exists  → dimension tier = 'fixable'
    else                          → dimension tier = 'bad'
  if llm.severity === 'major'    → dimension tier = 'bad'

Quality floor failed             → verdict = 'bad' (non-overridable)
Any extras failed (glasses)      → verdict = 'bad' (non-overridable)
Any dimension tier = 'bad'       → verdict = 'bad'
Any dimension tier = 'fixable'   → verdict = 'fixable'
All clear                        → verdict = 'good'
```

**Fixable means:** minor edit to the existing photo with minimal effort. This could be:
- Auto-correction we apply (brightness, contrast, crop)
- Simple instruction to the user ("crop slightly wider to include both ears", "retake from slightly further back")

**Bad means:** the photo fundamentally doesn't work for this program. Needs a retake.

---

## 6. Synopsis generation — no more contradictions

The synopsis is generated by the LLM in the same call as the dimension assessments. Since the LLM is now making the severity calls directly, the synopsis naturally reflects the verdict.

**When extras/quality floor force a bad verdict:**
Pass the failed extras into the prompt context so the LLM incorporates them:

```
AUTOMATED CHECKS (already run, non-negotiable):
- quality_floor: FAILED — soft image (acutance: 111), harsh overhead lighting (delta: 0.39)
- glasses_present: FAILED — glasses detected

Your synopsis MUST acknowledge these failures. Do not say the photo "looks good" or
"you're all set" if automated checks have failed. Be honest about what needs to change.
```

This is a prompt injection into `buildLlmPrompt`, not a second LLM call. The LLM sees the failed extras before writing the synopsis.

---

## 7. Fine-tuning interface

The user needs a way to adjust what matters per profile without editing code. Two options:

### Option A: Profile config file (recommended for now)
A single JSON/TS config per profile that contains:
- Dimension dials (1–10) — controls what reaches the LLM
- The LLM rubric (plain text) — controls what the LLM flags
- Fixability rules — which dimensions have corrections
- Extras — which hard-gate checks apply

Tuning workflow: edit the rubric text, re-run batch, compare results. The rubric IS the tuning knob — it's written in plain language, so the user can adjust "flag if..." statements directly.

### Option B: Calibration endpoint (future)
An API endpoint that accepts a photo + profile and returns:
- The standard assessment result
- Plus: LLM commentary on where it thinks the CV thresholds could be tightened or loosened
- Plus: a diff of "what the LLM would say" vs "what the CV says" per dimension

This is the debug/calibration tool discussed previously. Build after the core changes are stable.

---

## 8. Implementation order

### Phase 1: Core simplification (do first)
1. Remove Gemini from active verdict path
2. Add token cost tracking to Claude adapter
3. Rewrite LLM prompt to use `none/minor/major` severity instead of confidence scores
4. Update `confirmation.ts` to map LLM severity → dimension tier (instead of confidence → threshold → boolean)
5. Pass failed extras into prompt context for synopsis generation
6. Update profile rubrics to plain-language requirements (NZL, BRA, Lenient)

### Phase 2: Verdict + messaging cleanup
7. Simplify `derive-tier.ts` to use new LLM severity directly
8. Update `feedback.ts` to use LLM `detail` field as the primary feedback text
9. Remove synopsis contradiction pattern (no more "looks great" + "bad" verdict)
10. Update batch viewer to show new fields

### Phase 3: Tuning infrastructure
11. Extract profile rubrics to editable config (JSON or dedicated .ts files — already partially done)
12. Add cost summary to batch analytics
13. Build calibration endpoint (optional, post-demo)

---

## 9. What NOT to change

- CV metric modules (`sharpness.ts`, `lighting.ts`, etc.) — these are working correctly
- Quality floor logic and thresholds — validated as useful
- Extras (glasses check) — working correctly
- Image preprocessing pipeline (Sharp.js) — stable
- Google Vision API integration — stable
- The batch runner and viewer — working, just need updated fields
- The three-tier verdict model (good/fixable/bad) — correct
- The scoring.ts dial-to-threshold system for CV — still useful for borderline detection

---

## 10. Risk assessment

**Low risk:** Token tracking, removing Gemini from active path, updating profile rubrics — all additive or subtractive, no logic changes.

**Medium risk:** Changing LLM response format from confidence scores to severity levels. This touches `claude.ts`, `confirmation.ts`, `prompt-builder.ts`, and `derive-tier.ts`. Test with a 10-image smoke test before running a full batch.

**Mitigation:** Keep the old confidence-based code paths behind a feature flag (`llmResponseFormat: 'confidence' | 'severity'`) for the first iteration so you can A/B test the new format against the old one.

---

## Appendix: Verified program requirements

### ICAO 9303 (baseline)
- Head rotation: ±5° on all axes (yaw/pitch/roll)
- Face height: 70-80% of photo height (printed), 50-69% (digital chip)
- Inter-eye distance: min 90px, preferred 120+px
- Background: white or light gray, uniform
- Expression: neutral, mouth closed, eyes open
- Resolution: min 300 DPI
- Color: sRGB, JPEG Baseline

### New Zealand (builds on ICAO)
- Format: JPEG, 900-4500px wide, 1200-6000px tall, 250KB-5MB
- Background: plain, light-coloured (not necessarily white)
- Glasses: allowed with conditions (no tint, no glare, not thick-framed)
- Must include shoulders and upper chest
- No selfies, no filters, no AI enhancement

### Brazil e-Visa (stricter than ICAO)
- Format: JPEG, 413x531px target, max 300KB
- Background: plain white (stricter than NZ)
- No glasses at all (stricter than ICAO and NZ)
- Both ears must be clearly visible
- Shoulders must be visible
- Face 70-80% of image height
