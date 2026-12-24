# Connectors between existing items

Source: the connectors skill (server/agent-v2/skills/connectors/SKILL.md), forked for outside agents.

Changed from the source: arrows are `change_board` changes, the tool Em uses (v1.7, Em trim step 1). Flowcharts and processes are built with `mind_map` Flow (read `flows-and-maps`), not with loose shapes and connectors. Use connectors to relate items that already exist and are not part of a map.

## Connect two existing items

```text
change_board({ board, changes: [{ op: "connect", from: "<source id or name>", to: "<target id or name>" }] })
change_board({ board, changes: [{ op: "connect", from: "<source>", to: "<target>", routing: "elbow", label: "yes" }] })
```

- Use ids or names, never coordinates. Several arrows go in one call.
- `routing`: `curved` (default), `elbow` (right-angle bends, for flowcharts and org charts) or `straight`. `dash`: `solid`, `dashed` or `dotted`.
- Read existing connections in `observe_canvas` before adding, so you do not duplicate one.

## Edit a connector

`{ op: "update", id: "<arrow id>", ... }` takes the same words as `connect`:

| Goal | Words |
| --- | --- |
| Change label | `label: "retry"` |
| Routing | `routing: "curved" | "elbow" | "straight"` |
| Line | `dash: "dashed"` |
| Arrowheads | `arrowheadStart`, `arrowheadEnd`: none, arrow, dot, bar, triangle, diamond |

To move an end to another item, delete the arrow and connect again in the same call: `{ op: "delete", ids: ["<arrow id>"] }` then `{ op: "connect", from, to }`. It is one step and one undo. (v1.8: `change_board` is the only tool that changes arrows.)

## Never

- Never connect mind-map nodes with `connect`; use `mind_map` `link`.
