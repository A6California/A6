---
name: compose-layout
description: "Lay content out as a designed page, page series or 2–3 layout options (poster, postcard, slide, one-pager, brief) in A6's editorial default or a saved style. Use for 'lay this out', 'make a poster of this', 'in this style', 'layout options'. Not for pasted Mermaid, a timeline, 2×2 or journey."
tools: execute_canvas_program
---

# Compose layout

You choose the structure, the order, the one emphasis and the words. A6 resolves every size,
gap and position. Never place page shapes one by one and never compute coordinates.

## Not this skill

- **Mermaid code they give**, or "a Mermaid diagram": one `change_board` create with
  `type: "mermaid"` and their `source`. Not a page, a `diagram` block or shapes.
- **A timeline, 2×2 / matrix, journey map or phone screens**: one `change_board` change
  `{ op: "compose", recipe, inputs }` (its description lists the inputs). To change it, compose
  again with `replace: "<board name or id>"` and only the inputs that change.
- Steps joined by arrows go to `mind-maps` or `connectors`; loose material to sort goes to
  `staging-tray`; a data chart or bespoke infographic goes to `svg-graphics`.

## One route per ask

| They want | `execute_canvas_program` step |
| --- | --- |
| A designed page or series: poster, postcard, slide, one-pager, brief, "in this style", "make one like this" | `composeStyledPages` |
| A specific arrangement (tiles in a grid, a numeral column beside a list, a split page), layout options, or a layout they will keep editing | `composeLayout` |

"Poster" means the `poster` format. Ask one sharp question only when you cannot tell which
route fits.

**Style order.** The look they ask for this turn wins, then a saved style card or the board's
own look, then A6's built-in `a6-editorial` default: warm paper `#FDFCFB`, ink-to-stone
neutrals, one Brick accent `#B4361C`, Georgia display with Inter headings, borderless grouping.
Leave `styleId` out to get the only saved style, or `a6-editorial` when none is saved; an
unknown id answers with the saved ids. If they shared references that are not read yet, load
`read-style` first.

## `composeStyledPages`

1. **Format.** `postcard` (4:5), `poster`, `slide` (16:9), `square`, `story` (9:16). Leave it
   out to use the style's own page shape.
2. **Pages.** One idea per page; a series reads 1/N to N/N, so split long content instead of
   cramming. Pages share one type size, so keep their copy similar in length, and give each page
   one visual block (columns, grid, diagram or image).
