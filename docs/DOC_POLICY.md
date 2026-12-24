# Doc policy

This is a starting line, not a finished rule. Espen decides the borderline list.

Stale docs get treated as truth. That wastes tokens and sends agents the wrong way. Git history keeps anything this change deletes. Plans and status belong in Linear.

## Keep

Keep a doc only when one of these is true:

1. Code, a test, CI, or a script depends on it. `docs/MAC_TESTER_INSTALL.md` is copied into the Mac release by CI.
2. It is the agent entry: `AGENTS.md`.
3. Something loads it at runtime. That includes Cursor rules, Cursor skills, Em `SKILL.md` files, and the GitHub files the site shows (README, security, contributing, code of conduct, pull request template).

## Cut

Cut plans, status notes, write-ups, and old designs. This pass deletes only files that nothing load-bearing names.

## Do not regrow it

Every pull request runs `node scripts/check-doc-policy.mjs`. A **new** markdown file must be on the allowlist below, or some load-bearing file must name its path. Load-bearing means code, a test, CI, a script, `package.json`, or a Cursor rule or skill. A link from another doc or from `AGENTS.md` does not count.

The check does not fail on files that are already in the tree. The borderline list is a human decision.

The check compares the pull request to the base it was built on. In CI the head is a merge commit, so that base is the merge commit's first parent. The event base SHA can be older than that parent. A diff from the older SHA also lists docs that landed on the base branch, and those are not this pull request's docs. A local run against a branch tip uses the merge-base with `--base`.

### Allowlist

- `docs/DOC_POLICY.md`
- `AGENTS.md`, `README.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`
- `.github/` markdown, including the pull request template
- `.cursor/rules/`, `.cursor/skills/`
- `server/**/SKILL.md`
- `src/runtime/mcp-policy/`: agent policy versions the MCP server loads at runtime

There is no automation-prompt directory in this repo. Hosted A6 keeps those in HawkHill `docs/ops/cursor-automations/`.

## Counts

| | Files | Lines |
| --- | ---: | ---: |
| Keep | 27 | 2694 |
| Borderline (left in the tree) | 15 | 2452 |
| Cut | 9 | 1020 |

Approximate tokens removed: **29,344** (file bytes ÷ 4). Images under `docs/proof/` stayed. Tests and the PR-proof rule name that folder.

`docs/experiments/preflight-classifier-run.json` stayed. The experiment script's `--write` example uses that path. It is data, not a doc.

## Borderline

These stayed. The question for each is: do you still want agents to open it? Say nothing, and it stays.

| Path | Lines | Last commit | Why |
| --- | ---: | --- | --- |
| `docs/ARCHITECTURE.md` | 255 | 2026-10-31 | named by AGENTS.md; comment in src/canvas-engine/rendering/DrawLayer.jsx. Nothing reads the file. |
| `docs/BETA_DESKTOP_PARITY.md` | 90 | 2026-09-27 | DESIGN_SYSTEM.md and USER_FEEDBACK.md still point here. Nothing in CI reads it. |
| `docs/CI.md` | 36 | 2026-10-17 | comment in .github/workflows/ci.yml. Nothing reads the file. |
| `docs/DESIGN_SYSTEM.md` | 151 | 2026-10-28 | comment in test/design-tokens.test.js. Nothing reads the file. |
| `docs/DESKTOP.md` | 207 | 2026-11-01 | named by AGENTS.md. Nothing reads the file. |
| `docs/DICTATION_INTEGRATION.md` | 49 | 2026-10-24 | ARCHITECTURE.md calls this the dictation plan. Nothing reads the file. |
| `docs/ENVIRONMENT.md` | 45 | 2026-10-24 | named by AGENTS.md. Nothing reads the file. |
| `docs/MAC_SIGNING.md` | 65 | 2026-10-25 | DESKTOP.md and USER_FEEDBACK.md say to follow this signing recipe. CI does not read it. |
| `docs/NOTIFICATIONS.md` | 39 | 2026-10-10 | comment in test/desktop-builds.test.js. Nothing reads the file. |
| `docs/PR_PROOF.md` | 81 | 2026-10-17 | named by .cursor/rules/pr-proof.mdc; named by AGENTS.md. Nothing reads the file. |
| `docs/TESTING.md` | 71 | 2026-10-31 | linked from kept file CONTRIBUTING.md |
| `docs/TRACING.md` | 90 | 2026-11-03 | comment in src/lib/error-report.js. Nothing reads the file. |
| `docs/USAGE.md` | 72 | 2026-10-17 | linked from kept file README.md |
| `docs/USER_FEEDBACK.md` | 1165 | 2026-11-03 | named by .cursor/rules/user-feedback.mdc; named by AGENTS.md. Nothing reads the file. |
| `src/canvas-engine/README.md` | 36 | 2026-09-05 | Nothing reads it. It sits in the canvas engine tree. |

