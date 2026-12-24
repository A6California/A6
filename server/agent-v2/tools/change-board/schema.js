/**
 * Tool schema definition for change_board.
 * Kept verbatim from changeBoard.js so model-facing contracts never drift.
 */

import { LAYOUT_RECIPE_IDS, RECIPE_INPUTS_HELP } from '../../layout/recipes/index.js'
import { ALIGNS, ARROWHEADS, DASHES, OPS, ROUTINGS, SHOW_HOW } from './constants.js'

export const schema = {
  type: 'function',
  function: {
    name: 'change_board',
    description: `Change the open board. Pass every change for this step in one call: they apply together as one undo step, in order. The person is not asked first, so do what they asked and no more. The one exception: removing 3 or more of their items shows them an Apply card.
Each change has an "op":
- create: a new item. type "note" (square sticky, one short thought), "card" (wider, headings, lists and - [ ] to-dos in Markdown), "text", "document" (title + text; write the body in Markdown, A6 turns it into headings, lists and bold), "frame" (label; pass label "" to hide the name; optional autoLayout for live auto-layout: "column" | "row" | "grid" | "multiples" or { mode: "stack"|"grid"|"multiples", direction?: "column"|"row", columns?, gap?, rowGap?, columnGap?, padding?, align?: "start"|"center"|"end"|"stretch" (default "stretch"), justify?: "start"|"center"|"end"|"space-between", hug?: true|false, minHeight? }; nested layout frames default to transparent background and hidden label), "image" (src: a URL), "mermaid" (source: Mermaid code; A6 draws it as one diagram. When the person gives Mermaid code or asks for a Mermaid diagram, make one "mermaid" item with that code; do not rebuild it from shapes and arrows), "svg" (source: complete <svg viewBox="…">…</svg> markup; A6 renders it as crisp scalable vector graphics, for a custom diagram, model, chart, mark or icon), or a shape ("rectangle", "ellipse", "diamond", "pill", "squircle", "icon" with icon…, with optional label). Give text. Leave x and y out and A6 places the new items together in free space, or give "beside": an item id and A6 puts them next to that item without covering anything, or give "into": a frame's id or ref and A6 puts them inside it (in a layout frame, in the exact order listed or at 0-based "index"; optional layoutItem: { grow?, span?, align?, aspect?, ignore? }). Give x and y only when the exact place matters. Give "ref" (any short name) to use the new item later in the same call, as an id: create a frame with a ref, then nested frames and items with "into" that ref.
- compose: a whole board A6 already knows how to lay out: a timeline (a trip by day, a plan, a roadmap), a 2×2 or matrix, phone screens (a login flow, a wireframe) or a journey map. Give recipe and inputs, the content in words; A6 picks every size, gap, colour and position, finds free space (or give x and y), and keeps it live. Do not draw these from shapes. ${RECIPE_INPUTS_HELP} Optional style: { emphasis, palette, font: "rule"|"sans"|"serif", fills: { surface, paper, ink, white, rule }, density: "airy"|"normal"|"compact", type: { step: px } } for what the person asked or prefers; it beats a saved style. The answer's names give every part ("Day 3", "Log in button") for follow-up edits. To change the board, compose again with replace: its name or id and only the inputs that change: they merge over the stored ones, a list you change (steps, items, screens) goes in whole, the person's style stays, and parts keep their ids. Give ref to connect or show it later in this call.
- duplicate: ids of items already on the board to copy whole, any kind: a photo or picture (its own image, no src needed), note, card, document, shape, diagram, or a frame or group with what it holds. A6 puts the copies next to the first original; give "beside" (an item id) and optional side, "into" a frame, or x and y to place them as on create. Give "ref" when copying one item to use the copy later in the same call. To copy a picture, use this, not create with a src.
- update: change existing items. id or ids, then any of: text, title, label ("" hides a frame's label), x, y, w, h, autoLayout (on a frame: enable/merge auto-layout or "none"/null to turn it off), layoutItem (on a child in a layout frame: { grow, span, align, aspect, ignore } or null to clear; to reorder a child, use move with into + 0-based index), and the look words color (fill; "transparent"/"none" clears a frame fill; on a mind-map node its colour), textColor, fontSize, fontWeight, fontFamily, fontStyle, textAlign, verticalAlign, stroke (outline), strokeWidth, opacity, dash, shadow (true/false), rotation, geo (a shape's kind), icon, borderRadius. A document's text is its whole new body, in Markdown; to change only some words, give search and replace instead. To add to the end of an item's text, give append (only the new part). To mark words inline, give bold, highlight, or underline (string or array, optional markColor: "yellow" | "blue" | "pink" | "green" | "orange" | "purple" | "gray" or hex), or marks: [{ text, style: "highlight" | "underline" | "bold", color?, occurrence? }] to apply mixed colors/styles in one step. On a Mermaid diagram or SVG graphic, source is its new code. The same patch goes to every id; for different text per item use one update each. A look word the item cannot show comes back as not applied.
- move: ids with side ("below" | "right" | "left" | "above") and optional anchor/beside (an item id) so A6 lands them cleanly in free space without covering other items; or x,y (the items' top-left goes there) or dx,dy. Works on every object (notes, cards, documents, images, frames with their contents, groups with their items, diagrams, shapes, and mind-maps — moving any mind-map node moves the whole map, and moving any item in a group moves the whole group). Or ids with "into": a frame (including nesting frames inside frames), and A6 moves them inside it in the order listed (optional 0-based "index" and "layoutItem"); "into": "board" takes them out of their frame.
- arrange: ids in reading order, layout "grid" | "row" | "column", optional columns and gap. A6 computes the positions from the real sizes: use this to tidy, never hand-computed coordinates. Optional x,y moves the group first. A row lines up tops and a column lines up left edges; give align ("middle" or "bottom" for a row, "center" or "right" for a column) to line them up another way.
- distribute: 3 or more ids and axis "horizontal" | "vertical": even spacing between them, optional gap.
- align: 2 or more ids and align "left" | "center" | "right" | "top" | "middle" | "bottom". Lines up that edge or centre of every item and changes nothing else: left, center and right move items sideways (a column), top, middle and bottom move them up or down (a row).
- connect: an arrow from one item to another (ids or refs), optional label. Optional routing "curved" (the default), "elbow" (right-angle bends, for flowcharts and org charts) or "straight"; dash "solid" | "dashed" | "dotted"; arrowheadStart and arrowheadEnd ("arrow", "none", "dot", "bar", "triangle", "diamond"; the default is an arrow at the end only). Optional fromAnchor / toAnchor pin an end to an exact edge spot ({ side: "w"|"e"|"n"|"s", t: 0..1, level?: true }) or an interior spot ({ rx: 0..1, ry: 0..1 }) for marginalia callouts and image pointers. An update on an arrow's id takes the same words.
- group: 2 or more ids (or refs from earlier in this call) to keep together as one group, optional label (a short name) and ref (to move or show the new group later in this call). A mind-map node brings its whole map, an item already in a group brings that group, and arrows between grouped items come along. The group then moves as one; its id comes back with the new items.
- ungroup: ids of groups (or of items inside one) to take apart. The items stay where they are, loose again.
- delete: ids to remove. Removing 3 or more items automatically pauses and shows the person an Apply approval card before anything is deleted; call delete directly when they ask to remove items instead of asking twice in chat.
- show: ids to show the person, after the changes. how "zoom" (the default: the view moves gently to them, keeping the person's zoom when they fit), "fit" (the view zooms to fill with them: only when the person asks to zoom in on them), "highlight" (a brief blue outline around them as a group, with an optional short label naming your read of it) or "select". Changes nothing on the board, so use it freely: when your reply is about particular items (a group you see, the notes you mean, what you would change), highlight them in the same turn so the person sees what you mean. New items you make come into view on their own.
The answer lists what landed, with the ids of new items. If any change is wrong (an id not on the board, a missing field), nothing is applied and the answer names every such change by number, so fix those and send the whole list again.`,
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'A few words for the undo label, e.g. "Tidy notes into a grid".' },
        board: { type: 'string', description: 'The id of another board to change in place of the open one, as canvas_bash names it (home, daily-YYYY-MM-DD, project-<name>). Only for a board that is not open: you can add items and change items there, not delete them. A diagram made there is drawn when that board is next opened. The person is shown an Apply card naming that board before anything is written, unless they set that board to never ask. Nothing there can be undone. Leave out for the open board.' },
        changes: {
          type: 'array',
          // No maxItems: Gemini cannot build a constrained decoder for a capped list of
          // this item (tool_choice=required fails with "too many states"). compileChanges
          // enforces MAX_CHANGES and tells the model to split the work.
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: OPS },
              recipe: { type: 'string', enum: [...LAYOUT_RECIPE_IDS], description: 'compose only.' },
              inputs: { type: 'object', description: 'compose: the recipe\'s content, in words.' },
              style: { type: 'object', description: 'compose: the person\'s look for the board.' },
              type: { type: 'string', description: 'create only.' },
              ref: { type: 'string', description: 'create, duplicate or group: a name for the new item, copy or group, usable as an id later in this call.' },
              beside: { type: 'string', description: 'create, duplicate or move: an item id to place/move next to; A6 picks a free spot.' },
              anchor: { type: 'string', description: 'move or create: an item id to place relative to (same as beside).' },
              side: { type: 'string', enum: ['right', 'below', 'left', 'above'], description: 'move or create: preferred side relative to anchor/beside or the current view.' },
              id: { type: 'string' },
              ids: { type: 'array', items: { type: 'string' } },
              text: { type: 'string' },
              title: { type: 'string' },
              color: { type: 'string', description: 'The fill: a colour name, hex, or "emphasis".' },
              textColor: { type: 'string' },
              fontSize: { type: 'number' },
              fontWeight: { type: ['string', 'number'], description: 'normal | bold, or 100-900.' },
              fontFamily: { type: 'string' },
              fontStyle: { type: 'string', enum: ['normal', 'italic'] },
              textAlign: { type: 'string', enum: ['left', 'center', 'right'] },
              verticalAlign: { type: 'string', enum: ['top', 'middle', 'bottom'] },
              stroke: { type: 'string', description: 'Outline colour of a shape or frame.' },
              strokeWidth: { type: 'number' },
              opacity: { type: 'number', description: '0 to 1.' },
              shadow: { type: 'boolean' },
              rotation: { type: 'number', description: 'Degrees.' },
              geo: { type: 'string', description: 'A shape\'s kind: rectangle, ellipse, diamond, pill, squircle, icon…' },
              icon: { type: 'string', description: 'Icon name for an icon shape, e.g. "lightbulb".' },
              borderRadius: { type: 'number' },
              src: { type: 'string', description: 'create image: the picture\'s URL. To copy a picture already on the board, use duplicate instead.' },
              source: { type: 'string', description: 'create or update mermaid or svg: the Mermaid code, or the complete <svg viewBox="…">…</svg> markup.' },
              search: { type: 'string', description: 'update: words to find in the item\'s text (every match).' },
              replace: { type: 'string', description: 'update with search: what goes in their place. compose: the name or id of the board to redo.' },
              append: { type: 'string', description: 'update: text to add at the end, only the new part.' },
              bold: { type: ['string', 'array'], items: { type: 'string' }, description: 'update: words to make bold, every match.' },
              highlight: { type: ['string', 'array'], items: { type: 'string' }, description: 'update: words to highlight, every match.' },
              underline: { type: ['string', 'array'], items: { type: 'string' }, description: 'update: words to underline, every match.' },
              markColor: { type: 'string', description: 'update with bold, highlight, or underline: colour name ("yellow", "blue", "pink", "green", "orange", "purple", "gray") or hex.' },
              marks: {
                type: 'array',
                description: 'update: multiple inline marks with individual styles/colors in one step.',
                items: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Exact phrase to mark.' },
                    style: { type: 'string', enum: ['highlight', 'underline', 'bold'], description: 'Inline mark kind (default: highlight).' },
                    color: { type: 'string', description: 'Optional color name or hex.' },
                    occurrence: { type: 'number', description: 'Optional 1-based occurrence (0 = all matches).' },
                  },
                  required: ['text'],
                },
              },
              clearMarks: {
                type: ['boolean', 'string'],
                description: 'update: remove existing inline highlights/underlines before applying new marks (true | "highlight" | "underline" | "all").',
              },
              how: { type: 'string', enum: SHOW_HOW, description: 'show only.' },
              axis: { type: 'string', enum: ['horizontal', 'vertical'], description: 'distribute only.' },
              x: { type: 'number' },
              y: { type: 'number' },
              overlay: { type: 'boolean', description: 'create with explicit x,y: set true when intentionally placing a label, pill, or callout directly on top of an image or artifact so A6 keeps it there without pushing it aside.' },
              w: { type: 'number' },
              h: { type: 'number' },
              dx: { type: 'number' },
              dy: { type: 'number' },
              layout: { type: 'string', enum: ['grid', 'row', 'column'] },
              align: { type: 'string', enum: ALIGNS, description: 'align, or arrange row/column: which edge or centre to line up.' },
              columns: { type: 'number' },
              gap: { type: 'number' },
              from: { type: 'string' },
              to: { type: 'string' },
              fromAnchor: {
                type: 'object',
                description: 'connect/update arrow: exact attachment on `from` — edge `{ side: "n"|"s"|"e"|"w", t: 0..1, level?: true, gap?: 0..40 }` or interior `{ rx, ry }`.',
                properties: {
                  side: { type: 'string', enum: ['n', 's', 'e', 'w'] },
                  t: { type: 'number' },
                  level: { type: 'boolean' },
                  gap: { type: 'number', description: 'Optional breathing room in px outside the edge (e.g. 14 for editorial callout notes).' },
                  rx: { type: 'number' },
                  ry: { type: 'number' },
                },
              },
              toAnchor: {
                type: 'object',
                description: 'connect/update arrow: exact attachment on `to` — edge `{ side: "n"|"s"|"e"|"w", t: 0..1, level?: true, gap?: 0..40 }` or interior `{ rx, ry }`.',
                properties: {
                  side: { type: 'string', enum: ['n', 's', 'e', 'w'] },
                  t: { type: 'number' },
                  level: { type: 'boolean' },
                  gap: { type: 'number', description: 'Optional breathing room in px outside the edge.' },
                  rx: { type: 'number' },
                  ry: { type: 'number' },
                },
              },
              label: { type: 'string', description: 'A shape\'s or arrow\'s words, a frame\'s name, a group\'s short name, or a show highlight\'s caption.' },
              routing: { type: 'string', enum: ROUTINGS, description: 'connect, or update of an arrow: how the line runs.' },
              dash: { type: 'string', enum: DASHES },
              arrowheadStart: { type: 'string', enum: ARROWHEADS },
              arrowheadEnd: { type: 'string', enum: ARROWHEADS },
              bend: { type: 'number', description: 'A straight arrow\'s curve: 0 is straight.' },
              elbowAxis: { type: 'string', enum: ['x', 'y'], description: 'An elbow arrow\'s first leg: across (x) or down (y).' },
              into: { type: 'string', description: 'create, duplicate, move or update: a frame (id or ref) to put the items in. A6 places them inside and grows the frame to fit (or flows them in order inside an auto-layout frame).' },
              autoLayout: { type: ['object', 'string', 'null'], description: 'create/update on a frame: live auto-layout ("column", "row", "grid", "multiples", "none"/null, or { mode, direction, columns, gap, rowGap, columnGap, padding, align, justify, hug, minHeight }). Partial objects on update merge with existing layout.' },
              layoutItem: { type: ['object', 'null'], description: 'create/update/move on a child inside a layout frame: { span?, grow?, align?, aspect?, ignore? } or null to clear. To reorder a child, use move with into + 0-based index.' },
              index: { type: 'number', description: 'create/move/update with into a layout frame: optional 0-based position in the flow (omit to append at the end).' },
            },
            required: ['op'],
          },
        },
      },
      required: ['changes'],
    },
  },
}