3. **Blocks, top to bottom.** `eyebrow`, `title`, `lede`, `emphasis`, `rule`,
   `list {label, items}`, `inline {label, text}`,
   `columns {columns: [{icon, heading, subhead, items}]}` for 2–5 parallel ideas,
   `grid {columns?, numberStyle?, items: [{heading, text}]}` for up to 16 numbered points
   (`numberStyle` copies the reference's numerals, e.g. `"01 /"`),
   `diagram {mermaid, kind, caption}`, `image {src, caption}` for a photo, `spacer`.
4. **Icons** are lucide ids, a different one per column, from: lightbulb, heart, star, flag,
   check, circle-alert, message-circle, users, user, target, clock, calendar, file-text, image,
   link, bookmark, book, folder, search, settings, sparkles, palette, pencil, camera, play, home,
   globe, zap, lock, tag, map-pin, rocket, brain.
5. **Illustrations.** When the style draws pictures, add `image {subject, caption?, size?,
   beside?, align?}` with only the subject ("a kiln with a small flame"); A6 draws it in the
   style's hand. `size: "spot"` (default) or `"wide"`; `beside` sets a short text next to a spot.
   One spot per page is usually enough.
6. **Diagrams.** A Mermaid flowchart of parts and links only (no `style` or `classDef`; the
   style owns colour). Labels 1–4 words, `<br>` for a second line, `:::focus` on the one focal
   node, about eight nodes per page. `kind`: `flow` (sequence; an edge back draws a loop),
   `tree`, `cycle`, `hub`, `pyramid` (first node on top), `steps` (first node lowest),
   `timeline`, `layers`, `comparison` (one `subgraph` per column), `spectrum` (first and last
   are the poles), `tension` (`a <--> b`, then the fulcrum node).

Pass `footer` / `tagline` when the content has a name. Draw the whole set in one call:

```json
{
  "goal": "Kiln notes as a postcard series",
  "program": {
    "version": 1,
    "steps": [{
      "op": "composeStyledPages",
      "styleId": "a6-editorial",
      "format": "postcard",
      "footer": "Kiln Notes",
      "pages": [
        { "blocks": [
          { "type": "title", "text": "Study the Firing" },
          { "type": "columns", "columns": [
            { "icon": "search", "heading": "Patterns", "items": ["Cone packs", "Hot spots"] },
            { "icon": "clock", "heading": "Schedule", "items": ["Ramp rates", "Holds"] }
          ] },
          { "type": "image", "subject": "a kiln with a small flame", "beside": "Every firing leaves clues." }
        ] },
        { "blocks": [
          { "type": "title", "text": "Catch the Crack" },
          { "type": "diagram", "kind": "flow", "mermaid": "flowchart LR\n  a[Fast cool] --> b[Stress] --> c[Dunt]\n  c -- next firing --> a" }
        ] }
      ]
    }]
  }
}
```

## `composeLayout`

The page is nested boxes that stay laid out on the canvas while the person edits. Boxes:
`stack` (top to bottom), `row`, `grid` (equal `columns`), `multiples` (a set from one template,
kept equal and aligned). Leaves: `text` with a `role` (title, subtitle, heading, body, label,
numeral, caption, emphasis), `rule`, `shape` (rectangle or circle, `aspect`, `fill`). Any box
takes `span`, `grow`, `gap` / `padding` (none, xs, s, m, l, xl, page), `align`, `justify`,
`fill` (paper, ink, muted, surface, accent or hex). Start from the saved style's `structure`
(`read_style` returns it). For options, give two or three genuinely different arrangements of
the same content, each with a short name; one `layout` instead of `options` draws one page.

```json
{
  "goal": "Two layout options for the principles poster",
  "program": {
    "version": 1,
    "steps": [{
      "op": "composeLayout",
      "styleId": "a6-editorial",
      "format": "poster",
      "options": [
        { "name": "Four across", "layout": { "type": "stack", "gap": "l", "children": [
          { "type": "text", "role": "title", "text": "Ten Rules for Good Things" },
          { "type": "rule" },
          { "type": "grid", "columns": 4, "gap": "m", "children": [
            { "type": "stack", "gap": "xs", "children": [
              { "type": "text", "role": "numeral", "text": "01 /" },
              { "type": "text", "role": "heading", "text": "Fresh" },
              { "type": "text", "role": "body", "text": "New tools open new ways to solve old problems." }
            ] }
          ] }
        ] } },
        { "name": "Title left", "layout": { "type": "row", "gap": "l", "children": [
          { "type": "text", "role": "title", "text": "Ten Rules for Good Things" },
          { "type": "stack", "gap": "xs", "children": [
            { "type": "text", "role": "numeral", "text": "01 /" },
            { "type": "text", "role": "heading", "text": "Fresh" }
          ] }
        ] } }
      ]
    }]
  }
}
```

The build returns `names` (each box's `name`, else its first line). Change words or colour with
one `change_board` `update` per part by id. To add, move or rework parts, run `composeLayout`
again with `replace: "<page name or id>"`: it redraws in place and unchanged parts keep their
ids. A hand-made item would not join the page's layout.

## Fixed templates

When they ask for one by name, or a page on the board was built from one, use `applyTemplate`
(`applyTemplateSeries` for 2–12 pages) with a `content` map. Revise with `replaceFrameId` and
the same `templateId`. Rich slots take compact HTML; leave optional slots out rather than
inventing filler.

- `briefing-poster`: `title`, `thesis`, `insight1`, `insight2` required; `kicker`,
  `subtitle`, `insight3`, `insight4`, `callout`, `nextStep` optional.
- `magazine-3col`: `title`, `body`, `headline` required; `footnotes`, `hero {src}`,
  `heroOverlay`, `aside`, `quote`, `footer` optional.
- `editorial-2col`: `title`, `leftColumn`, `rightColumn` required; `deck`, `footer` optional.

## Check, revise, say

- Use the person's own words and facts; never invent copy to fill space.
- Before you say done, check the answer against the ask: `styleCheck` findings per page,
  `layoutIntegrity`, fit `recommendations`, and the picture of the edit when one comes back.
  Never call a set clean while a check reports an error.
- When `recovery.action` is `revise_layout`, fix the content, never single shapes: shorten a
  title, cut items, split a crowded page, fill an empty one, change a repeated icon. Run the
  same step again with every page and `replace` (the frame ids from `recovery`), so the new set
  takes the old one's place in one undo step. Stop at `stop_and_report` and say what still
  looks off.
- Revise in place. A second page beside the first only when they ask for a comparison.
- Confirm in one plain line what landed and where. No ids, coordinates or program in chat.
