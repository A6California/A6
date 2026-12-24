---
name: read-style
description: "Learn a visual style from reference images so it can be reused: palette, type pairing, grid, spacing, hierarchy, line character, recurring motifs, diagram language and an illustration brief. Use when the person shares inspiration and says 'learn this style', 'read this style', 'save this look', 'in the style of these', asks which styles are saved, or points at a reference and says 'make the same', 'recreate this', 'make one like this'."
---

```tools
[
  {
    "type": "function",
    "function": {
      "name": "read_style",
      "description": "Learn a reusable visual style from reference images on the canvas: palette, type pairing, grid, spacing, hierarchy, line character, recurring motifs, diagram language and an illustration brief. Pass every image of the same style together (up to 8) so the card captures what repeats, not one page's content. Saves the style to the vault and returns its id and a short description.",
      "parameters": {
        "type": "object",
        "properties": {
          "shapeIds": {
            "type": "array",
            "items": { "type": "string" },
            "description": "Image shape ids from the scene graph that share one style (1-8)."
          },
          "name": {
            "type": "string",
            "description": "Optional short style name in the person's words, e.g. \"Quiet editorial\"."
          }
        },
        "required": ["shapeIds"]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "list_styles",
      "description": "List the visual styles saved in this vault, with a one-line description of each.",
      "parameters": { "type": "object", "properties": {} }
    }
  }
]
```

# Read style

A style is something you can see and name: how type is paired, how colour is
used, how the page is gridded and spaced, what repeats on every page. Reading a
style turns references into a **style card** saved in the vault at
`styles/{id}.json`. The person can open and edit that file; it is theirs.

If `read_style` is not in your tools, say in one line that reading a style is not available in this Em yet. Do not write a style description in its place.

## How to read one

1. Find the reference images on the board. If the person selected some, use those.
2. Group them by style. Images that clearly share one system go into **one**
   `read_style` call (up to 8). More examples give a more confident card.
   Different styles get separate calls.
3. Name it in the person's words when they gave one; otherwise let A6 name it.
4. After it saves, say back in two or three plain sentences what you saw: the
   type pairing, the palette, the grid and the recurring parts. Mention anything
   listed under `guessed`, so the person knows what to check.

## "Make the same as this"

When the person points at one picture (a poster, a page, a slide) and asks for the
same thing, that is a two-step job, done in this turn without asking:

1. `read_style` on that picture.
2. Load **compose-layout** and draw it with `composeStyledPages`, using the
   `suggestedFormat` that `read_style` returns (a tall poster stays a poster).
   Keep the reference's **structure** as well as its style: a title, a rule and ten
   numbered points in four columns become `title`, `rule` and one `grid` block with
   ten items, on one page. Use the reference's own words unless the person gave new
   content.

Never answer with a written document or a description of the poster, and never
place the page shape by shape.

## Rules

- Read the **system**, not the content. The card describes how pages look, never
  what a particular page says. Do not copy brand names or wordmarks into it.
- One reference is fine but gives a medium-confidence card. Say so, and invite
  more examples when the person wants it tighter.
- Do not re-read a style that is already saved unless the person adds references
  or asks. Use `list_styles` to check.
- Reading a style draws nothing. Do not lay anything out unless the person also
  asked for a page ("make the same" counts); then load **compose-layout** next.
- Do not expose ids, hex lists or the raw card unless asked.
