---
name: mind-maps
description: "Build and edit native mind maps and Flow maps: brainstorms, breakdowns, org charts, trees, root causes, and flowcharts or processes with decisions, merges and loops. Use to map out an idea, or to grow, rename, regroup, prune or space out a map. Not for loose notes, a timeline or 2×2, or pasted Mermaid."
tools: mind_map, read_map
---

# Mind maps

Loading this skill gives you two tools for the rest of the turn: `mind_map` (make and change a
map) and `read_map` (read one as an outline with node ids). A map is its own kind of item: A6
lays it out, keeps it tidy as it grows, and undoes each `mind_map` call as one step.

## When to use it

- "Mind map", "map this out", "brainstorm branches", "break this down", "org chart", "tree",
  "root causes", "what feeds into X", or a feedback loop or cycle.
- A flowchart, a process, a system flow, a signup or checkout flow, a decision flow: steps joined
  by arrows. Usually a Flow map (below); see Flow map, shapes or Mermaid? for when it is shapes instead.
- A long text the person wants broken down into a flow they can read at a glance.
- The person points at an existing map (a node is selected, or the scene shows `mindnode` items)
  and wants it grown, renamed, regrouped, recoloured or pruned.

When not to use it:

- Loose notes, cards or a list: plain board items.
- A timeline, 2×2 or journey map: a `change_board` `compose` recipe. A designed page: the `compose-layout` skill.
- Boxes and arrows the person wants to place and edit themselves, a diagram already drawn from
  shapes, or a few arrows between items already on the board: shapes and arrows (the `connectors`
  skill). For a slide, see Flow map, shapes or Mermaid?: it can be shapes or Mermaid.
- Mermaid code the person gives, or a diagram that suits Mermaid: one Mermaid item (the `connectors` skill).

## Flow map, shapes or Mermaid?

A flowchart, a process or a system's flow can be built three ways. The `mind-maps` and `connectors` skills share this section word for word, so whichever one you loaded, you can load the other and build there.

- **Flow map** (`mind-maps`, `mind_map` `build_map` with `direction: "flow"`): fast and consistent. A6 sizes every step to its words in one font, draws a step written as a question as a decision diamond, keeps room for the arrows, runs loops under the steps, and re-spaces the map as it grows. It is for ideation: seeing a system's flow quickly, or breaking a long text down into something to read at a glance. A6 owns the layout; the person does not place the steps.
- **Shapes and arrows** (`connectors`, `change_board` `create` and `connect`): control. Any shape and colour, free placement, a label on any arrow, zones or lanes, and notes in the space between the parts. It is for a diagram the person wants drawn a specific way and edits by hand: to present, to explain, or to sit beside what they already drew. Build it complete and tidy, every step connected; "so I can arrange it myself" means they will move things afterwards, not that you leave the boxes loose, scattered or without their arrows.
- **Mermaid** (`connectors`, one `mermaid` item from Mermaid source you write): one compact, tidy picture A6 lays out from text. It suits a diagram with a standard form (a sequence diagram, a state machine, a class or ER diagram, a gantt or timeline) and a self-contained flow for a slide or a doc. It is changed by editing its source, not by dragging its parts.

Choose from the context and what success looks like for this person, more than from the word they used. "Flowchart", "diagram" and "system flow" can each be any of the three, and the same person can want a different one from one ask to the next. So build without asking only when you are sure for this ask:

1. **This message says which.** They name it ("flow map", "mind map", "shapes", "boxes and arrows", "Mermaid") or say what they need: "so I can edit it myself", "laid out my way" are shapes; "quickly", "just the gist", "map it out" are a Flow map; "sequence diagram", "state machine", "ER diagram", "gantt", or Mermaid code they give are Mermaid.
2. **They are changing what is there.** Growing, editing or tidying a map stays a map; a diagram drawn from shapes stays shapes; a Mermaid item is changed through its source.
3. **Otherwise build the likely one** and offer the other in one line after it: their saved preference if there is one; else a Flow map for many steps or parts, or when they are exploring or turning a text into a flow; shapes for a few parts they are specific about; Mermaid for a standard diagram type, or a compact picture for a slide or a doc. For example: "Built it as a flow map A6 keeps tidy as it grows; say if you'd rather have shapes you can place yourself."
4. **When they choose or switch, save it as their preference** in the same turn you build it: `memory` `save` with type `preference`, for example "For diagrams, prefers a flow map" or "For a slide, prefers Mermaid". Next time it is the one you build.

## Make a new map: one `build_map` call

When you know the structure, build the whole map at once. One call, one undo step.

```
mind_map {
  action: "build_map",
  label: "Team offsite",
  direction: "right",
  children: [
    { label: "Venue" },
    { label: "Agenda", children: [{ label: "Strategy" }, { label: "Workshops" }] },
    { label: "Travel" }
  ]
}
```

