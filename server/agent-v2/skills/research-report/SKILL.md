---
name: research-report
description: "Research a topic on the web and place one cited write-up on the board in this turn, from a short summary to a sectioned report with sources. Use when they want researched findings on the board now. Not for a background deep dive that takes minutes (deep-research), a quick fact for chat (web_search), or notes already on the board."
tools: search_and_create_document, recall_research
---

# Research report (canvas)

Use `search_and_create_document` when the user wants researched findings placed on the canvas right now, in this turn — whether a short write-up or a full report. Loading this skill gives you that tool for the rest of the turn: one call searches, writes the report, and places it as **one** cited document. Once `search_and_create_document` returns a `documentId`, that single document is already on the board: never call `search_and_create_document` a second time or create a second document with `change_board` in the same turn.

## When to use this vs. deep-research

- **A one-line fact or a quick check**: `web_search` and say the answer in chat (or one note). No report.
- **This skill** (`search_and_create_document`): user wants a result now, single search pass, one document on canvas. Completes in the current turn.
- **`deep-research` skill** + `enqueue_research_report_job`: user wants a thorough multi-source report, is OK waiting 1–4 minutes, or explicitly asks for a deep dive. Use that path instead.

---

## Before calling — read context, then frame the search

### Step 1 — Read the context you already have

Before searching, review what's in your system prompt:

- **Canvas content**: what's already on the board relevant to this topic? Are there existing documents, notes, or research that could shape the framing?
- **Earlier searches**: `recall_research` (with a `query`) shows what earlier web searches on this board found, with quotes. Build on it and do not repeat a search it already answers.
- **Memory**: active goals and projects — how does this research serve what the user is building?
- **Conversation**: has the user described a specific angle, audience, or purpose?

### Step 2 — Frame the search query and title

Form a specific `query` that captures the angle the user actually needs — not just the surface topic. The query is what gets sent to the web search; be precise.

Form a clean `title` as a noun-phrase headline (see title guidance below).

**For broad requests**, state in one sentence what you're going to search for and why, then proceed immediately:
> "Searching for the state of fast fashion regulation in the EU — I'll connect it to the supply chain notes you already have on the board."

You don't need to wait for confirmation on the sync path — the user is watching. But naming the angle gives them a chance to redirect before the result lands.

### Step 3 — Connect to the canvas after

After the document lands on the canvas, say 2–3 sentences that actually synthesise what the research shows and name one connection to what's already on their board. Do not open with "Done!" — the document landing is visible. Give the user something worth the wait.

> "The regulation angle is more accelerated than the consumer pressure angle — the EU's Green Claims Directive is moving faster than brands expected. That's a direct tension with the growth assumptions in the market sizing doc you have on the right."

---

## Title guidance

`title` appears as the document heading on the canvas. Make it a clean noun-phrase headline:

- "EU Fast Fashion Regulation: Timeline and Brand Impact"
- "The State of Edge Computing 2025"
- "Longevity Research: Current Science and Investment Landscape"

Not: "What is the latest on fast fashion regulation?" ← raw question  
Not: "Research" ← placeholder

---

## Output mode

- **`mode` omitted (default)**: full sectioned report — executive summary, analysis with subsections, implications, sources with links. Use this for substantive research asks.
- **`mode: "quick"`**: short bullet summary. Use ONLY when the user explicitly wants a fast answer, a one-pager, or says "just give me the headlines."

---

## What `search_and_create_document` produces

One document shape carrying its own title, dateline, body, numbered citations, and a Sources list. You do not author the citations or the Sources section — those are generated from the sources actually retrieved, so every reference resolves and no link can be invented.

## Placement

Omit `placement.x` / `placement.y` unless the user names a specific spot. The server places the paper near the current focus / content and avoids overlapping existing images, notes, and documents. Do not invent far coordinates or park the paper on top of a photo.

## Document structure (only if you write the document yourself)

Write it as one `document` item: `change_board` create with `type: "document"`, a `title`, and the body as `text` in Markdown.

1. **Structure:** `#` title, then `##` sections chosen to fit the topic, with `###` subsections as needed.
2. **Sources:** Every factual claim from search should be traceable. End with a `## Sources` numbered list of Markdown links (`1. [label](URL)`) with URLs from search results only — never invent links.
3. **Length:** Substantive paragraphs. Avoid a single block of bullets unless the user asked for that.
4. **Honesty:** Chat copy must not promise "12 studies" or "full paper" unless the placed document actually contains that depth.

---

## When the user says the doc is "thin"

Use `web_search` with `detail: "extended"` to get `researchExcerpt` + `sourceUrls`, then rewrite the existing document in place with one `change_board` update on its `id` (`text` is the whole new body, in Markdown) — never create a second document.
