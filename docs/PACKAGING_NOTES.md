# Packaging notes

## Standalone repository

The **V2 / V2.5 engine** (`src/v2`, `src/v2_5`) has **no** imports from outside this folder. You can publish **only** `headshot-engine` on GitHub: clone → `npm install` → `npm run api`.

See **[STANDALONE.md](./STANDALONE.md)** for legacy `POST /assess` (Signals v3), optional vendoring of `scripts/passport-enhance-poc`, and CLI differences (`npm run analyze` vs `npm run analyze:v25`).

## Historical: monorepo POC

The older **Signals v3** path (`/assess`, `npm run analyze`) used to **require** TypeScript under `../scripts/passport-enhance-poc/`. That is now **optional**: the server loads it from disk when present (monorepo sibling path or `scripts/passport-enhance-poc/` inside this repo) and disables the route otherwise.

## Optional npm package

To expose a library API, add `src/index.ts` exporting `assessHeadshotV25(buffer, options)` and keep `server.ts` as a thin dev server binary.
