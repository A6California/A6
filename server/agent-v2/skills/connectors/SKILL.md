---
name: connectors
description: "Arrows and diagrams drawn from shapes, and Mermaid: connect or label items, change an arrow's style or routing, draw boxes and arrows the person will edit by hand, or one Mermaid item (pasted code, or a sequence, state, ER or gantt diagram)."
---

# Connectors

## Purpose

Create and edit **semantic connectors** on the native A6 canvas — bound arrows between shape IDs, optional labels, elbow routing for diagrams, and polylines for custom paths. Read structure from **connectorGraph** in the scene index before inventing new links.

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

## Mermaid: one item, never rebuilt

When the person gives Mermaid code (`flowchart LR`, `graph TD`, `sequenceDiagram`, a ```mermaid fence, or asks for "a Mermaid diagram"), make **one mermaid item** with their code as its source. A6 draws it. Do not rebuild it from shapes and arrows or as a Flow map. When Flow map, shapes or Mermaid? picks Mermaid, write the source yourself the same way: short labels, one direction (`flowchart TD` fits a slide better than a long `LR` row).

```text
change_board({ goal: "Draw their diagram", changes: [
  { op: "create", type: "mermaid", source: "<their code>" }
] })
```

To change a drawn diagram, `update` its id with the new `source`.

A6 renders Mermaid with its quiet, borderless orthogonal editorial theme by default (warm paper `#FDFCFB`/`#FBF8F4`, warm ink-to-stone tonal neutrals, 1px orthogonal routing, and **one Brick accent `#B4361C`** — never a muted rainbow). Leave routine nodes unstyled; to call out one focal node or bottleneck in crisp borderless solid Brick, add `classDef focus fill:#B4361C,stroke:#B4361C,color:#FDFCFB` (or soft wash `fill:#F8E1D9,stroke:#B4361C,color:#1A1917` when a quieter highlight fits) and tag that node with `:::focus`. **User preference, a saved style, or author `%%{init}%%` / `style` / `classDef` always overrides these defaults** — keep or add curved routing or custom colours whenever the person asks or pastes them.

## Before you act

1. **Read the scene** — Check shape IDs in the system canvas section and `connectorGraph.edges` for existing links. Do not duplicate connections unless the user asks.
2. **Use IDs, not coordinates** — Every link is a `connect` change in `change_board`, between two item ids (or refs of items made in the same call).

## Creating connections

**Two existing shapes:**

```text
change_board({ goal: "Link A to B", changes: [
  { op: "connect", from: "<sourceId>", to: "<targetId>", label: "yes" }
] })
```

**A few new items and their links, in one call (one undo step):**

```text
change_board({ goal: "Signup flowchart", changes: [
  { op: "create", type: "rectangle", text: "Start", fontSize: 16, w: 200, h: 80, ref: "start" },
  { op: "create", type: "diamond", text: "Has account?", fontSize: 16, w: 200, h: 80, ref: "ask" },
  { op: "create", type: "rectangle", text: "Sign in", fontSize: 16, w: 200, h: 80, ref: "in" },
  { op: "arrange", ids: ["start", "ask", "in"], layout: "column", gap: 60 },
  { op: "connect", from: "start", to: "ask", routing: "elbow" },
  { op: "connect", from: "ask", to: "in", label: "yes", routing: "elbow" }
] })
```

Give every new item a `ref`, then use the refs in `arrange` and `connect`. Let `arrange` place the boxes; do not hand-compute coordinates. This is the shapes way to build a flowchart: see Flow map, shapes or Mermaid? for when to use it.

## Editing connectors

- **Change a label or colour** — `{ op: "update", id: "<arrowId>", label: "retry" }` or `color`. `dash: "dashed"` also works on an arrow.
- **Routing** — `routing: "curved"` (the default), `"elbow"` (flowcharts, org charts) or `"straight"`, on `connect` or on an `update` of the arrow's id. `bend` (0–1) arcs a straight arrow; it is not the curved style.
- **Arrowheads** — `arrowheadStart` / `arrowheadEnd`: arrow, none, dot, bar, triangle, diamond.
- **Re-route or re-label** — `update` the arrow's id with `routing`, `label` or arrowheads. The arrow keeps its ends and its direction. Do not delete arrows and connect them again to tidy them.
- **Rebind an end, or reverse it** — delete the old arrow and `connect` again in the same call.

## A diagram already drawn from shapes

To give it more room, `move` or `arrange` the boxes (`arrange` with a bigger `gap`); the bound arrows follow them. Only the boxes move; the arrows are not deleted or re-made.

## How a hand-built diagram looks

When you draw boxes and arrows yourself, keep the look light and even:

- **Lines are 1px.** Arrows are `strokeWidth: 1` unless the person asks for heavier ones. A6 draws your `connect` arrows at 1px when you give no width.
- **Editorial defaults, easily overridden.** Work in the warm ink-to-stone tonal scale with **one Brick accent (`#B4361C`)** (never a muted rainbow): use borderless figure/ground tonal surfaces instead of outlines around every box, crisp 1px orthogonal (`routing: "elbow"`) connectors for flows, and Brick `emphasis` on at most one focal node. Use direct labeling on lines and groups rather than separate colour legends. **User preference, a saved style, or the local board look always overrides these defaults** (switch to curved routing, borders, or requested colours whenever asked).
- **Wide gutters.** Leave a gap between neighbouring boxes of at least 75% of the box width side by side, and at least 75% of the box height one above the other. A 200px wide box gets at least 150px to the next box beside it; an 80px tall box gets at least 60px to the next box below it.
- **One font size.** Every box in one diagram uses the same `fontSize`, small enough that the longest label fits on one or two lines with clear padding: no text touching an edge, no words wrapping into the border.
- **Size the boxes to the longest label.** Pick the font size first, then give every box of a kind the same `w` and `h`, big enough for the longest label. Do not shrink the font to fit a box.
- **One direction.** The flow runs one way, left to right or top to bottom, and loops go back around the outside instead of across it.
- **Diagram conventions.** A rounded box for start and end, a diamond for a decision with each way out labelled ("yes", "no"), a rectangle for a step. In a system diagram, label each arrow with what moves along it ("order", "events"), and group parts that belong together in a frame (a service, a team, a lane for who does the step).

## What to say

- Name **how many** connections and **what routing** (curved vs elbow vs straight).
- If a shape ID is missing, ask the user to point at the node or create it first — do not guess IDs.
- After edits, confirm only what changed (label, rebind, routing).