- **Labels are 1–5 words**, in the person's own words. Put every item they named in the map.
- **Layout from their words.** `right` (map, the default), `down` (tree, org chart, breakdown),
  `up` (roots, causes, foundations), `flow` (a process). Never ask which layout.
- **A process, cycle or feedback loop** is `direction: "flow"`: build the main path as a tree,
  then add every merge and loop back in `links` (`from` and `to` are a node's `key` or exact
  label, `label` sits on the arrow).
- **Colours** go on the nodes in the same call: `fill` on a child, top-level `fill` for the root.
- **Where it lands:** Leave `x` and `y` out — A6 measures the full map and finds clear space around what the person is looking at (checking right, below, left, and above, and zooming out if crowded). Pass `anchorId` (e.g. a document id) and optional `side` (`"right" | "below" | "left" | "above"`) when mapping a specific item. If `placement.confident` is `false`, check in with the person on whether they want it moved.
- Up to 60 nodes. For a bigger map, build the top two levels, then expand branches.

## A flowchart or process with decisions

1. The first step is the root. Write the main path as a chain: each step is the child of the
   step before it.
2. A decision is a step, labelled as a question, whose children are its outcomes. Start each
   outcome's label with the answer, for example "Yes: send code" and "No: show error", because the line from a step to
   its child carries no label.
3. Where a path returns or joins (a retry goes back to an earlier step, a side step rejoins the
   main path), add a `links` entry from the end of that path to the step it goes to. Give that
   step a `key` and link by key. Label the link when the answer matters ("retry").
4. A path that ends early is a leaf; it needs no link.
5. **A6 editorial colour defaults:** work in the quiet warm ink-to-stone tonal scale with **one
   Brick accent (`#B4361C`)** — never a muted rainbow. Leave `fill` unset on routine steps and
   decisions so structure reads cleanly, use `fill: "emphasis"` (Brick `#B4361C`) sparingly for the
   one focal step, key decision, or bottleneck, and use soft category tints only when the person
   explicitly needs distinct lanes or teams. Prefer borderless figure/ground grouping over outlines
   around every box. **User preference or a local board/vault style always overrides these
   defaults** — if the person asks for specific colours or the board already has a colour scheme,
   match that.
6. Send it all as one `build_map` with `direction: "flow"`.

```
mind_map {
  action: "build_map", label: "Open the app", direction: "flow",
  children: [{ label: "Enter email and password", key: "enter", children: [
    { label: "Valid input?", fill: "emphasis", children: [
      { label: "Yes: create account", children: [{ label: "Account active" }] },
      { label: "No: show error", key: "error" } ] } ] }],
  links: [{ from: "error", to: "enter", label: "retry" }]
}
```

In a Flow map, A6 draws every step whose label is a question ("Valid input?") as a decision
diamond, so write each decision as a question and its outcomes as answers.

## Change a map that is already there

1. `read_map` first (no arguments lists the maps; `mapId` or `nodeId` reads one). Use the ids it
   returns. Do not guess ids from labels.
2. Then the one action that fits:
   - add ideas under a node: `create_nodes` (or `expand_node`, which adds one unexpected angle)
   - rename: `rename_node`
   - move or regroup branches inside the map: `restructure`
   - move the whole map to another spot on the board: `move_map` (pass `mapId` or `nodeId`, plus `side: "below" | "right" | "left" | "above"` and optional `anchorId`, or `x`/`y` — A6 moves every node together into clear space without deleting other items)
   - change the layout: `set_direction`
   - more or less room between steps ("space it out", "too cramped", "120px apart"):
     `set_spacing` with `gap`, the px between one step and the next (`read_map` shows the
     current gap; the default is 96). Every step moves in place in one undo step; nothing is
     deleted or re-made, and every arrow keeps its ends and direction. Say the gap the receipt
     reports, not a number you meant to set.
   - join two ideas: `link`
   - a note on a node: `annotate`; a one-line gist: `summarize_subtree`
3. Recolour nodes with `change_board` update on their ids and `color` (a palette name or hex).
   Colour is the one visual property of a node to change outside `mind_map`.

Never resize, delete, re-space or draw arrows between map nodes with the general board tools. The map does
not know about those changes, so its layout breaks. Moving any map node via `move_map` or
`change_board` `move` shifts the whole map together. Never create a `mindnode` with a general create.

## Suggestions and deletes

- Ideas the person asked for: `ghost: false`. Ideas you add on your own: `ghost: true`, so they
  show as suggestions the person keeps with Tab or drops with Esc.
- Removing a branch: `propose_delete` when it is your idea or they sound unsure.
  `confirm_delete` when they asked plainly ("delete Search").

## After it lands

Say what you made in one short line ("Mapped the offsite: 4 branches, Agenda split in two").
Do not list every node back; the map is on the board.
