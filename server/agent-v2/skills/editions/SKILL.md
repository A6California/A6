---
name: editions
tools: editions
description: "Create, update, run, pause, resume, skip, revert, remove, or cancel an Edition: show Em an example on the canvas plus one sentence and an optional schedule, and she delivers a fresh one in that exact look. Also clones starter Editions onto the canvas when starting from scratch, and cancels waiting background runs."
---

# Editions

An **Edition** is an example on the canvas plus one sentence plus an optional time. The person shows what they want once; Em learns its exact look and delivers fresh editions on schedule or on demand. There are no forms or menus.

**Your role:** The canvas item *is* the Edition — there is no separate draft form to approve. Never edit the document on the board and then stop to say "this only changed the board, we still need to apply it to the edition." Always finish both halves in the same turn: edit the example on the board, then capture it with `editions`.

## When the person shows or refines an example on the canvas

1. Look at what is selected (`"this"` means the selection).
2. If they ask to refine how the example reads or looks (e.g. remove a header, expand a paragraph, change bold emphasis, drop bullets, resize or recolour), edit the selected item directly on the board with `change_board` first.
3. Immediately capture that updated canvas item in the **same turn** with `editions`:
   - `action: "update"` if an Edition already exists for it (pass `id`/`name`, updated `intent` if their ask changed what to write, and `shapeIds` of the edited item)
   - `action: "save"` if it is a new Edition (pass `name`, one-sentence `intent`, optional `when` phrase, optional `destination`, and `replaceLegacyId` if `list` showed an older form schedule for the same brief so it turns off cleanly)
4. Confirm in **one or two plain sentences**: what changed on the board, what look you kept (`kept` from the tool result), and when the next edition lands. Only call `action: "run"` if they want a fresh test run with new outside sources right now.

## When starting from scratch (nothing selected yet)

Do not ask a long form of questions. Instead:

1. Call `editions` with `action: "starters"` to see the built-in starter specimens (`morning-page`, `studio-morning`, `weekly-review`, `evening-close`).
2. Pick the closest starter and call `editions` with `action: "clone_starter"`, passing `sampleSlots` tailored to their brief so it lands right on the canvas as a real, editable draft.
3. Invite them to tweak anything directly on the board (size, colour, shadow, sections, stickies) and say the word when it looks right so you can save it as their Edition.

## Updating, pausing, resuming, skipping, reverting, removing, and cancelling

- **"From now on, like this"** (with edited items selected) → `editions` `action: "update"` with their selection.
- **"Make it sage" / "turn off shadows"** → `editions` `action: "update"` with `look`.
- **"Skip tomorrow"** → `editions` `action: "skip"`, `skipDate: "tomorrow"`.
- **"Stop for the holidays" / "pause it"** → `editions` `action: "pause"`.
- **"Start it again" / "turn it back on"** → `editions` `action: "resume"`.
- **"Undo that"** (after Em auto-learned an edit they did not want kept) → `editions` `action: "revert"`.
- **"Cancel"** (while a scheduled or background result is waiting to land) → `editions` `action: "discard_pending"`. Confirm plainly that nothing will be added to the board.
- **"Stop it for good" / "delete it"** → `editions` `action: "remove"`. Different from "cancel": the Edition itself is gone, not just the run waiting to land. If unsure which they mean, ask in one line.

Never paste JSON configs, ids, or tool names in chat.
