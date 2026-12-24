# Organize what is already on the board

Source: the organize-selection skill (server/agent-v2/skills/organize-selection/SKILL.md), forked for outside agents. v1.7: the calls are `change_board` changes, the tool Em uses (Em trim, step 1).

Move existing items into a readable arrangement with `change_board`. Never duplicate items; move the ids you have. Several changes go in one call, as one undo.

## Order

Build `ids` in reading order: sort by `y`, then `x`, from `observe_canvas`. Use the same ordered list for every change in one tidy.

## Changes

| Goal | Change |
| --- | --- |
| Grid, row or column with even gaps | `{ op: "arrange", ids, layout: "grid" | "row" | "column", columns: 3, gap: 40 }`. A6 computes the positions from the real sizes |
| Same edge | `{ op: "align", ids, align: "left" | "center" | "right" | "top" | "middle" | "bottom" }` |
| Even spacing | `{ op: "distribute", ids, axis: "horizontal" | "vertical" }` (3 or more ids) |
| Move the whole group | `{ op: "move", ids, x, y }` (the group's new top-left) |
| Restyle several items | one `{ op: "update", id: "<name or id>", color: "light blue" }` per item, in the same call: a colour word (hex only when the person gives one) |

## Moving a cluster next to another

1. `observe_canvas`; find the two clusters' items.
2. One `{ op: "move", ids: <every item of the moving cluster>, side: "right", beside: "<an item of the target cluster>" }`. A6 lands it in free space beside the target without covering anything, and its internal layout stays as it was. Use `side: "below"` when the right is not clear.
3. Leave every other item alone.

If the answer has `errors` or `confirmed: false`, say so; do not claim the board moved.
