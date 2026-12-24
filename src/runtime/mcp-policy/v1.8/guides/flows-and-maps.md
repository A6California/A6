# Flows and maps

Source: the `mind_map` tool description (server/agent-v2/tools/mindMap.js), forked for outside agents.

Map, Tree, Roots and Flow are four layouts of one native mind map. A6 places every node and every arrow, so you never position map nodes yourself.

| Layout | `direction` | Use for |
| --- | --- | --- |
| Map | `right` | Ideas around a topic, a brainstorm |
| Tree | `down` | Hierarchy, breakdown, org chart |
| Roots | `up` | Foundations, causes |
| Flow | `flow` | Processes, flowcharts, decisions, cycles, feedback loops: anything where paths split, join or return |

Map, Tree and Roots are trees: every idea has one parent. Flow runs steps left to right along the tree, and `link` adds merges (several paths into one step) and loop backs (a later step feeding an earlier one). The Flow tidy places a merge after every path into it and runs loop backs underneath the steps.

## Actions you will use

- `build_map { label, direction, children, links?, fill? }`: a whole map in one call. Use it whenever you know the structure up front, which is almost always for a flowchart or a breakdown. `children` is nested: `[{ label, key?, fill?, children? }]`. `links` is `[{ from, to, label? }]`, where `from` and `to` are a node's `key` or its exact label. `fill` colors a node with a colour word; the top-level `fill` colors the root. It returns `mapId`, `rootId` and `ids` (key or label → node id). Up to 60 nodes. (Changed in v1.2, benchmark run 3: a flow took 13 calls node by node.)
- `create_map { label, labels?, direction? }`: the root plus up to 7 first-level children. Omit `x`/`y`; A6 places the map in open view space.
- `create_nodes { parentId, labels, ghost: false }`: up to 7 children under a node, to add to a map that exists. Use `ghost: false` for nodes the person asked for.
- `link { links: [{ fromId, toId, label? }] }`: a merge or a loop back, with an optional short label on the arrow. Up to 7 per call.
- `set_direction { direction, mapId? }`: reflow an existing map.
- `read_map`: the map as an outline with node ids. Call it to get ids before you add to a map.
- Node colors on a map that exists: `change_board` `update` on the node ids with `color`, one call and one undo; a colour word, hex only when the person gives one. Colour is the one visual property of a node to change outside `mind_map`. (v1.8, from Em's mind-maps skill.)

## Recipe: a process with decisions

1. Write the main path as a chain: each step is the child of the step before it.
2. A decision is a node whose children are its outcomes. Start each outcome's label with the answer, for example "Not sure: take quiz" and "Yes: add payment", because tree edges carry no label.
3. Where paths join (a side path returns to the main path), add a `links` entry from the end of the side path to the step it returns to. Give the step it returns to a `key` and link by key. Label the link if the answer matters.
4. A path that ends early (for example "join the waitlist, flow ends") is a leaf; it needs no link.
5. Color so the shape reads at a glance, by colour word: decisions `yellow`, the first step and the happy ending `green`, an early stop `red`. (Changed in v1.5, A6-587: words resolve to the soft set; hex only when the person gives one.)
6. Send it all as one `build_map` with `direction: "flow"`. Example, a decision whose side step rejoins:

```json
{ "action": "build_map", "label": "Create an account", "direction": "flow", "fill": "green",
  "children": [{ "label": "Choose diet preference", "fill": "yellow", "children": [
    { "label": "Diet chosen: pick plan size", "key": "plan", "children": [{ "label": "Add payment" }] },
    { "label": "Not sure: take quiz", "key": "quiz" } ] }],
  "links": [{ "from": "quiz", "to": "plan", "label": "after quiz" }] }
```

7. Read the receipt: `ids` and `result` say what was built and where it landed. Use `see_board` only to judge how it looks. If `confirmed` is false, the error says what was built; `read_map` before you continue. (Changed in v1.4, A6-586: the receipt shows the result, so no look is needed to check placement.)

Labels are 1 to 5 words; nothing truncates, so keep the phrase whole rather than mangle it.

## Never

- Never draw arrows between map nodes with `change_board` `create` or `connect`. The map does not know those arrows: they do not follow its layout and they double up arrowheads.
- Never move map nodes with other canvas tools. Layout is automatic.
- Never rename with `change_board`; use `rename_node`.
