# A6-local

Local-first canvas and Em. The vault folder is the source of truth. No account. Keys never go in the vault. Requires Node 22 or 24 (see `.nvmrc`).

## Setup

```bash
cd a6-local
npm ci
npx playwright install chromium
npm test
npx a6 init ~/Documents/A6
A6_NO_BROWSER=1 npm run dev
```

Cloud Agent checkout: `/agent/repos/a6-local`. Runtime: `http://127.0.0.1:7340` (opens `/home`). Idempotent boot: `scripts/dev-serve.sh`.

Canvas works with no model key. Em stays quiet until the user signs in with ChatGPT or adds a key in Settings → Em (the gear in the top bar, ⌘, or A6 → Settings…). Live evals may use `A6_OPENROUTER_API_KEY` — never write keys into the vault.

## Commands

```bash
npm test                 # Vitest — storage, CLI, canvas-engine, Em units
npm run verify           # the PR's test proof (PR CI only checks policy); run before a PR goes ready (-- --all: every Playwright spec)
npm run spec-map:build   # rebuild tests/playwright/spec-map.json (which browser specs run which product file; verify reads it); about an hour
npm run check:agentic    # Em agent / canvas-program allowlist
npm run check:env        # every env var read in code is listed in .env.example (docs/ENVIRONMENT.md)
npm run check:llm-providers # our LLM calls go through OpenRouter; no provider keys of ours in env; user BYOK allowed (docs/ENVIRONMENT.md)
npm run check:health     # code health: files by band (healthy, watch, unhealthy, critical) and the hotspots; add -- --update to rewrite the baseline
npm run check:layers     # which part of A6 imports which: the layers, and every import that goes the wrong way between them; add -- --update to rewrite the list
npm run check:doors      # two doors, one set of rules: board-rule code in the person's door (store, gestures, keys, menus) instead of board core; add -- --update to rewrite the list
npm run health:report    # big picture: score, trend, hotspots, every feature and its promises (Mermaid); -- --write updates docs/code-health/REPORT.md
npm run loop:replay      # Em's turn loop before (origin/main) and after (working copy) on 3,551 scripted turns (1,740 with the loop options scripted freely, 1,811 under the options the default empowered profile runs with): 0 different means nothing Em does changed
npm run canvas:replay    # the canvas interaction layer (useInteraction, CanvasRoot) before (origin/main) and after (working copy): 34 hand-written and 300 generated pointer/key scenarios plus 83 board load/save/conflict/leave scenarios against a fake runtime and IndexedDB, about 14,800 steps in jsdom with the real store, compared step by step (scripts/canvas-replay/run.mjs): 0 different means no gesture and no save changed
npm run capture:replay   # page capture (server/agent-v2/fetchers/capturePage.js) before (origin/main) and after (working copy) on 4,019 cases over a scripted browser: 0 different means nothing a capture returns or asks the browser changed
npm run lint:replay     # the design lint (lintDesign, parseColor, contrastRatio in shared/designLint.js) before (origin/main) and after (working copy) on 3,548 scenarios: the 129 calls the unit tests make (scripts/lint-replay/corpus.json) with 11 seeded variants each plus 2,000 made-up boards, every answer compared as JSON text; 0 different means Em is told the same findings and score (scripts/lint-replay/mutate.mjs proves it catches 43 planted changes)
npm run scene:replay     # what Em reads about the board (buildSceneGraph) before (origin/main) and after (working copy) on 6,000 generated boards, JSON text compared key order included; 0 different means Em sees the same board (-- --mutate proves it catches 20 planted changes)
npm run mindmap:replay  # the mind-map tools (read_map, mind_map in server/agent-v2/tools/mindMap.js) before (origin/main) and after (working copy) on 3,000 seeded boards with 1-6 calls each against a fake canvas: every canvas call, answer and log line compared; 0 different means Em reads and sends the same (scripts/mindmap-replay/mutate.mjs proves it catches 30 planted changes); it does not compare Em's copy of the board after a call, test/em-mindmap-tool-on-board.test.js holds that
npm run compose:replay  # page composing (composePage, composeSeries, formatForCard in server/agent-v2/layout/composePage.js) before (origin/main) and after (working copy) on 3,025 scenarios: the 121 calls the unit tests make (scripts/compose-replay/corpus.json) with 24 seeded variants each, every answer compared as JSON text; 0 different means every page draws the same ops (scripts/compose-replay/mutate.mjs proves it catches 35 planted changes)
npm run png:replay      # PNG export (copy/download PNG, Em's visual checkpoints, the board glance in src/canvas-engine/export/pngExporter.js) before (origin/main) and after (working copy) on 1,500 seeded scenarios in jsdom: the DOM handed to html2canvas, every canvas drawing call, every service call and every answer compared line by line; 0 different means the same pictures (scripts/png-replay/mutate.mjs proves it catches 43 planted changes)
npm run adapter:replay  # the canvas adapter (toNativeShape, normalizeNativeShape and the adapter's updateShape in src/canvas-engine/adapters/canvasActionsAdapter.js) before (origin/main) and after (working copy) on 20,329 scenarios: the 333 distinct calls the unit tests make (scripts/adapter-replay/corpus.json) with 12 seeded variants each plus 8,000 made-up shapes and 8,000 made-up edits, every answer and every patch sent to the store compared as JSON text, key order included; 0 different means every shape lands, reads and edits the same (scripts/adapter-replay/mutate.mjs proves it catches 95 planted changes)
npm run lintadapters:replay # the design lint's A6 board reader and markup reader (fromA6Shapes, parseMarkup, plainText in shared/designLintAdapters.js) before (origin/main) and after (working copy) on 6,744 scenarios: the 62 distinct calls the unit tests made (scripts/lintadapters-replay/corpus.json) with 11 seeded variants each plus 6,000 made-up A6 boards and Miro- and FigJam-style markup, every answer compared as JSON text; 0 different means the lint reads every board the same (scripts/lintadapters-replay/mutate.mjs proves it catches 27 planted changes)
npm run capturecrop:replay # page capture's in-page crop and image finder (planCropInDocument, measureChromeBoxes, collectPageLinks, collectPageImages in server/agent-v2/fetchers/captureCrop.js) before (origin/main) and after (working copy) on 3,000 seeded made-up pages in jsdom, each function run from its source text the way page.evaluate sends it: every answer and every mark left on the page compared; 0 different means the same crops, chrome and images (scripts/capturecrop-replay/mutate.mjs proves it catches 69 planted changes)
npm run visibleviewport:replay # the part of the canvas side panels leave visible, and framing or centering Em's changes in it (resolveVisibleCanvasScreenBounds, the page bounds and center, frameShapeIdsInVisibleCanvas, framePageBoundsInVisibleCanvas, centerPointInVisibleCanvas in src/services/museVisibleViewport.js) before (origin/main) and after (working copy) on 8,000 made-up screens, panels and boards through a fake editor and document: every answer, editor and document call and camera move compared as JSON text; 0 different means Em is told the same area and the camera moves the same (scripts/visibleviewport-replay/mutate.mjs proves it catches 57 planted changes)
npm run milestones:replay # Em's milestone lines during a long turn (isUnconfirmedOrPartialResult, the private evidence check, isConfirmedMilestoneResult, milestoneTextForToolResult, nextMilestoneEvent, buildSteerStatusReply in server/agent-v2/milestones.js) before (origin/main) and after (working copy) on 8,000 made-up tool results (a quarter of them with no stopping flags, so the evidence and text rules are reached), every answer compared as JSON text; 0 different means the same results count and the same lines are shown (scripts/milestones-replay/mutate.mjs proves it catches 64 planted changes)
npm run layout:replay # pages drawn from a layout tree (composeLayout and pageNameFromTree in server/agent-v2/layout/composeLayout.js) before (origin/main) and after (working copy) on 1,908 scenarios: the 159 distinct calls the unit tests make (scripts/layout-replay/corpus.json) with 12 seeded variants each (other formats, widths, cards, names, and made-up trees using every box and leaf knob), every op, page, warning and size compared as JSON text, key order included, with the clock, Math.random and randomUUID frozen; 0 different means the same pages are drawn (scripts/layout-replay/mutate.mjs proves it catches 54 planted changes)
npm run template:replay # editorial layout templates (compileLayoutTemplate, cellMetrics and slotRect in server/agent-v2/layout/compileLayoutTemplate.js) before (origin/main) and after (working copy) on 3,598 scenarios: the 46 distinct calls the unit tests make (scripts/template-replay/corpus.json) with 12 seeded content changes each plus 3,000 made-up templates (every grid track, padding form, surface, slot shape, motif and fit knob), every op, slot, warning and recommendation compared as JSON text, key order included, with the clock, Math.random and randomUUID frozen; 0 different means the same pages are built (scripts/template-replay/mutate.mjs proves it catches 65 planted changes)
npm run diagnostics:replay # what Share diagnostics sends (toSharedTurn, toSharedFeedback, toSharedError, scrubError, surfaceKind, collectBatch, sendDiagnostics, setDiagnosticsEnabled in src/sync/diagnostics.js) before (origin/main) and after (working copy) on 7,500 scenarios: 6,000 made-up turn, dream, feedback and error rows (every allowlisted field and many that must never go up) and 1,500 made-up app-data folders sent one to three times to a scripted A6 Beta (ok, failing, throwing, turned off mid-send), every answer, request body, egress note and diagnostics.json compared as JSON text; 0 different means the same bytes leave the machine and the same cursors move (scripts/diagnostics-replay/mutate.mjs proves it catches 75 planted changes)
npm run turnjournal:replay # the turn journal rows (buildTurnRecord, buildDreamRecord in src/runtime/turn-journal.js) before (origin/main) and after (working copy) on 6,504 scenarios: the 271 distinct calls the unit tests make (scripts/turnjournal-replay/corpus.json) with 23 seeded variants each, every row compared as JSON text, key order included; 0 different means every turn and dream writes the same row (scripts/turnjournal-replay/mutate.mjs proves it catches 65 planted changes)
npm run recipeschema:replay # custom recipes (normalizeUserRecipeConfig, summarizeUserRecipeConfig, createUserRecipeId in server/agent-v2/recipes/userRecipeSchema.js) before (origin/main) and after (working copy) on 6,300 scenarios: the 12 distinct calls the unit tests make (scripts/recipeschema-replay/corpus.json) with 24 seeded variants each plus 6,000 made-up recipes (half with only accepted values, so the saved recipe is compared too), every answer, error, warning and summary compared as JSON text, key order included; 0 different means every recipe is read and saved the same (scripts/recipeschema-replay/mutate.mjs proves it catches 60 planted changes)
npm run capturecmd:replay # saving captured pages and placing the reference tray (storeCapturedPages, stageReferenceTray, writeTrayToFile in src/commands/capture.js) before (origin/main) and after (working copy) on 4,883 scenarios: the distinct calls the unit tests make (scripts/capturecmd-replay/corpus.json) with seeded variants plus made-up calls, every asset save, board load and save, probe of the open window, request to it and answer compared as JSON text; 0 different means the same assets, trays and answers (scripts/capturecmd-replay/mutate.mjs proves it catches 44 planted changes)
npm run editslanded:replay # what Em is told about her own edits that did not land (describeEditCall, settleEdit, editOnBoard, describeEditsNotLanded in server/agent-v2/memory/editsLanded.js) before (origin/main) and after (working copy) on 12,544 scenarios: the 818 distinct calls the unit tests make (scripts/editslanded-replay/corpus.json) with 7 seeded variants each plus 6,000 made-up turns of tool calls, results and boards, every ledger entry, on-board answer, line and count compared as JSON text; 0 different means Em is told the same (scripts/editslanded-replay/mutate.mjs proves it catches 56 planted changes)
npm run textexport:replay # Copy as text (extractTextFromSelection, copySelectionAsText, extractShapeText and the HTML to Markdown and plain-text readers in src/canvas-engine/export/textExporter.js) before (origin/main) and after (working copy) on 4,000 made-up boards in jsdom (notes, text, documents, arrows, portals, frames with children, images, mind maps; selections as lists and Sets, with missing ids), each selection read as Markdown, plain and default text, each shape read on its own, the clipboard text and toast compared as JSON text; 0 different means the same text is copied (scripts/textexport-replay/mutate.mjs proves it catches 48 planted changes)
npm run svgexport:replay # SVG export of each shape (serializeShape and the image and arrow writers in src/canvas-engine/export/svgSerializer.js, used by Copy as SVG, Download SVG and the PNG export) before (origin/main) and after (working copy) on 8,539 scenarios in jsdom: the 77 distinct calls the unit tests make (scripts/svgexport-replay/corpus.json) at other origins and rotations plus 8,000 made-up boards (arrows with every routing, cap, dash, label and binding kind; images with every crop, fill and anchor kind; mind maps with collapsed branches; every other type), the SVG text of every shape compared; 0 different means every shape draws the same (scripts/svgexport-replay/mutate.mjs proves it catches 67 planted changes)
npm run skills:sync      # regenerate server/agent-v2/skills/_registry.js after editing any SKILL.md (check:skills verifies without writing)
npm run test:playwright  # /canvas-bench pack + chrome + screenshot bar
npm run test:canvas-bench
npm run eval             # Em eval subset (optional live model)
npx a6 init [dir]
npx a6 serve --vault dir # bind 127.0.0.1:7340, open /home
npm run desktop          # Electron window over the same runtime
npm run desktop:pack     # unsigned Mac arm64 zip/dmg (needs a Mac)
npx a6 doctor --rebuild --vault dir
npx a6 memory ls|rm|export
```