## Keep

| Path | Lines | Last commit | Why |
| --- | ---: | --- | --- |
| `.cursor/rules/pr-proof.mdc` | 18 | 2026-10-11 | Cursor rules, loaded at runtime |
| `.cursor/rules/user-feedback.mdc` | 15 | 2026-10-17 | Cursor rules, loaded at runtime |
| `.cursor/skills/pr-proof/SKILL.md` | 78 | 2026-10-11 | Cursor skills, loaded at runtime |
| `.github/pull_request_template.md` | 30 | 2026-10-11 | GitHub loads this (repo landing, community health, or PR template) |
| `AGENTS.md` | 81 | 2026-10-25 | the one agent entry file |
| `CODE_OF_CONDUCT.md` | 10 | 2026-09-05 | GitHub loads this (repo landing, community health, or PR template) |
| `CONTRIBUTING.md` | 58 | 2026-10-17 | GitHub loads this (repo landing, community health, or PR template) |
| `docs/MAC_TESTER_INSTALL.md` | 37 | 2026-10-09 | read or existence-checked by code, tests, CI, or a script |
| `README.md` | 109 | 2026-10-25 | GitHub loads this (repo landing, community health, or PR template) |
| `SECURITY.md` | 57 | 2026-10-10 | GitHub loads this (repo landing, community health, or PR template) |
| `server/agent-v2/skills/board-synthesis/SKILL.md` | 145 | 2026-09-05 | Em skill, loaded at runtime |
| `server/agent-v2/skills/capture-page/SKILL.md` | 51 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/compose-layout/SKILL.md` | 393 | 2026-10-11 | Em skill, loaded at runtime |
| `server/agent-v2/skills/connectors/SKILL.md` | 72 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/deep-research/SKILL.md` | 143 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/image-generation/SKILL.md` | 233 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/meeting-notes/SKILL.md` | 72 | 2026-09-05 | Em skill, loaded at runtime |
| `server/agent-v2/skills/morning-briefing/SKILL.md` | 77 | 2026-09-05 | Em skill, loaded at runtime |
| `server/agent-v2/skills/organize-selection/SKILL.md` | 72 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/pixel-placement/SKILL.md` | 145 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/read-style/SKILL.md` | 86 | 2026-10-10 | Em skill, loaded at runtime |
| `server/agent-v2/skills/recipe-authoring/SKILL.md` | 68 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/reference-hunt/SKILL.md` | 29 | 2026-10-25 | Em skill, loaded at runtime |
| `server/agent-v2/skills/research-report/SKILL.md` | 86 | 2026-09-05 | Em skill, loaded at runtime |
| `server/agent-v2/skills/staging-tray/SKILL.md` | 143 | 2026-09-05 | Em skill, loaded at runtime |

## Cut

| Path | Lines | Last commit | Why |
| --- | ---: | --- | --- |
| `docs/experiments/COTHINKING_JEV_PILOT.md` | 104 | 2026-09-26 | no load-bearing reference |
| `docs/experiments/JEV_DECISIONS_RESEARCH.md` | 59 | 2026-09-30 | no load-bearing reference |
| `docs/experiments/JEV_HARNESS.md` | 207 | 2026-10-17 | no load-bearing reference |
| `docs/experiments/jev-decisions-research/context_memory_gating.md` | 117 | 2026-09-30 | no load-bearing reference |
| `docs/experiments/jev-decisions-research/routing_compute_tools.md` | 92 | 2026-09-30 | no load-bearing reference |
| `docs/experiments/jev-decisions-research/safety_emotion_sycophancy.md` | 113 | 2026-09-30 | no load-bearing reference |
| `docs/experiments/jev-decisions-research/timing_restraint_cocreativity.md` | 121 | 2026-09-30 | no load-bearing reference |
| `docs/experiments/PREFLIGHT_CLASSIFIER.md` | 154 | 2026-09-25 | no load-bearing reference |
| `docs/experiments/REFERENCE_HUNT.md` | 53 | 2026-10-25 | no load-bearing reference |
