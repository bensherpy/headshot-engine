# Fixtures (test images)

Put a **small, non-sensitive** set of headshots here for quick manual checks (`GET /fixtures/...` when the API is running).

## Option A — copy

```bash
# from headshot-engine/
cp ../headshots/your-sample.jpg fixtures/
```

## Option B — symlink (macOS / Linux)

```bash
ln -s ../../headshots fixtures/headshots-all
```

Then open e.g. `http://localhost:3350/fixtures/headshots-all/some.jpg` (only if you symlinked a directory).

## Git

Large binaries are usually **gitignored** here; use your own samples or document which files you keep tracked.
