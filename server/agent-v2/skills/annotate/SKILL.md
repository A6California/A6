---
name: annotate
description: "Mark up text, notes, documents, or images with editorial visual annotations: inline multi-color highlights and underlines, quiet margin callout notes, and straight 1px leader lines pointing to exact phrases or image details. Use when the person asks to annotate, mark up, red-pen, close-read, highlight with margin notes, add marginalia, or add visual callouts to text or an image."
---

```tools
[
  {
    "type": "function",
    "function": {
      "name": "find_text_anchors",
      "description": "Measure exact page-space coordinates and ready-to-use typographic anchors (wordAnchors: { left, right, lastLineRight, top, bottom } with editorial breathing room, plus box-edge leftAnchor/rightAnchor and connectedArrows already attached to the item) for all phrases in one call. Pass ALL phrases together before calling change_board.",
      "parameters": {
        "type": "object",
        "properties": {
          "shapeId": { "type": "string", "description": "ID of the text, note, card, or document item." },
          "phrases": {
            "type": "array",
            "description": "Exact phrases to locate (strings or { phrase, occurrence } objects, max 20).",
            "items": {
              "oneOf": [
                { "type": "string" },
                {
                  "type": "object",
                  "properties": {
                    "phrase": { "type": "string" },
                    "occurrence": { "type": "number" }
                  },
                  "required": ["phrase"]
                }
              ]
            }
          }
        },
        "required": ["shapeId", "phrases"]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "find_image_visual_anchors",
      "description": "Locate named regions, UI elements, text, or objects inside an image on the canvas, returning imageBounds, page-space rect, and ready-to-use sticky interior boxAnchors ({ center, left, right, top, bottom }) for change_board connect.",
      "parameters": {
        "type": "object",
        "properties": {
          "shapeId": { "type": "string", "description": "Image shape ID from the scene graph." },
          "targets": {
            "type": "array",
            "items": { "type": "string" },
            "description": "Specific details or regions to locate inside the image."
          },
          "kind": {
            "type": "string",
            "enum": ["text", "object", "map-location", "body-part", "any"],
            "default": "any"
          },
          "question": { "type": "string", "description": "Optional extra locating hint." }
        },
        "required": ["shapeId", "targets"]
      }
    }
  }
]
```

# Visual annotation (text and images)

Visual annotation leaves quiet, scannable marks **on and around** the artifact instead of writing a wall of prose in chat. Every mark stays editable and undoable as one step.

**Round budget:** finish a full annotation pass in **3–5 tool rounds** (well under the round cap). Call `observe_canvas` once (if needed), call `find_text_anchors` **once** with all phrases, apply all marks/notes/leaders in **one** `change_board` call, inspect the returned picture, and **stop and answer immediately** if the result is clean and legible. Never burn rounds micro-nudging coordinates by 10px or calling `find_text_anchors` repeatedly — allow **at most one** small polish `change_board` call only for a real defect (overlapping notes, crossing text, or wrong highlight color).

## Annotating text, notes, and documents

1. **Read once.** Use `observe_canvas` on the target item so you work from the exact wording (skip if its full wording and `id` are already in the turn context).
2. **Choose 2 to 5 high-signal marks.** Be selective — never highlight more than ~25% of a passage.
   - Assign **one visual role per mark**:
     - `highlight` (`yellow` default, or `blue`, `pink`, `green`, `orange`, `purple`, `gray`, `black`, or any hex — dark highlights automatically reverse text ink to white): primary claims, evidence, or tensions. Stick to 1–2 highlight colors unless the person asked for a multi-color key.
     - `underline`: secondary emphasis, framing phrases, or open assumptions that shouldn't compete visually with highlights.
   - Do not rewrite the author's words unless they asked you to edit the copy.
3. **Measure ALL phrase positions in ONE call.** Call `find_text_anchors({ shapeId, phrases })` **at most once** per turn with every phrase you plan to call out in a single array. It returns `shapeBounds`, each phrase's `rect`, typographic `wordAnchors` (`left`, `right`, `lastLineRight`, `top`, `bottom`), box-edge `leftAnchor` / `rightAnchor` (already carrying `gap: 10`), and `connectedArrows` (every arrow already attached to `shapeId`, with its `id`, `from`, `to`, `fromAnchor`, `toAnchor`).
   - When retargeting existing arrows, use the IDs from `connectedArrows` and send `{ op: "update", id: "<arrowId>", fromAnchor, toAnchor }` in `change_board` — do not spend extra `observe_canvas` rounds hunting for arrow IDs or delete and recreate them.
