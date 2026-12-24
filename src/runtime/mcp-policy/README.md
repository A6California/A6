# Agent policy for A6 over MCP

What an outside agent (Claude Code, a benchmark harness) is told when it works on an A6 board over MCP (`src/runtime/mcp.js`, [A6 over MCP](../../../docs/MCP.md)). Em's own prompt and skills are the source; this folder is a fork, so it can change quickly without changing Em.

## Layout

```
mcp-policy/
  v1.8/
    playbook.md        sent as the MCP server instructions on initialize
    guides/*.md        returned by the read_guide tool, one per job
```

## Versions

| Version | What changed | Evidence |
| --- | --- | --- |
| `v1.0` to `v1.7` | Removed. They told the agent to use `create_shape`, `update_shape`, `delete_shapes` and `connect_shapes`, which A6 no longer offers over MCP. Their text and benchmark notes are in git history (last present at commit 9e32ee87) | Benchmark runs 1 to 7 |
| `none` | One line of instructions, no guides | Benchmark run 1 |
| `v1.8` | `change_board` is the only tool that draws, edits, links or removes loose items: the four older item tools are gone. Three lines changed from v1.7: an arrow end moves to another item by delete and connect in one call (`connectors`); a map node is recoloured with `change_board` `update` and `color` (from Em's mind-maps skill); the "not this" column names `change_board` forms instead of the old tools. Maps, trays and recipes keep their tools. `place` is gone too (the same day, before any benchmark run): `change_board` puts a new item beside another or into a box, and the one guide line that named `place` no longer does | Architecture plan, move 3 step 5: one way to change the board. Not yet benchmarked |

## Choosing a version

`A6_MCP_POLICY=v1.8` (the default) picks a folder. `A6_MCP_POLICY=none` sends only a one-line instruction and no guides: the v0 baseline from the first benchmark run. The version in use is named on the first line of the instructions and in `list_boards`, so every benchmark run records which policy it ran with.

## Changing the policy

- A version is frozen once a benchmark run has used it. To change anything, copy the folder to the next version (`v1.0` → `v1.1`), edit the copy, and set it as the default in `MCP_POLICY_DEFAULT`.
- Say on each changed line where it came from (an Em skill, Em's prompt, or a benchmark finding), so it can be ported back to Em when it proves itself.
- `test/mcp-policy.test.js` checks that every version loads, that every guide the playbook names exists, and that no guide names a tool the MCP server does not offer.
