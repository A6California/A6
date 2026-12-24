---
name: meeting-notes
description: "Transform meeting transcripts into structured visual breakdowns on the canvas. Supports Granola JSON, Zoom VTT, and plain text with speaker labels. Use when the user pastes meeting notes or what was said on a call, asks to break down a meeting or call, wants the decisions and action items (with owners) pulled out of a conversation, or imports a transcript."
---

# Meeting Notes Breakdown

Use this skill when the user pastes a meeting transcript, asks to "break down" or "process" meeting notes, or imports a transcript file. Common triggers: "break down this meeting", "process these notes", "meeting summary", "what did we decide", "action items from this meeting".

## What it does

Reads the transcript yourself and puts a structured breakdown on the board with **one `change_board` call** (one undo step):

1. **Read** the transcript. Granola JSON (`{ title, transcript: [{ speaker, text }] }`), Zoom VTT (`HH:MM:SS.mmm --> …` cues) and plain `Speaker: text` lines all read the same way: who said what, in order.
2. **Extract** decisions, action items (with owner when one was named), topics, open questions, and two or three key quotes with the speaker. Only what the transcript says. Do not invent an owner or a date.
3. **Write** it with `change_board`.

## Layout variants

- **Document (default)** — one `document`: title is the meeting title (or "Meeting notes — [date]"), body in Markdown with `## Decisions`, `## Action items` (`- Owner: action`), `## Topics`, `## Open questions`, `## Key quotes`. Clean, scannable, good for archiving.
- **Spatial** — only when the person asks to see it laid out, spread out, or on the board as notes:
  - one `note` per decision, `color: "#A8D5BA"` (green), ref `d1`, `d2`…
  - one `note` per action item, `color: "#F0DBC7"` (orange), text "Owner: action", ref `a1`…
  - one `note` per open question, `color: "#E9CEE5"` (violet), ref `q1`…
  - one `document` with topic summaries and key quotes
  - one `arrange` per colour group (`layout: "column"`), then `connect` each action to the decision it came from, when the transcript links them
  - all in the same call; leave out `x, y` so the group lands in open space

A very long transcript: keep the notes to one line each and put the detail in the document. Over about 40 items, use the document variant and say why.

## What to say

After the breakdown lands, tell the user what was found:

- "Broke down your meeting into N decisions, N action items, and N open questions."
- Name the most important decision or action item.
- If the spatial layout was used, mention the color coding: "Green = decisions, orange = actions, violet = questions."

If the transcript is short or has few speakers, set expectations: "This was a brief transcript — the breakdown covers what was there."

## Color vocabulary

| Color | Meaning | Hex |
|-------|---------|-----|
| Green | Decisions | `#A8D5BA` |
| Orange | Action items | `#F0DBC7` |
| Violet | Open questions | `#E9CEE5` |
