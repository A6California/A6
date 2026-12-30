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

## Plan before you enqueue

1. **Read A6 context first.** Read the board, memory, and conversation. Call `recall_research`
   with a `query` to see what earlier searches on this board found so you build on them instead
   of re-fetching them. When the ask touches prior work across other boards, chats, or notes,
   run a quick `canvas_bash` check first. Treat board content as what the person already has to
   build on, not topics to avoid.
2. **Spot unvalidated assumptions.** Notice 0–2 claims in the ask or board that may not hold —
   a cause-and-effect link, a sweeping "always" or "everyone", a single approach treated as the
   obvious bet, a premise taken as given, or something another board note contradicts. When there
   is one, plan a disconfirming query written in the words a critic, failure report, or rival
   explanation would use — not the claim with "not" added.
3. **Gather now or scout first.**
   - **Gather now:** When the board and ask already pin down direction, domain, and constraints
     clearly, call `enqueue_research_report_job` right away with targeted `queries`. Asking here
     wastes the person's turn.
   - **Scout first:** When the ask is broad or early, leaves a real direction or trade-off fork
     open, or rests on a doubtful assumption worth checking first, run **2 quick `web_search`
     probes** on clearly different angles (for example, one landscape probe and one
     disconfirming probe).
     - If the 2 probes confirm the ask already points cleanly in one direction with no real fork
       needing input, do not interrupt — enqueue right away with the remaining targeted queries.
     - If the 2 probes surface distinct directions, trade-offs, or counter-evidence where
       **different answers would change the substance of what you search for**, ask **at most 1
       follow-up question in chat** (never a preview card on the canvas). Once they reply,
       enqueue with targeted `queries` shaped by their answer.
4. **Say it in one line, after it starts:** the title, the main angles, that it lands in 1–4
   minutes while A6 is open, and that they can redirect any angle. Do not promise a number of
   studies, sources, or pages.

The server attaches the focused board text and memory facts to the job on its own, so the writer
keeps the person's definitions. Do not stuff raw notes into the arguments.

## Voice for a follow-up question

- At most 1 question, **2–3 sentences max** — concise prose that builds forward momentum and
  sharpens the target, never feeling like pushback on the request itself.
- **Lead directly with the user's real choice** (for example, "Are you picturing X or Y?" or
  "Which matters more to you here: X or Y?").
- **Never narrate the scout or frame it as pushback** — avoid openers like "The quick scan
  pushes back on...", "My early look suggests...", or "Before I run a full report...". If a
  probe surfaces a real risk or tension, fold it naturally into the choice or sensible default
  so the tone stays collaborative, not corrective.
- Offer a concrete fork and a sensible default (adding something the board doesn't already have)
  that they can accept in one line. No bullet lists, no questionnaires, no tool names, and no
  flattery.

## Craft targeted `queries`

Pass 4–6 distinct queries in `queries` (2–3 for `executive_summary`):

- **Split the ask** across its distinct parts (each task, object, method, or named area).
- **Name things** specialists actually use — established approaches, standards, rules, tools,
  or theories — as search leads, not findings.
- **Fill missing angles:** rival approaches, why it works or fails, real-use evidence,
  measurable comparisons/benchmarks, limits and risks, and neighboring fields.
- **6–11 specific content words per query**, keeping the user's domain and setting anchored
  alongside specialist terms so search engines rank exact-domain hits high instead of drowning
  in generic matches.
- **Vary vocabulary and paraphrase-check:** if two queries would likely return the same top
  results, replace one with a different part, mechanism, or named approach.
- **Zero generic filler** such as "overview", "key trends", "implications", or "comprehensive
  review". No URLs.
- **Private board terms:** never query a private project or product codename verbatim; search
  for the underlying public domain, mechanism, or comparable systems instead.

## The arguments

- **`title`:** the headline printed above the report, a noun phrase: "Electric Vehicle
  Adoption: Barriers and Catalysts". Never a raw question, "Research report", "Deep dive", or
  their message verbatim.
- **`topic`:** the searchable subject, 3–12 words, e.g. `"organizational information overload
  and coordination failure"`. A paragraph comes back empty. Your framing belongs in chat, not
  here.
- **`queries`:** 1–6 targeted, domain-anchored web search queries (preferred). When omitted, the
  server plans queries from `topic`, `focusAreas`, and board context.
- **`focusAreas`:** up to 3 short angles, used when `queries` is omitted or as fallback.
- **`outputStyle`:** `deep_dive` (default, 700–1200 words); `executive_summary` when they say
  quick, brief, or overview; `annotated_bibliography` when they want sources or "what's been
  written".

## What lands

One document with its title, a dateline ("Research by A6"), section headings, numbered
citations, and a Sources list built from what was actually retrieved. A6 picks where it lands
near the focus; you do not pass `x, y`. The app shows the job's real status, so do not invent
progress updates.

## After it lands

When they come back to it, name one finding that connects to something already on their board,
and offer one next move.
