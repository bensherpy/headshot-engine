# V2.5 batch — commands & viewer

## Viewer

Open **`batch/viewer-v25.html`** in a browser → **Load JSON** → pick your batch output file.

A small **committed sample** (for trying the viewer without running a batch): **`results-v25-post-advisory-max20.json`** (20 images × 3 profiles, post-advisory defaults).

## Run a batch

**Terminal 1 — API**

```bash
cd headshot-engine && npm run api
```

**Terminal 2 — batch** (from a directory that contains your image folder, e.g. repo root with `headshots/`)

```bash
cd headshot-engine && npm run batch:v25 -- \
  --images-dir=../headshots \
  --out=./batch/my-run.json \
  --omit-diagnostics \
  --timeout-ms=180000
```

Add **`--max=20`** to limit count. Use any output name you like; the viewer accepts any V2.5 batch JSON this script writes.

### Compare advisory on/off (two JSON files in one go)

`--out=./batch/stem.json` produces **`stem-pre-advisory.json`** and **`stem-post-advisory.json`**:

```bash
npm run batch:v25 -- \
  --images-dir=../headshots \
  --out=./batch/my-compare.json \
  --omit-diagnostics \
  --timeout-ms=180000 \
  --compare-advisory
```

Optional: **`--advisory-outcomes=false`** — single pass with advisory outcomes off.

## Parity between runs

Match **`meta.runConfig`** in the JSON (same `images-dir`, LLM mode, `--omit-diagnostics`, `--timeout-ms`, API version) when comparing files.
