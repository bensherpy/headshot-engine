# Headshot Analysis — Technical Overview

## What it does

Accepts a headshot image and returns structured feedback on whether it meets the requirements of a specific program (e.g. New Zealand passport, Brazilian e-Visa, or a general professional standard). The output is always advisory — the system never hard-blocks a submission, but flags issues clearly so the applicant can act on them.

---

## Architecture

The system runs two independent analysis layers in sequence:

### 1. Computer Vision layer (deterministic)

Extracts objective, measurable signals from the image using Sharp.js for preprocessing and the Google Vision API for face detection.

**Signals computed:**

| Dimension | Key metrics |
|---|---|
| Sharpness | Sobel acutance, Laplacian variance, microtexture |
| Lighting | Shadow ratio (relative to face luminance), grid variance, over/under-exposure %, top-bottom delta |
| Framing | Face height/width ratio, center offset, margin analysis |
| Pose | Yaw/pitch/roll degrees (Vision API landmarks), eye openness score, mouth open ratio |
| Background | Face coverage ratio, luminance uniformity |
| Technical | Blockiness, face pixel height, contrast spread |

All lighting metrics are normalised against the face's own mean/median luminance — this makes them skin-tone invariant. A shadow is detected as a ratio deviation from the face's own baseline, not from an absolute pixel threshold.

Each dimension produces a raw score (0–100, higher = worse) which is then mapped to a severity level (`info`, `warning`, `review`, `fail`) via profile-specific dial settings.

### 2. LLM interpretation layer (contextual)

A vision-capable LLM (Claude Sonnet or Gemini Flash) receives:
- The original image
- The CV scores and metrics as structured context
- The specific program requirements and intent

The LLM makes an independent visual judgment per dimension, returning a confidence value (0.0–1.0) indicating how certain it is that a real issue exists. This confidence is compared against a dial-derived threshold to confirm or clear each flag.

**The CV layer grounds the LLM.** Rather than asking the model to make subjective judgments in isolation, the structured CV signals direct its attention. The LLM then applies contextual reasoning the CV cannot — for example, detecting a smile with visible teeth (a Brazil e-Visa rejection reason) even when the CV mouth-open ratio returns zero, or identifying that ears are partially cut from frame even when the framing score appears acceptable.

---

## Profile system

Each program has a named profile that encodes:

- **Dimension dials (1–10):** Control how strictly each dimension is assessed. Dial 1 = very lenient, dial 10 = very strict. These map to both CV severity thresholds and LLM confirmation thresholds via `threshold = max(0.30, 0.80 - dial × 0.05)`.
- **Profile intent:** A plain-language description of what the program actually cares about, passed to the LLM to frame its judgment.
- **Extras:** Program-specific rule checks that run outside the dimension scoring system (e.g. glasses detection for NZL, expression check for Brazil, ear visibility check for Brazil).

**Current profiles:**

| Profile | Intent | Key strict dimensions |
|---|---|---|
| Lenient | Clear photo of a person | Sharpness only |
| New Zealand | Even lighting, plain background, no glasses | Lighting, pose, sharpness |
| Brazil e-Visa | Neutral expression, ears visible, no glasses | Pose, framing, all extras |

---

## Quality floor

A profile-independent minimum quality check that applies regardless of dial settings. Fires when two or more of the following are true simultaneously:

- `sobelAcutance < 130` — soft or low-resolution image
- `topBottomDelta > 0.35` — harsh overhead lighting creating a forehead hotspot
- `contrastSpread < 80` — low face contrast

When the quality floor triggers, it overrides the verdict to `bad` regardless of what the LLM says. This is intentional — it catches genuinely unusable photos that may appear acceptable to the eye but would fail automated processing.

---

## Verdict tiers

The system uses a three-tier verdict model:

| Verdict | Meaning | Action |
|---|---|---|
| `good` | No meaningful issues detected | Proceed as-is |
| `fixable` | Issues detected but auto-correctable | Apply corrections, proceed |
| `bad` | Unfixable issue or quality floor triggered | Applicant must retake |

**Fixable corrections** (planned): auto-contrast lift, brightness normalisation, minor crop adjustment — applied via Sharp.js before submission. The applicant may not need to be informed unless the correction changes the image visibly.

**Bad triggers (non-overridable):**
- Quality floor failure (≥2 CV signals below minimum)
- Program-specific extras failure (e.g. smile/teeth for Brazil, ears cut off for Brazil, glasses for NZL)
- No face detected, or multiple faces in frame

---

## Signal transparency

The system surfaces two independent signals alongside the final verdict:

- **`llmSignal`** — what the LLM thought, derived from per-dimension confidence scores
- **`cvSignal`** — what the CV metrics and quality floor said, before LLM override
- **`consensus`** — the final verdict (`bad` from either system always wins)

When these signals disagree, the synopsis written to the applicant acknowledges the conflict honestly rather than presenting a contradictory message. For example: if the LLM sees a clear, sharp photo but the quality floor fires on acutance, the copy says so — it does not say "you're all set" while returning a `bad` verdict.

---

## Consistency approach

LLM non-determinism on borderline photos is a known issue. Mitigations:

- **Temperature 0** on all LLM calls
- **Confidence scores (0–1)** rather than binary flags — a borderline image gets a confidence of 0.3 rather than a coin-flip true/false
- **Dial-derived thresholds** — the confidence must clear a program-specific bar to confirm a flag, not just be non-zero
- **Gemini consensus mode** (when using Gemini): Pro and Flash run in parallel; both must agree `true` for a flag to be confirmed (AND logic). A single model error falls back to the survivor.

---

## Output

```json
{
  "verdict": "good | fixable | bad",
  "signals": {
    "llm": "good | fixable | bad",
    "cv": "good | fixable | bad",
    "consensus": "good | fixable | bad"
  },
  "synopsis": "Plain-language paragraph written directly to the applicant. Leads with positives. Specific about what needs fixing and why.",
  "dimensions": [...],
  "extras": [...],
  "corrections": ["autoContrast", "brightnessNormalise"],
  "correctedImageBase64": "...",
  "timings": {
    "preprocessMs": 43,
    "visionMs": 640,
    "metricsMs": 39,
    "llmMs": 3329,
    "totalMs": 4052
  }
}
```

Target total response time: under 10 seconds for single-image assessment.

---

## Capability gained

- Consistent, explainable headshot assessment that combines deterministic CV checks with contextual AI interpretation
- Program-specific feedback tuned to actual rejection reasons (not generic "improve your lighting" copy)
- A soft-block model that always gives the applicant actionable guidance rather than a silent rejection
- Infrastructure for batch testing and human-label comparison between providers, enabling ongoing calibration without guesswork