Set `A6_NO_BROWSER=1` in scripts (dev-serve.sh already does). Set `A6_HOST` / `A6_PORT` to isolate. Health: `GET http://127.0.0.1:7340/health`

## Layout

```
bin/a6.js              CLI
desktop/               Electron host (Mac .app)
src/runtime/           local HTTP + Vite / static dist
src/vault/             files-authoritative storage
src/canvas-engine/     A6-owned canvas
server/agent-v2/       Em agent loop, tools, memory
tests/playwright/      canvas-bench + screenshot bar
docs/ARCHITECTURE.md   vault vs app-data
docs/DESKTOP.md        Mac app host + launch/update plan
docs/MCP.md            outside agents on open boards (POST /mcp)
docs/USER_FEEDBACK.md  user-facing install/update recipes
tools/remarkable/      Espen's own reMarkable → daily boards connector. Not product: nothing loads it and the Mac build does not pack it (cli.js header)
```

Read `docs/USER_FEEDBACK.md` before writing install, update, or “try this” instructions. Copy the standing recipes from that file — do not skip `npm install` after `git pull`. Edit a recipe only when it changes. There is no dated log: the PR body says what changed and why, lasting rules go in the doc that owns the area, and product gaps go to Linear (team A6, project A6-local).

## Agent rules