4. **Apply marks, marginalia, and leaders in ONE `change_board` call** (one undo step — do not stage sticky notes first and move them later):
   - **Inline marks:** one `update` on the source `id` using `marks: [{ text, style: "highlight" | "underline" | "bold", color?, occurrence? }]`. If the text already carries older highlights you are replacing or re-coloring, also pass `clearMarks: "highlight"` on that same `update` so no stray punctuation or conjunctions remain in the old color.
   - **Marginalia callouts — plain canvas text preferred:** always pass **`type: "text"` explicitly** on every margin callout (`op: "create", type: "text", ...`) — omitting `type` falls back to a sticky note! Style with `fontSize: 11` or `12`, muted `#3f3f46` or a dark readable text tint matching its highlight group, `w: 185`–`210`. **Only** use `type: "note"` when the person explicitly asks for boxed notes/cards, and then always pick **soft, light fills** (`#f8fafc`, `#fef9c3`, `#eff6ff`, `#f0fdf4`, `#fff1f2`, `#f5f3ff`) with **`shadow: false`** — never dark muddy sticky fills or drop shadows.
     - **Always pass explicit `x`, `y`, `w`, and `textAlign`** so callouts land with a clean 72px gutter on the first shot:
       - **Left margin:** `x = shapeBounds.x - w - 72`, `y = anchor.rect.y - 2`, `textAlign: "right"` (right-aligning left-margin notes forms a crisp vertical margin facing the paragraph).
       - **Right margin:** `x = shapeBounds.x + shapeBounds.w + 72`, `y = anchor.rect.y - 2`, `textAlign: "left"` (left-aligning right-margin notes forms a crisp vertical margin facing the paragraph).
     - Keep each note to **1–2 short lines** (a crisp label + why, never a paragraph).
     - **Prevent collisions:** alternate left and right margins when targets sit on nearby lines, and ensure callouts on the same side have at least **64px** between their `y` tops.
   - **Straight pointers with editorial breathing room on BOTH ends** (connectors imply direction without touching or crowding letters):
     - **Prefer straight lines (`routing: "straight"`):** straight 1px leaders (`strokeWidth: 1`, `dash: "dashed"` or `"solid"`, `arrowheadEnd: "arrow"` or `"none"`, `color: "#52525b"` or a matching muted tint) are cleaner and easier to read when pointing than curved arcs. Only use `routing: "curved"` when an obstacle forces an arc or the person asks for curved arrows.
     - **Note end (`fromAnchor`):** always leave **14px of breathing room** off the note's alignment edge facing the target so the line never touches or crosses the note text:
       - Left-margin note (`textAlign: "right"`) → `fromAnchor: { side: "e", t: 0.5, gap: 14 }`
       - Right-margin note (`textAlign: "left"`) → `fromAnchor: { side: "w", t: 0.5, gap: 14 }`
       - Note placed below a target → `fromAnchor: { side: "n", t: 0.5, gap: 10 }`
       - **When moving or rebalancing an existing callout to the opposite margin**, always update **both** its `textAlign` **and** its arrow's `fromAnchor.side` (`"e"` on the left margin, `"w"` on the right margin) in the same `change_board` batch — leaving the old `fromAnchor.side` makes the leader exit the far edge and cut across the note.
     - **Target end (`toAnchor`):**
       - **Single word or short focal phrase** (or any phrase with clear space to its margin/top/bottom): use `anchor.wordAnchors` directly (already offset ~12px to the sides and ~5–6px above/below the word so the pointer hugs the word without touching letters):
         - Callout on the **left** → `toAnchor: anchor.wordAnchors.left`
         - Callout on the **right** → `toAnchor: anchor.wordAnchors.right` or `anchor.wordAnchors.lastLineRight`
         - Callout **below** / **above** → `toAnchor: anchor.wordAnchors.bottom` / `anchor.wordAnchors.top`
       - **Full sentence or multi-line clause** where routing inward would cut across intervening words: use `anchor.leftAnchor` (from left margin) or `anchor.rightAnchor` (from right margin), which already align cleanly to the line with `gap: 10` breathing room.
5. **Look once, then answer immediately.** Inspect the live board picture returned with `change_board` (no extra `glance` call needed). Only send **one** small follow-up `change_board` call if there is a genuine visual defect (overlap, leader crossing words, wrong color). Do not micro-tweak spacing or coordinates once it is clean. Reply immediately in **1–2 concise sentences of prose** (don't repeat the entire margin breakdown as a long bullet list in chat).

## Annotating images and screenshots

1. **See the image once.** Call `glance` on the image's ID so you read its real details.
2. **Locate all targets in ONE call.** Call `find_image_visual_anchors({ shapeId, targets })` with all 2–5 details you want to call out. It returns `imageBounds` plus each target's exact `rect` and ready-to-use `boxAnchors` (`center`, `left`, `right`, `top`, `bottom`) as sticky `{ rx, ry }` anchors — **pass them directly as `toAnchor` without manual math**. When `anchor.sampledColor` is returned, use that exact hex to match colors verbatim.
3. **Choose margin callouts vs direct on-image labels:**
   - **Margin callouts (default for UI critiques, color breakdowns, and detailed notes):** place short `type: "text"` callouts (`fontSize: 11`–`12`, `w: 185`–`210`; only use `type: "note"` with light fills and `shadow: false` if the person asks for boxes) in the **left, right, or bottom margins** outside `imageBounds` (72px gutter):
     - Left margin: `x = imageBounds.x - w - 72`, `textAlign: "right"`, `fromAnchor: { side: "e", t: 0.5, gap: 14 }`
     - Right margin: `x = imageBounds.x + imageBounds.w + 72`, `textAlign: "left"`, `fromAnchor: { side: "w", t: 0.5, gap: 14 }`
     - Point inward with **straight 1px leaders** (`routing: "straight"`, `dash: "dashed"`, `arrowheadEnd: "arrow"` or `"dot"`, `strokeWidth: 1`): use `toAnchor: anchor.boxAnchors.center` for a color swatch/card, or `anchor.boxAnchors.right` / `.left` / `.top` / `.bottom` (facing the callout) for a specific button or label so the arrowhead doesn't cover text.
   - **Direct on-image labels/pills** (when the person asks to put name tags, pills, badges, or markers *on* or *above* people/objects inside a photo): always pass **`type: "pill"`** (or `"text"` / `"ellipse"`) AND **`overlay: true`** with exact `x = Math.round(anchor.rect.x + anchor.rect.w / 2 - w / 2)` and `y = Math.round(anchor.rect.y - h - 10)` (or centered inside the target when asked). Passing `overlay: true` keeps labels right on the photo without pushing them aside or moving the camera.
4. **Verify once** from the returned board picture, fix any overlap in at most one follow-up call, and reply concisely.

## Personal annotation keys

If the person describes a recurring color key or critique style ("every time I paste a paper, mark claims yellow, gaps pink, and assumptions underlined"), apply it now and briefly offer to save it as a reusable custom skill.
