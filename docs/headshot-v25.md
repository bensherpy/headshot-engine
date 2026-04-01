# Headshot Engine V2.5

V2.5 is a **parallel track** on top of the existing V2 pipeline. It keeps the same CV + LLM mechanics, then adds:

- **Structured outcomes** (`outcomes[]` with stable `OutcomeCode` values)
- **Customer decision object** (`decision.customerOutcome`)
- **V2.5 tier** (`verdictV25`) while preserving the underlying V2 tier (`verdictV2`)
- **Token / USD telemetry** (`tokenCost`) when Claude returns usage metadata

## API

`POST /assess/v2_5` (multipart field `image`)

- Defaults to **`llmProvider=claude`** (override with `?llmProvider=gemini` if needed)
- Same tuning knobs as V2: `profile`, `skipLlm`, `forceLlm`, `omitCorrectedImage`, `omitDiagnostics`
- **LLM coverage:** by default the LLM evaluates **all dimensions** (`forceLlm` defaults on). Use `?forceLlm=false` for borderline-only (faster).
- **`advisoryOutcomes`** — default `true`. Set `advisoryOutcomes=false` to disable LLM soft-band advisory outcomes (matches pre–fixable-tuning V2.5); used by batch `--compare-advisory`.

Example:

```bash
curl -sS -X POST "http://localhost:3350/assess/v2_5?profile=lenient&forceLlm=true" \
  -F "image=@/path/to/your-photo.jpg"
```

## Token cost estimates (USD)

Override pricing without code changes:

- `CLAUDE_USD_PER_1M_INPUT` (default `3`)
- `CLAUDE_USD_PER_1M_OUTPUT` (default `15`)
- Optional: `CLAUDE_PRICING_MODEL` (string label only)

## Batch + viewer

### Copy-paste: full dataset (live progress in your terminal)

Use **two terminals**. Progress is printed **line-by-line** (do not pipe to `tee` if you want the fastest updates; or use `tee` only if you accept possible buffering).

**Terminal 1 — API**

```bash
cd headshot-engine && npm run api
```

**Terminal 2 — batch** (point `--images-dir` at your folder of JPEGs/PNGs; example uses a sibling `headshots/` folder)

```bash
cd headshot-engine && npm run batch:v25 -- \
  --images-dir=../headshots \
  --out=./batch/my-results.json \
  --omit-diagnostics \
  --timeout-ms=180000
```

You will see, **for every image**:

- `→ [N/505] filename.jpg  (3× POST …)` — **you are on document N** before requests finish
- `[N/505] filename.jpg — len:… nz:… br:… (Xs)` — **done** with verdicts and timing

**Timeouts:** each profile is a separate HTTP call. Default is **180s** per call (`--timeout-ms=180000` or env `HEADSHOT_BATCH_TIMEOUT_MS`). If a call hangs longer than that, you get `TIMEOUT` in the log instead of freezing forever.

**Smaller test** (e.g. 10 images): add `--max=10`.

**Viewer:** open `batch/viewer-v25.html` and load your output JSON (a committed sample: `batch/results-v25-post-advisory-max20.json`).

**Pre vs post (LLM advisory outcomes):** see `batch/BATCH_RUNS.md` (`--compare-advisory`).

**Automated A/B:** `--compare-advisory` with `--out=.../stem.json` writes **`stem-pre-advisory.json`** and **`stem-post-advisory.json`** in one batch session (API must support `?advisoryOutcomes=false` on `POST /assess/v2_5`).

### Quick local sample

Use `--max=5` (or similar) with any small image folder, or symlink/copy a few files into a folder and point `--images-dir` at it.

### Troubleshooting (batch shows `undefined` / sub-second timings / no Claude)

- **Restart the API** after pulling changes — the batch runner calls **`POST /assess/v2_5`**. An older server process will return **404** or non-JSON; the batch script now prints the HTTP status and a hint.
- **`invalid_rapt` / `invalid_grant` / “Getting metadata from plugin”** — The **API server** loads Google credentials when it starts; refreshing `gcloud` in another terminal does nothing until you **restart `npm run api`**. Then: set `GOOGLE_CLOUD_QUOTA_PROJECT`, run `gcloud auth application-default set-quota-project <project>` if gcloud warned about quota, and see **Auth** in `headshot-engine/README.md` (including `GOOGLE_APPLICATION_CREDENTIALS` overriding ADC).
- **`ANTHROPIC_API_KEY`** must be set for Claude. With `forceLlm` (batch default `--llm=force`), logs show `llm:yes` and token counts when the key is present; otherwise `llm:no` and no `tokenCost`.
- **Paths:** run `npm run batch:v25` from `headshot-engine/` (or use your root `package.json` script that `cd`s there). The script normalizes duplicated `headshot-engine/headshot-engine/` in `--out` paths.
- Use `--continue-on-error` only if you intentionally want a partial output JSON while debugging failed requests.