- Product name is **A6**. Do not write HawkHill in UI or new docs.
- Vault files win. SQLite in OS app-data is a rebuildable index.
- No `VITE_*` secrets. No telemetry default. No real shell or filesystem tools for Em. The one exception is `canvas_bash`: a simulated bash over an in-memory copy of the vault's text (`src/runtime/canvas-bash.js`), with no host files or network. Its only interpreter is `js-exec`, JavaScript in just-bash's QuickJS sandbox (64 MB, 10 s); no Python. Board changes go through the canvas.
- Do not point tests at hosted A6, Vercel, Redis, or Blob.
- One concern per PR, about 15 files at most; split anything bigger. Prove it with `npm test`, Playwright, or `a6 doctor`.
- Open every PR as a draft and keep it draft until the work is done: draft pushes run no CI and cost nothing, so batch your fixes there. Before you mark it ready, run `npm run verify` (doc-policy, env and providers, then changed tests alone for standalone test edits, or Vitest, build and mapped Playwright specs for product changes; `-- --all` forces the full suite). Mark ready only on `verify: PASS`, and paste that last line into the PR body. That line is the PR's only test proof: `ci` on a ready PR checks doc-policy, env and providers, not Vitest, the build or Playwright (docs/CI.md). After ready, push only to answer review or a red check.
- `main` is the beta; a release is what users get. Full CI (Vitest, build, Playwright) runs nightly and inside every `release` run, and Espen's QA happens on the release's Mac build, not on each PR. A nightly failure on `main` is fixed forward (it posts to `#a6-ops`).
- Before you mark a PR ready, review your own diff the way a reviewer would (in Claude Code, run `/code-review` on it). Check for one concern, no drive-by files, no secrets, no new debt you did not name, and before/after evidence on the PR for any change a user can see. Fix what you find, then add one line to the PR body: `Self-review: done — <main risk, or none>`. Since 2026-11-27 no Cursor reviewer runs on PRs, so this is the only read of the diff before merge.
- Existing browser tests are locked. A PR that changes or removes lines in a file under `tests/playwright/` together with product code says `Tests: changed — <why>` in its body, or CI fails (`scripts/check-test-lock.mjs`). New specs, new tests added to a spec, test-only PRs and code-only PRs pass. Never change what a spec expects to make it pass; reword specs in a PR of their own.
- Code health may not get worse. A function is healthy at 15 paths or fewer (`complexity` in `scripts/check-health.mjs`). Each file a PR touches is compared with the same file on main: a PR may not push a function in product code past 15, and may not grow a file's worst function or add another over-limit function to a file that is already over. Equal or better passes; the check fails only on a regression. Put new logic in its own function, or say `Health: worse — <why>` in the PR body. `scripts/health-baseline.json` records the files that are over; when it is behind the code the check shows a note, not a failure, and `npm run check:health -- --update` refreshes it. On trial: CI shows it, it does not block. ESLint is installed only as a library for `scripts/check-health.mjs` (no `eslint.config.js` / standalone CLI lint); use `npm run check:health`.
- Imports follow the layers. Each product file belongs to one layer by its folder, and each layer may import only the layers below it (the table at the top of `scripts/check-layers.mjs`): host, app, runtime, em, board and places, kernel. `scripts/layers-baseline.json` lists every import that breaks this today. A PR may not add one, even if it removes another; put code that two layers need in the lowest layer both may import. Removing one always passes, and `npm run check:layers -- --update` then shortens the list. If a new one truly cannot be avoided, say `Layers: worse — <why>` in the PR body. Em and the runtime may import only the board core from `src/canvas-engine`: the files listed in `scripts/board-core.json`, which say what a board is and run with no window. A board core file may not use React, the store, `document`, `window` or a Node built-in; keep that work in the canvas engine and pass its result in. To let Em use another pure board file, add its path to that list. On trial: CI shows it, it does not block. `npm run health:report` shows these and the other architecture numbers (`scripts/architecture-metrics.mjs`), which are informational.
- A board rule lives once, in the board core, and both doors call it: Em's (`core/boardEngine.js`) and the person's (store, gestures, keys, menus). A rule is what moves with a frame, what a delete takes, how stacking is renumbered, what a drop joins. `npm run check:doors` finds the parts of a rule a script can see outside the board core: working out what a frame holds, setting `parentId`, `zIndex` or `locked`, giving the store shapes no core function made, writing shapes one by one in a menu, key, mind-map or store action, and a copied core function. Today's places are listed one by one in `scripts/board-doors-baseline.json`; a new one fails, even if the same PR removes another. Put the rule in `core/boardRules.js` and call it with `store.applyBoardRule(label, rule)` for the person and a step in `core/boardEngine.js` for Em. A gesture on the item in hand is free. If a place truly cannot be avoided, run `npm run check:doors -- --update` and say `Doors: worse — <why>` in the PR body. The check does not see sizes or positions worked out for several items, a changed rule inside a listed place, or where a lock is respected: for those, write a test that runs both doors on the same board. Not in CI yet: run it when you change `src/canvas-engine`.
- Whenever you add or edit any `server/agent-v2/skills/*/SKILL.md`, run `npm run skills:sync` and commit the updated `server/agent-v2/skills/_registry.js` (`skillLoader.test.js` fails in CI when they drift).
- Isolate local test servers and Playwright runs from the live Mac app (`127.0.0.1:7340` and `~/Documents/A6`): always pass a dedicated `A6_PORT` plus temporary `A6_VAULT`/`A6_APPDATA` (or `A6_TEST_VAULT`/`A6_TEST_APPDATA` under `/tmp/`).
- Browser specs must wait on real UI or store conditions — wait for `.nce-root[data-canvas-ready="true"]` before mutating `window.__canvasStore`, and use `expect.poll` / `waitForFunction` instead of fixed `waitForTimeout(...)` sleeps.
- When updating an open PR whose contract, scope, or Mermaid diagram changed, update the PR title and body before pushing the new commit so automated reviewers read the matching description. Use a separate git worktree per concurrent PR rather than switching branches in one checkout.
- Show success: UI/design PRs attach screenshots; flow/logic PRs get a small Mermaid on GitHub. Say **what** and **why**. See `docs/PR_PROOF.md`.
- Branch from `main`. Conventional commits: `feat:`, `fix:`, `docs:`.
- Keep the recipes in `docs/USER_FEEDBACK.md` current.
- User-visible and model-facing text says Em (the assistant) or A6 (the product). Generated work is signed "by A6" (for example "Research by A6").
- Code says Em too: identifiers, comments, test titles, window events, CSS classes and test ids. `test/legacy-name-guard.test.js` fails on any new use of the old name. Its allowlist holds what still needs a rename phase (file names, routes, stored data, env vars) and the few legacy readers that stay for good. Do not add to the allowlist to make a change pass; rename instead.

