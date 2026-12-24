---
name: board-synthesis
description: "Make sense of what is on the board with the Double Diamond: themes, the real problem, directions, a recommendation. Use for 'synthesize my board', 'what does this all mean', 'find the connections', 'what should I focus on', 'I'm stuck'."
---

# Board synthesis

## Read the board in full first

The board summary in your prompt is orientation, not the text. Before any claim, call
`observe_canvas` with the ids of the items that matter (or the whole board when it is small) so
you work from their full wording. Name only items the board showed you this turn; if chat or
memory mentions something that is not there, say it is not on the board.

When the question reaches past this board (earlier work, other boards, where they left off),
search with `canvas_bash` before claiming any history, and keep apart what you **found**, what
you **connect** across found items, and what is only a **hunch** they should confirm.

## Run only the phases the ask needs

| They ask | Phases |
| --- | --- |
| "What themes do I have?" | Discover |
| "What's the real problem?", "What should I focus on?", "I'm stuck" | Discover + Define |
| "What are my options?" | Develop |
| "What should I do?" | Develop + Deliver |
| "Synthesize this", "What does it all mean?" | All four |

- **Discover:** 3–5 themes, each grounded in items you quote or paraphrase; the tensions
  between items; what is missing.
- **Define:** one sentence, "The real challenge is…", and the 2–3 constraints behind it.
- **Develop:** 3–5 distinct directions, each tied to board content; one contrarian if the
  board supports it.
- **Deliver:** rank the top 2–3 with their key risk, and make a clear recommendation.

On a very large board, do Discover + Define and offer the rest. When they ask for outside
inspiration, `web_search` first and tie each outside signal back to a board item, with its
source.

## Where the answer goes

- **By default, in chat:** prose, length matched to the ask, with your one recommendation.
  Leave the board alone.
- **When they ask to put it on the board:** one `change_board` call with one `document`
  (title `Synthesis — <date>`, Markdown body: `##` per phase, quotes from the items, a `ref`)
  and a `show` of that ref. No `x, y`; A6 finds open space. Never delete or rewrite their items.

Say concretely what you found and, if you placed it, where it is. Use "note", "document",
"image", not "shape".
