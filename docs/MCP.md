# A6 over MCP

An outside agent (Claude Code, Claude Desktop, a benchmark harness) can work on a board open in A6 with the same canvas tools Em uses. This is step 0 of comparing agent outcomes on A6 and on other canvases with the model held the same: both sides get a real tool surface, so a loss points at A6's tools, not at the model.

## How it works

```mermaid
sequenceDiagram
  participant Agent as Outside agent
  participant Runtime as A6 runtime (POST /mcp)
  participant Window as Board window
  Window->>Runtime: POST /api/mcp/presence (open, focus, every 20 s)
  Agent->>Runtime: tools/call change_board (every change of one step)
  Runtime->>Window: mcp_action on /api/muse/events (board state)
  Window-->>Runtime: POST /api/muse/action-result
  Note over Runtime,Window: 3+ of the person's items removed: the Apply card shows first
  Runtime->>Window: mcp_action (Em's batch: steps run in order, one undo)
  Window-->>Runtime: POST /api/muse/action-result (ids, confirmed)
  Runtime->>Window: mcp_action (board state, after its layout runs)
  Window-->>Runtime: POST /api/muse/action-result
  Runtime-->>Agent: tool result with the board after the change
```

- **Endpoint.** `POST http://127.0.0.1:7340/mcp`, MCP Streamable HTTP with plain JSON answers and no sessions (`src/runtime/mcp.js`). `GET` answers 405: there is no server-started stream.
- **Changes run in the window.** For an open board, as for Em, the runtime does not change the board file itself. It sends Em's own action to the open window over the runtime event stream, and the window runs it (`src/services/boardLink.js`) and posts the result back. A change lands, saves and undoes like one of Em's edits.
- **Which board.** Each board window reports itself (`src/runtime/mcp-boards.js`). `list_boards` shows them, most recently focused first. Every canvas tool takes an optional `board`; without it the tool acts on the board the person looked at last. A window not heard from in 45 seconds counts as closed.
- **No board open** is an error that says to open one, with one exception.
- **A board that is not open** can be added to and changed by `change_board`, when the agent names it by its id (`src/runtime/closed-board-bridge.js`). The change goes into the board's file through Em's own tool and the same board engine the window uses, and the save is refused if the file changed meanwhile. Nothing is drawn or measured, so text sizes are estimates, and there is no undo: the receipt says so in `boardNotOpen`. A diagram is saved with its code and drawn when the board is next opened, so a mistake in the code shows only then. A delete, and anything the person would be asked to approve, are refused, with words that say to open the board. Every other tool still needs the board open, and `list_boards` still lists open boards only.
- **A list can land in part.** `change_board` reads the whole list first and refuses it, with nothing sent, if any change is wrong. After that the steps run in order: one that fails does not stop or take back the others, and the receipt names what did not land. Edits to part of a text run after the list, each its own undo step. `confirmed` on an open board means the window has the change; the file is saved a moment later. No answer in time means unknown, not undone. See [What a `change_board` answer means](ARCHITECTURE.md#what-a-change_board-answer-means).

## Tools

| Tool | What it does |
| --- | --- |
| `list_boards` | Boards open in a window right now |
| `see_board` | A picture of the view, the whole board, the selection, named shapes or one box of the board up close (`area`), with a numbered key. It is the board as the person sees it, captured from the open window (the same picture Em's glance gets). If the window cannot capture it, the text part says the picture is a schematic |
| `observe_canvas`, `read_shape_content`, `read_map` | Read the board, as Em does |
| `change_board` | Em's own write path: every change of one step in one call. A mistake in the list refuses all of it; after that the steps run in order, and one that fails leaves the others in place. The list is one undo step on an open board; a closed board has no undo. Names work wherever an id goes. It is the one tool that draws, edits, links and removes loose items (policy v1.8 on) |
| `execute_canvas_program`, `mind_map`, `edit_shape_content`, `navigate_canvas` | Em's canvas tools. An edit's receipt also carries `result`: the board after the change (below) |

**Edit receipts show the result** (A6-586). After an edit, the runtime reads the board back from the window and adds `result` to the receipt (`server/agent-v2/scene/editResult.js`): each item the call touched (id, name, type, text, parent, index in the parent, x/y/w/h) and each layout box it touched with its children in order, in `observe_canvas`'s outline words. Positions are after the live layouts re-solve: the window lets its layout controller run for up to two frames before it answers, and the runtime runs the same solver on what it read, so a hidden window still reports true places (`layout: "solved"` then, instead of `"settled"`). Only what the board holds is reported, never the request. Lists stop at 40 items, 12 boxes and 40 children per box, with `"+N more"`. An agent plans its next step from the receipt and looks again only to check how it looks.

Only canvas tools are offered. Em's web search, research, memory, skills, recipes, bug reports and model calls are not, and there is no shell or filesystem tool. The list lives in `MCP_CANVAS_TOOLS`; `test/mcp-runtime.test.js` fails if a blocked tool appears.

## Agent policy

An outside agent gets A6's knowledge of which tool fits which job: a playbook sent as the server instructions on `initialize`, and guides from the `read_guide` tool (recipes, flows and maps, groups and trays, organize, connectors). It is a versioned fork of Em's prompt, skills and tool rules in `src/runtime/mcp-policy/`, so it can change for benchmark runs without changing Em. See [its README](../src/runtime/mcp-policy/README.md).

- `A6_MCP_POLICY` picks the version (default `v1.8`). `none` runs the v0 baseline: one line of instructions, no guides.
- `list_boards` names the version in use, so a benchmark run records it.
- A version is frozen once a run has used it; changes go in the next version.

## Safety

- The runtime binds `127.0.0.1` and answers only at that address (a request with another `Host` gets 421, which is what stops DNS rebinding). A request with an `Origin` gets 403 unless it is A6's own page: another website cannot drive the board, and neither can a page on another local port. Clients that send no `Origin` (CLIs, desktop apps) are allowed, like the rest of the local API.
- `A6_MCP=0` turns the endpoint off.
- **An agent asks before deleting several of your items** (A6-631), under the same rule and numbers as Em (`src/runtime/bulk-approval.js`, the default Em profile's rule): a call that would delete 3 or more items already on the board holds, and the "Apply these changes?" card shows over that board's window, with Em's panel open or closed, naming the agent from `initialize`'s `clientInfo` (`src/services/mcpApproval.js`). Nothing lands while the card waits. Apply lands the call as usual, one undo. Cancel, or ten minutes with no answer, lands nothing, and the call answers as an error that says the person chose not to apply the change. One call is one step, and nothing on the board counts as the agent's own, so it may ask more often than Em, never less. The call holds the whole time: an MCP client with a shorter request timeout gives up before the person answers, and its change does not land.

## Known gaps (step 0)

- `see_board` leaves out the canvas grid and UI, and draws pen ink, arrows and lines as geometry over the captured shapes. For outcome scoring, still use a real screenshot of the window.
- Em's checks that need a vision model (`verify_visual`, `review_layout`) are not offered; an outside agent uses its own eyes on `see_board`.
- One call at a time per board is the expected use. Two agents on one board can interleave.