## Design details: fonts, type, glyphs, icons

These get more attention than code, because a test can pass while the result looks wrong (a typed `->` once became the `→` character, drawn by a fallback font, instead of Inter's own arrow).

- Before changing how a character, font, weight, size, spacing or icon looks, write down exactly what should appear and which font or icon set draws it. If the ask could mean two things, ask Espen with screenshots of both. Do not guess.
- Check which font really draws the glyph (Chrome DevTools `CSS.getPlatformFontsForNode`). The bundled Inter subsets lack many symbols, so a character can silently fall back to another font. Inter's own features (such as `calt`, which draws `->` as an arrow) beat swapping in Unicode characters.
- Prove it with real-size, tight-cropped screenshots (deviceScaleFactor 2), before and after side by side, on every surface it touches: canvas text, sticky, document, board journal, shape label, Em. Show it while editing and after. A unit test on characters is not evidence of how it looks.
- The milestone's human task for these PRs is a look check against those screenshots.

## Em policy

How Em behaves is decided in one file: `docs/EM_POLICY.md`. The soul, profile lines, loop corrections and critic prompt apply it and must not add policy of their own. Do not change the policy, or what those files tell Em, without Espen's written go. A fix that only makes a tool work goes in the code, not in Em's instructions. CI asks every PR that touches those files to change the policy file or say `Policy: unchanged — <why>` in its body.

## Product promises

What A6 promises its users lives in `docs/code-health/promises.json` (v1.0) and is rendered into `docs/code-health/REPORT.md` via `npm run health:report -- --write`. All promise changes come as proposals in PRs that Espen merges. CI (`scripts/check-promises.mjs` / `.github/workflows/promises-guard.yml`) requires every PR touching `promises.json` to regenerate `REPORT.md`, name every added, changed, or retired promise ID in the PR body, include clear **Before / After** framing for wording or bar changes, and state explicitly **Verified by** test/eval files (any promise promoted to `proven` must name a file from `proved_by`).

## Docs

The rule is `docs/DOC_POLICY.md`. Read it before adding a markdown file. Plans and status go in Linear. A new doc that nothing load-bearing names fails CI.

## Cloud Agent notes

Install finds `a6-local/package.json` under `/agent/repos` or `/workspace/repos`, then `npm ci` and Playwright Chromium.

Default vault: `~/Documents/A6` (`A6_VAULT`). Bind with `A6_HOST` / `A6_PORT`.

Hosted A6 lives in the sibling `hawkhill` checkout. Do not mix its Vercel/KV secrets into this vault.

PR tool URLs are lowercase. The Cursor PR tool matches repo URLs case-sensitively against the checkout remote `github.com/a6california/a6-local`. Pass `pr_url` and `remote_url` in lowercase (`https://github.com/a6california/a6-local/pull/123`) or pass `branch_name`. `A6California/A6-local` fails with "PR URL must belong to the current repository".

The in-agent `gh` token is read-only by design. Close PRs, comment, and resolve threads through the PR tool, not `gh`. Read branch protection from rulesets (`gh api repos/A6California/A6-local/rules/branches/main`), not the classic `/protection` endpoint, which returns 403.
