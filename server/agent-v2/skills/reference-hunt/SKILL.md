---
name: reference-hunt
tools: reference_hunt
description: "Hunt references for a mood board. Search a brief, open only real results, keep a short range, and ask which way to go next. Use when they want examples, inspiration, or a board of references and have not named the URLs."
---

# Reference hunt

Use this when the person wants references, a mood board, or "show me examples" and has not handed you the URLs. If they named URLs, use `capture_page` instead.

## If `reference_hunt` is not in your tools

It needs Capture pages on in Settings → Em. Without it, hunt by hand: one `web_search` from their brief, keep 3 to 8 real result URLs, say that short list in one line, then `capture_page` them (load **capture-page**). Then ask the same question below and wait.

## Pick the frame

A designer captures the same thing from every source, so the board reads as one set. Choose the frame from their words and pass it as `frame`:

- "homepages", "sites", "landing pages": `window`, the first screen of each site.
- "whole page", "long scroll", "top to bottom": `full-page`, each page as one tall strip.
- "pricing", "footer", "hero", "navigation": `section`, with that word as `section`.
- "product shots", "photos", "images": `image`, the main image on each page.
- "logos", "crests", "icons", "emblems", "symbols", "marks", "badges": `image` too. Small marks are kept whole.

No frame word? Leave it out; the tool takes the main subject of each page.

The tool checks every picture. A page that is blank, a password or bot page, lacks the frame, or repeats another keeper is swapped for a near miss that has it, and each picture is cut to the same shape. The summary names the swaps and any keeper still off frame. Say those in one line and offer a next step.

## How to hunt

Call `reference_hunt` with the brief and two to four search queries written from their words. Do not pass URLs. The tool rejects a query that contains one.

- **`count` (1–9, default 5):** set this when they ask for a specific board size (such as a 3×3 grid of 9 items).
- **`place: false`:** search, capture, check frames, and return `keepers`, `nearMisses`, `failed`, and `unopened` candidates (with `asset` hrefs and `imageUrl`) **without** dropping a staging tray yet. Use this when building a bespoke board with custom captions, descriptions, and links, or when you want to inspect and top up missed slots via `capture_page` (`maxImages: 1, place: false`) before placing the final grid.

The tool searches, then opens only pages the search returned, plus links it read on those pages. It casts wider than it keeps: about 15 to 25 candidates, at most 4 searches, 8–12 pages, and about 3 minutes. It drops near-duplicates. It keeps a range — safe fits, one stretch, one surprise — places the keepers as one grid in that frame (when `place` is true), and puts a smaller Near misses row under them. Each picture is captioned with its site and what it shows; each keeper in the result carries one line on why it is there, plus `failed` (any blocked/timeout URLs with reasons — never retry a `blocked` URL) and `unopened` (extra scored search URLs you can open next).

Read those lines back. Do not invent a reason the tool did not return. Do not invent a URL. A picture you generate is not a reference, and it is not a capture.

If the result says the field was thin, say so or follow up on `unopened` / reworded queries. Do not fill the gap with guesses.

## Discovery tray vs. bespoke board

- **Open discovery ("show me references", "find examples"):** keep `place: true` (default). After the tray is on the board, ask in their words, once:

  > More like these, or less like that?

  Stop. Do not start another round until they answer. On the next round, pass what they said as `direction`. Pass `prefer` and `avoid` only as URLs from the previous result. The tool ignores a URL this round did not find again.
- **Explicit curated / multi-item board (e.g. a 3×3 grid with descriptions and exact product-page links):** use `count: 9, place: false` (or `web_search` + `capture_page` with `target: "assets", maxImages: 1, focus, place: false`), inspect the returned assets, replace any `failed` slots from `unopened` or a fresh search, and place the finished grid once with clickable source links.
