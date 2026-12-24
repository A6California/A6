---
name: deep-research
description: "Start a thorough background research report (1–4 minutes) that lands on the canvas as one cited document. Use when the person asks for a deep dive, a full or thorough report, an annotated bibliography, or research they will leave running. Not for a cited write-up on the board right now (research-report) or a quick fact (web_search)."
tools: enqueue_research_report_job, recall_research
---

# Deep research

`enqueue_research_report_job` runs a multi-source report in the background and places it on
the board as one cited document, usually in 1–4 minutes. It runs on this machine, so it only
makes progress while A6 is open.

## Which path

- **This skill:** a full report, a deep dive, an annotated bibliography, or research they will
  leave running.
- **`research-report`** (`search_and_create_document`): a cited write-up on the board in this
  turn.
- **`web_search`:** a quick fact, said in chat or put in one note.

## Start it right away

1. **Read what you have.** The board, memory and the conversation. Call `recall_research` with a
   `query` to see what earlier searches on this board found, and do not repeat a search it
   already answers.
2. **Enqueue it** once the topic is clear. Ask one short question only when the direction is
   genuinely open and a wrong guess would waste the run.
3. **Say it in one line, after it starts:** the title, the two or three angles, that it lands in
   1–4 minutes while A6 is open, and that they can redirect any angle. Do not promise a number
   of studies, sources or pages.

The server attaches the focused board text and memory facts to the job on its own, so the writer
keeps the person's definitions. Do not stuff that into the arguments.

## The arguments

- **`title`:** the headline printed above the report, a noun phrase: "Electric Vehicle
  Adoption: Barriers and Catalysts". Never a raw question, "Research report", "Deep dive" or
  their message verbatim.
- **`topic`:** the searchable subject, 3–12 words, e.g. `"organizational information overload
  and coordination failure"`. It becomes web search queries; a paragraph comes back empty.
  Your framing belongs in chat, not here.
- **`focusAreas`:** up to 3 short angles, each usable as its own search.
- **`outputStyle`:** `deep_dive` (default, 700–1200 words); `executive_summary` when they say
  quick, brief or overview; `annotated_bibliography` when they want sources or "what's been
  written".

## What lands

One document with its title, a dateline ("Research by A6"), section headings, numbered
citations and a Sources list built from what was actually retrieved. A6 picks where it lands near
the focus; you do not pass `x, y`. The app shows the job's real status, so do not invent progress
updates.

## After it lands

When they come back to it, name one finding that connects to something already on their board,
and offer one next move.
