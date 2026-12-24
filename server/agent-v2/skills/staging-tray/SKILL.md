---
name: staging-tray
tools: execute_canvas_program
description: "Drop several mixed artifacts or unplaced research onto the canvas as one tidy 'placed here for now' tray (a labelled frame with sections and an even grid) instead of scattering them, or tidy a messy cluster into one with adopt. Plain notes the person asked for are not a tray."
---

# Staging tray

## Purpose

Arranging things by hand on the canvas is part of how people think. Your job when
you add several artifacts at once is not to decide where each one finally belongs
— it is to hand them over in a state that is **obviously provisional and easy to
re-arrange**: one frame, aligned columns, consistent gutters, labelled sections.

That is a staging tray. The user drags what they want out of it, moves the whole
tray aside, or deletes it once the thinking has moved on.

## When to use a tray, and when not to

| Situation | Use |
| --- | --- |
| Research or search results with no named destination | `stageArtifacts` |
| A mix of kinds (a summary note **and** two papers) with no named spot | `stageArtifacts` |
| "Tidy these up into a tray", "this corner is a mess" | `stageArtifacts` with `adopt` |
| Plain notes or cards the person asked for ("three notes on X"), however many | `change_board` creates, no tray |
| "Grid these", "line these up", "tidy these up" | `change_board` `arrange` on the selected ids, no tray |
| One artifact, or the user named a spot ("here", "next to this", "in that frame") | `change_board` with `beside` or `into`, no tray |
| Content that should read as a designed page (poster, one-pager, slides) | `composeStyledPages` — load **compose-layout** |

The rule of thumb: **a tray is for several things going somewhere provisional
that the person will sort themselves.** Do not wrap a plain ask in a tray: three
notes are three notes.

## How to apply

Call `execute_canvas_program` with a single `stageArtifacts` step. You supply
meaning; A6 resolves every pixel — sizes, columns, gutters, section order, and
where the frame lands in open space.

Do **not** pass a `budget`; A6 already bounds interactive work. For a checklist
already on the board, pass `fromShapeId` (or rely on the selected card) plus
optional `fontSize` — you do not need to retype every row. A dumped HTML/markdown list in `items` is also split into one note per row.

```json
{ "program": {
  "version": 1,
  "steps": [{
    "op": "stageArtifacts",
    "title": "Attention & long-context reading",
    "items": [
      { "kind": "note", "text": "TL;DR — both papers argue context length is a retrieval problem, not a capacity one." },
      { "kind": "document", "title": "Attention Is All You Need", "content": "<h3>Summary</h3><p>…</p>" },
      { "kind": "document", "title": "Lost in the Middle", "content": "<h3>Summary</h3><p>…</p>" },
      { "kind": "note", "text": "Open question: does this hold past 200k tokens?" }
    ]
  }]
} }
```

### Item kinds

| `kind` | Becomes | Fields |
| --- | --- | --- |
| `note` | Sticky note | `text`, optional `color` |
| `card` | Card note (rectangular, left-aligned) | `text`, optional `color` |
| `document` | Document | `title`, `content` (HTML) |
| `text` | Plain text block | `content` |
| `image` | Image | `src` |
| `shape` | Primitive | `geo`, `label`, optional `fill` |

Omit `kind` and A6 infers it from the fields you passed.

### Grouping

By default items are sectioned by kind — Documents, Images, Cards, Notes, Text,
Shapes — each with its own divider rule and count label.

Give items a `section` string when meaning groups them better than type does:

```json
{ "kind": "document", "title": "Lost in the Middle", "content": "<p>…</p>", "section": "Sources" }
{ "kind": "note", "text": "Does this hold past 200k tokens?", "section": "Open questions" }
```

Custom sections keep the order you wrote them in. Use them when the user is
thinking in categories ("sources vs. questions", "keep vs. cut"), not otherwise —
kind grouping is already tidy.

### Finish: provisional or committed

Pick the finish from the job the person named, not from the content.

| The person wants | `finish` |
| --- | --- |
| Material to think with: research results, ideas, captures, anything they will sort themselves. Also any ask that does not say | `provisional` (default) |
| Something finished to share or show: "make an affinity map", "a mood board for the client", "lay these out so the team can read them" | `committed` |

`committed` keeps the same groups and drops the staging chrome: a big title, one headed panel per group, groups laid out in a grid, and full note text that shrinks to fit instead of being cut. Give items a `section` so each group gets its heading.

### Keep this

When the person settles on a tray ("keep this", "that's it", "make it final"), turn it into the committed finish in place. Their items and edits stay; only the tray chrome changes:

```json
{ "program": { "version": 1, "steps": [{ "op": "keepTray", "frameId": "tray-abc-frame" }] } }
```

They can do the same themselves: right-click the tray, then Keep this layout.

### Tidying what is already there

Pass `adopt` with shape ids to pull existing artifacts into a tray. Adopted
shapes are **moved and resized** into the grid, so say so:

```json
{ "program": {
  "version": 1,
  "steps": [{
    "op": "stageArtifacts",
    "title": "Tidied cluster",
    "adopt": ["note-abc", "note-def", "text-document-ghi"]
  }]
} }
```

You can mix `adopt` and `items` in one step to fold new artifacts in with old.

### Revising a tray

To refill an existing tray, pass `replaceFrameId` with its frame id. A6 replaces
the whole tray group in one undoable transaction and keeps its position. Adopted
shapes are never deleted by a replace.

## Rules

- **Never pass coordinates.** No `x`, `y`, `w`, or `h` on items. Omit `origin`
  too, so A6 packs the tray into open space instead of covering existing work.
  Only set `origin` when the user names a spot.
- **Keep staged copy short** (provisional finish). A tray cell is a preview, not the finished
  artifact: notes read best at one or two lines, documents as a heading plus a
  short summary. Long copy is clamped to fit the cell, which loses your words.
  If the user wants the full text, put it in one document and stage that.
- **Do not follow a tray with layout clean-up.** The grid is already aligned.
  Never `arrange` or `move` tray contents with `change_board` — that breaks
  the rail the tray exists to provide.
- **One tray per drop.** Do not create a second tray beside the first for the
  same request. Add the items to one step, or use `replaceFrameId`.
- **Respect the tray check.** `execute_canvas_program` returns `trayReview`. If
  `trayReview.ok` is false, the tray is not tidy — fix it before saying it is.
- **Name it in the user's words.** `title` should say what the pile is
  ("Attention & long-context reading", "Ideas from the call"), not "Staged
  artifacts".

## After it lands

Say what you staged and make the provisional framing explicit, so the user knows
they are expected to move things:

- "Put the two papers and your TL;DR in a tray on the right — documents on top,
  notes underneath. Drag anything out where you want it, or move the whole tray."
- "Tidied that cluster into one frame — seven notes in a grid, nothing lost."

Do not expose coordinates, shape ids, column counts, or the program itself.
