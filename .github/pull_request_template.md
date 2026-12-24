## In plain words

<!-- 3–5 sentences. What changed, why it is better, what (if anything) Espen must do. If nothing: “Nothing needs you.” -->

## Why

<!-- The job this does that the old path did not. -->

## Visual evidence

<!-- UI/design: after (and before if you have it), embedded so it renders (docs/PR_PROOF.md). Flow/logic: Mermaid below. Docs-only: write “Waiver: no visible UI.” Mac-native menu, live model reply, or Mac pack: “Cloud can't capture: … Shown by: … Covered by: …” -->

```mermaid
flowchart LR
  before[Before] --> after[After]
```

## How to try

```bash
git pull --ff-only origin main
npm install
npx a6 serve --vault ~/Documents/A6
```

## Test plan

<!-- Changed or removed lines in an existing spec under tests/playwright/, together with product code? Add a line: “Tests: changed — <why>”. -->

- [ ] `npm test`
- [ ] Playwright or browser path you actually used
