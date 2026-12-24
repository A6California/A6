# Contributing to A6

A6 is a local-first canvas and Em. Changes should stay inspectable, offline-capable, and honest.

Please read the [code of conduct](CODE_OF_CONDUCT.md).

## Principles

- The **vault folder** is the source of truth. App-data SQLite is an index. Do not invert that.
- **No `VITE_*` secrets.** Client env is public. Keys live in OS app-data, never in the vault.
- **No telemetry default.** Do not add analytics without an explicit, off-by-default switch and a docs change.
- **No host shell or filesystem tools** for Em (`canvas_bash` only runs over an in-memory copy of the vault's text).
- Product name is **A6**. Do not use “HawkHill” in UI or docs.

## Dev loop

Requires Node 22 or 24 (see `.nvmrc`).

```bash
git clone https://github.com/A6California/A6.git
cd A6
npm install
npm test
npx a6 init ./tmp-vault
npx a6 doctor --rebuild --vault ./tmp-vault
npm run dev          # Vite + local runtime on 127.0.0.1:7340
npm run desktop      # same runtime in an Electron window
```

The Mac `.app` is an Electron host, not a second product. See [`docs/DESKTOP.md`](docs/DESKTOP.md). Public releases from `release.yml` are Developer ID signed and notarized; local `npm run desktop:pack` builds stay unsigned.

`a6 serve` listens on `127.0.0.1:7340` only. Use `A6_NO_BROWSER=1` in scripts. `/canvas-bench` is the Playwright fixture; it is not in the product nav.

For Cloud Agents and other AI coding tools, start with [`AGENTS.md`](AGENTS.md). `scripts/dev-serve.sh` is the idempotent boot path (init vault, serve, wait for `/health`).

## Tests

- `npm run verify` — local pre-PR verification (doc-policy, env, providers, Vitest, production build, and affected Playwright specs; pass `-- --all` for every spec)
- `npm test` — Vitest (storage, CLI, canvas-engine, Em units)
- `npm run check:agentic` — Em agent / canvas-program allowlist
- `npm run test:playwright` — `/canvas-bench` pack plus chrome and screenshot bar
- `npm run test:canvas-bench` — native canvas pack only
- `npm run eval` — Em eval subset (optional live model via `A6_OPENROUTER_API_KEY`)
- Run `npm run verify` locally before marking a PR ready. PR CI checks doc-policy, env, LLM providers, code health, and test-lock; full Vitest, build, and Playwright run nightly and before releases — see [`docs/CI.md`](docs/CI.md).

See [`docs/TESTING.md`](docs/TESTING.md) for what was imported from hosted A6 and what stays out.

Do not point tests at hosted A6, Vercel, Redis, or Blob.

## Pull requests

- One concern per PR.
- Include the command that proves the change (test name or `a6 doctor` invocation).
- Do not commit `.env`, vault fixtures with secrets, or Cursor build plans.

## License

By contributing you agree that your work is licensed under the Apache License 2.0.
