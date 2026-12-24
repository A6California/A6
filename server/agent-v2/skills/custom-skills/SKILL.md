---
name: custom-skills
description: "Save or update a reusable skill the person writes with you: a playbook, checklist, recurring procedure, or personal preferences for a built-in skill. Use when they say make a skill, create a skill, update my skill, save this as a skill, or turn this into a playbook. Not for a delivery that lands on a schedule (editions) or a fact to remember (memory)."
tools: save_custom_skill
---

# Custom skills

Loading this skill gives you `save_custom_skill` for the rest of the turn. It saves a plain
Markdown file in the vault (`skills/<name>.md`) that the person can edit in any editor or toggle
in Settings → Skills. Next time their words match it — or they type `/<name>` — Em loads it.

## When to use it

- "Make a skill for…", "save this as a skill", "turn this into a playbook", "every time I ask
  for X, do it this way".
- "Update my `<name>` skill to…" (pass `update: true`).
- "Whenever you do meeting notes, always include…" (set `extends: meeting-notes` and pick a
  personal name like `my-meeting-notes`).

When not to use it:

- Something A6 should deliver on its own at a set time (a morning page, a weekly review): an
  Edition, the `editions` skill. A reusable procedure the person asks for, even a weekly one
  ("every Monday, turn my standup notes into a summary"), is still a skill.
- A fact about the person or their project: `memory`.

## Write it with them

1. Agree what it is for in one line. Ask one question only if the trigger or the steps are unclear.
2. Call `save_custom_skill` once:
   - **name**: short, lowercase, hyphens (`standup-notes`). Never a built-in skill's id.
   - **description**: what it does and when to use it, third person, with the phrases they
     would actually type (include quoted triggers or `Triggers: ...` when helpful).
   - **instructions**: Markdown with `##` sections. Their steps in their words, in order.
     Short and complete. Name the board changes it makes in plain words, not tool names.
   - **extends** (optional): built-in skill id when adding personal preferences to an existing
     built-in skill.
   - **update** (optional): `true` when updating an existing custom skill of the same name.
3. Do not paste the instructions or raw tool output back in chat.

## After it lands

- Saved: say so in one line, mention where it lives (`skills/<name>.md` and Settings → Skills),
  and give one example of what to type (or `/<name>`) to use it.
- Error: quote it briefly and give the fix (another name, shorter text, or delete a skill in
  Settings → Skills).
