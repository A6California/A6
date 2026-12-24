# Testing

A6-local proves changes with Vitest, Playwright on `/canvas-bench`, and a small Muse eval subset. Do not point tests at hosted A6, Vercel, Redis, or Blob.

## Commands

```bash
npm test                 # Vitest — storage, CLI, canvas-engine, Muse units
npm run check:agentic    # Hosted-style Muse v2 / canvas-program allowlist
npm run test:playwright  # All Playwright (bench pack + chrome + screenshots)
npm run test:canvas-bench
npm run eval             # Muse loop + soul + local runtime
npm run loop:replay      # Em's turn loop, origin/main vs working copy, on scripted turns
npm run canvas:replay    # canvas gestures, origin/main vs working copy, step by step
npm run redraw:replay    # picture study + SVG kit, origin/main vs working copy, on painted pictures
```

`npm run redraw:replay` pins what a redraw gives before a refactor of the picture
study (`shared/image*.js`), the SVG kit (`shared/svgKit.js`, `shared/curveFit.js`)
or the sandbox that mounts and runs them (`src/runtime/canvas-bash-script.js`).
It loads each version whole (`--old` a git ref, unpacked under
`node_modules/.cache/redraw-replay/`; `--new` the working copy by default) and
plays 56 scenarios through both in the real sandbox: 52 pictures painted from a
seed (13 kinds, from a line drawing to a soft picture with no lines; no one's
artwork is in the repo), each studied whole and half of them also in part, with
the first-version program and five more kit programs run on every study, and 4
runs of the kit's own shapes with no picture. Every study file and every SVG is
compared line by line (about 21,000 lines, 4 minutes). It runs locally, not in
CI. `node scripts/redraw-replay/mutate.mjs` checks it notices 16 planted changes.

`npm run canvas:replay` pins what the canvas interaction layer does before a
refactor of `src/canvas-engine/tools/useInteraction.js` or
`src/canvas-engine/rendering/CanvasRoot.jsx`. It mounts the real CanvasRoot and
store of each version in jsdom (`--old` a git ref, unpacked under
`tmp/canvas-replay/`; `--new` the working copy by default) and plays the same
pointer, wheel and key sequences through both: 34 hand-written gestures
(select, drag, resize, draw, pan/zoom, text edit, double-tap, connectors,
multi-select, undo...) and 300 generated from seeds. Time and randomness are
frozen, so two runs of the same code print the same digest. After every step it
compares the store, the undo history, the selection chrome and a digest of the
rendered canvas, and names the first step that differs (`--show <id>` prints a
whole trace). About a minute; 0 different means no gesture changed. jsdom has no
layout or text editing, so what a shape's editor does once editing starts is
outside it; Playwright covers that.

It also opens boards on a real key against a fake runtime and IndexedDB
(`scripts/canvas-replay/vault.js`, `syncScenarios.js`): 23 written and 60
generated sync scenarios (load from the vault or the browser copy, legacy keys,
another device saving, the conflict banner and Pull latest, the runtime going
down, a hidden window's beacon, switching or leaving a board). Each step adds
what the vault and IndexedDB hold and the requests made, so a refactor of
CanvasRoot's load, save and leave code is pinned too.

Playwright uses port **7390** by default, separate from the desktop app on
7340. It starts its own server and refuses to reuse an occupied port, even if
that port serves A6. Its `tmp-vault` and `tmp-appdata` are test-only; never point
the suite at a personal vault. Use `A6_PORT=<free port>` when running multiple
isolated suites at once.

Proof screenshots go through `proofPath()` in `tests/playwright/helpers/proof.js`.
They land in `test-results/proof/` (gitignored) by default, so `npm run
test:playwright` never dirties the tree. Set `A6_PROOF_DIR=docs/proof` to
refresh the committed proof images for a PR ([PR proof](PR_PROOF.md)).

CI (`.github/workflows/ci.yml`) runs `npm test` on every PR and adds `npm run test:playwright` once the PR is Ready and nightly on `main` ([CI](CI.md)). The Mac app workflow (`.github/workflows/desktop-mac.yml`) builds an unsigned Apple Silicon artifact nightly, on Run workflow, and on PRs labelled `mac-build` or touching the desktop host; it does not replace those tests. `test` also runs `vite build`, the bundle the Mac app ships.

## Scoreboard vs hosted A6

Parity means the **portable** hosted gate (canvas-engine units, Muse v2 units, `/canvas-bench` Playwright), not Vercel/LangSmith/OAuth.

| Surface | Hosted `beta` | a6-local now | Gap |
| --- | --- | --- | --- |
| Unit files on disk | ~445 (many hosted-only) | 182 | Hosted extras are KV, auth, MCP, eval/tests |
| Vitest in default `npm test` | `server/**` + canvas-engine + services | **160 files / 1530 tests** | ~23 unused (jobs, Linear HTTP, recipe production env) |
| Native `/canvas-bench` Playwright | ~53 native specs | **48 native + chrome/screenshots** | cloud strip, settings chrome, chat-copy HTML |
| Live evals / visual judges | promptfoo, LangSmith, PM judge | `npm run eval` (offline loop/soul) | Keep optional + key-gated |

Next portable slices: chat-copy HTML utils.

## What this repo runs

- **Vitest include** covers `test/`, `src/runtime/`, canvas-engine units, Muse memory, scene/tools/recipes/layout that already pass locally, and the hosted `check:agentic` allowlist.
- **Playwright canvas-bench pack** is the hosted daily-CORE set plus the portable OPTIONAL / path-scoped native specs, rewritten to use Playwright `baseURL` and `window.__canvasStore`.
- **Product chrome** stays in `tests/playwright/home-chrome.spec.js` and the screenshot bar.

## What stays out of default CI

These hosted suites are real, but they need accounts, KV, LangSmith, Vercel, or Muse v1 prompts:

| Hosted suite | Why it does not land here |
| --- | --- |
| Path-classify / draft-vs-ready CI, Vercel preview smoke | Hosted Actions + dashboard ingest |
| Promptfoo, LangSmith traces, scheduled evals | Live model + hosted traces |
| Visual judges (`eval/playwright/*`) | Hosted preview URLs and LLM judges |
| Muse v1 home/daily/project eval JSON | Wrong loop and tools for local Muse v2 |
| OAuth `memory.spec`, tldraw persistence-migration | No account; vault files win |
| Linear / MCP / durable job Playwright | Those runtimes are not local product |
| `snapshotFreshness` cloud-merge units | KV / cloud snapshot policy |

Optional later: live `eval` with `A6_OPENROUTER_API_KEY` (never write keys into the vault), or a vault-backed image-persistence check.

## Playwright rules

- Target `/canvas-bench` or product routes on the local runtime.
- Prefer a shared page + `window.__resetCanvas()` between cases.
- Use relative paths (`/canvas-bench`). Do not hardcode `localhost:3000` or a hosted `TEST_URL`.
- Wait for `[data-canvas-ready="true"]` (or the board load) before seeding shapes. The board load resets the store and can replace shapes and the camera after a test has built its scene.
- Daily boards share one vault for the whole run. The journal is stored on that day, so a repeated YYYY-MM-DD lets the next test read the previous notes. Take the day from `freshDailyDate()` in `tests/playwright/helpers/freshDaily.js`. A date folded out of the clock repeats about every 8.4 seconds.
- A Mac run writes `*-darwin.png` snapshots next to the linux ones. Commit them. Specs name the file without the suffix (`home-canvas.png`); Playwright adds the platform.
