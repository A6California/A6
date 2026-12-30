# Architecture

A6-local is a browser UI plus a local Node runtime. There is no required account and no cloud authority. To run it, see the [README](../README.md#install-and-run).

## Processes

```
Browser or A6.app window (React + A6 canvas + Em panel)
    |  HTTP / SSE
    v
127.0.0.1:7340   A6 local runtime
    |                         |
    v                         v
User vault (files)       OS app-data (rebuildable)
```

The runtime is a long-lived local process: HTTP and SSE for Em, and a single-writer storage service. It is not a hosted backend.

The Mac app is a thin Electron host around the same runtime ([Desktop](DESKTOP.md)). A packaged `.app` embeds `startServer` and serves the Vite `dist/` build. A checkout `npm run desktop` spawns `a6 serve` so native addons stay on the system Node ABI. Both use `~/Documents/A6` and attach if port 7340 is already A6.

The canvas works if Em has no key. IndexedDB always caches the live board. When the runtime is down, a banner stays up and the latest IndexedDB snapshot **replays** to the vault on reconnect.

## Authority

**Vault files win.** SQLite is an index. Delete app-data and run `a6 doctor --rebuild` — canvases, assets, threads, and Em's memory come back from the folder.

| Location | Owns |
| --- | --- |
| Vault | Canvas JSON, comment pins, board notes and web-search records (one file per board), style cards, custom skills (`skills/`), hashed assets, thread jsonl, memory jsonl, daily/weekly memory notes (markdown), `.a6/config.toml` (model *names* only), `.a6/schedules.json`, `.a6/skills.json` |
| App-data | `a6.sqlite` + WAL, FTS, `rev`, board view files (camera, background pattern), secrets |

Do not put WAL SQLite in the vault. The vault may live in git or a sync folder.

- **`contentRev` means content.** Shape and page changes move it. Rename, star, and archive pass `metadataOnly` and leave it alone (`src/storage/store.js`). The open canvas reads a `contentRev` change as an edit from another window and stops saving.
- **Vault vs browser cache.** When the vault revision matches the cache's base, the vault file loads. A same-revision empty vault file leaves a populated cache in place; a newer empty vault file is an intentional clear (`src/canvas-engine/core/snapshotFreshness.js`). Board ids are slugified for the file and the IndexedDB key, so `/project/Creativity` and `/project/creativity` are one board.

## Board core and write paths

A board changes in one of two places. While a window has it open, that window holds the working copy and saves it to the vault. When no window has it open, `change_board` can write its file.

```mermaid
flowchart TD
  Person["Person: gestures, keys, menus"] --> Store["Open window's store"]
  Agent["Em or an outside agent"] --> Open{"Does a window show the board?"}
  Open -->|yes| Ask["Compile, then ask if the rule says so"]
  Ask --> Batch["Window applies the batch"]
  Batch --> Store
  Open -->|"no, change_board only"| AskClosed["Compile, then ask or refuse"]
  AskClosed --> Closed["Runtime applies the batch"]
  Core["Board core"] -.->|rules| Store
  Core -.->|engine| Batch
  Core -.->|engine| Closed
  Store -->|"save after a pause"| File["Vault file, checked by contentRev"]
  Closed -->|"save before it answers"| File
```

**Board core.** The files named in `scripts/board-core.json` say what a board is and how it changes. They use no React, store, page or Node built-ins, so the window and the runtime run the same code. The main ones are in `src/canvas-engine/core/`: `boardSteps.js` (the steps a batch may hold), `boardEngine.js` (applies a batch), `boardRules.js` (patches, deletes, groups, stacking, drops), `boardLocks.js` (what a lock stops) and `fieldStep.js` (undo by field). Text measuring, diagram drawing, pictures, the view and the selection stay in the window.

`npm run check:layers` keeps Em and the runtime from importing the rest of the canvas engine, and `npm run check:doors` keeps new board rules out of the window's own code. Neither says the split is complete. Each has a list of the places that still break it (`scripts/layers-baseline.json`, `scripts/board-doors-baseline.json`).

**What people and Em share today.** Em's batches, and her single create, update, move, delete, align, distribute, layout and style actions, run through `boardEngine.js`. The person's gestures do not run through the engine. They call the same core rules for deleting with contents, dropping into a frame, grouping, stacking, locking, aligning and distributing. Em's mind-map actions are a `mindmap` step in the engine (`src/canvas-engine/mindmap/mapActions.js`, `mapBoard.js`), sent as a one-step list like her other changes. The person's own mind-map gestures have their own code in `src/canvas-engine/mindmap/` and use the core for deletes and locks. Resizing, gesture maths and the other places on the `check:doors` list are still outside the core.

### Open and closed boards

A window reports the board it shows every 20 seconds (`src/runtime/mcp-boards.js`). After 45 seconds without a report the board counts as closed. That is a routing rule, not a lock: a window that went quiet can still hold unsaved changes, and the `contentRev` check is what stops one save from replacing another.

| | Open board | Closed board |
| --- | --- | --- |
| Who can change it | The person, Em on her turn's board, an outside agent | Em from another board, or an outside agent, with `change_board` and the exact board id |
| Who applies the change | The window (`batchActions.js`, `engineCommit.js`) | The runtime (`closed-board-write.js`), one call at a time per board |
| Text sizes | Measured | Estimated |
| Diagrams | Drawn after the batch, as part of its undo step | Saved with a `drawWhenShown` mark and drawn when a window next opens the board |
| Deletes | Allowed; the asking rule applies | Refused, with the whole list |
| When the file is written | After a pause, so after the answer | Before the answer |
| Undo | Yes, in that window | None |

A closed board that changed on disk after it was read is not overwritten: the write is refused and the answer says to try again. Em's path checks once more, just before writing, that no window has opened the board. The runtime does not change an open board's items by itself. It sends the change to the window, and later stores what the window saves.

### What a `change_board` answer means

1. **Compile: all or nothing.** The whole list is read first (`compileChanges`). An unknown id, a bad op or too many changes refuses the call, and nothing is sent.
2. **Apply: step by step.** A refused step changes nothing, a step that fails part-way keeps what it wrote, and later steps still run. Locked items are skipped and named. Diagrams on an open board, edits to part of a text, and view moves run after the batch. On a closed board each such text edit is its own save, so an earlier one can be in the file when a later one is refused.
3. **Confirm.** `confirmed: true` means every board step was answered as done. On an open board that is the window's store, not yet the file. No answer in time means unknown, not undone: the change may have landed (`server/agent-v2/memory/editCheck.js`).
4. **Read back.** `result` is built from the board after the edit, not from the request (`server/agent-v2/scene/editResult.js`). For an open board it is read from the window after its layouts run. For a closed board it is built from the items the runtime just saved, not from a second read of the file; places come from the layout rules and text sizes are estimates. It reports places and the problems it can compute. It does not show that the board looks right.

### Asking first

`src/runtime/bulk-approval.js` holds two rules. `deletes` asks when a step reaches 3 deletes of the person's items. `bulk` also asks at 8 changes. Both Em profiles and outside agents use `deletes`, so the 8-change limit is not in use today. What counts, and what Cancel does, is in **Apply** under [Turn rules](#turn-rules), which gives the `bulk` numbers.

- **Per board.** "When Em asks" (`board-ask.json`, `src/runtime/board-ask-setting.js`) is `several` (the profile's rule, the default), `undo` or `never`. The last two show no Apply card on the open board.
- **Em on a closed board.** `several` and `undo` ask before every call, one new item included, because no undo covers it. `never` does not ask.
- **Outside agents.** The per-board choice does not apply to them. On a closed board nobody can answer a card, so a call that needs one is refused.

### Locks

Em leaves a locked item, and everything in a locked group, alone (`src/canvas-engine/core/boardLocks.js`). Only drawing a diagram again goes through. An unlocked group takes its locked items along when it moves. A moved frame leaves a locked item where it is, unless the frame's auto-layout places it. Deleting a frame or group leaves its locked items on the page. In mind maps, `src/canvas-engine/mindmap/lockedNodesCore.js` keeps locked nodes in place, and a locked line or link stops Em from taking the node it is tied to.

### Undo, conflicts and backups

- **Undo belongs to one window.** It is kept in memory, at most 100 steps, and a reload empties it (`src/canvas-engine/core/history.js`). A batch is one step. Em's changes in one reply join into one step unless something else is recorded in between. For an outside agent, each edit to part of a text is a step of its own.
- **What undo puts back.** Em's engine changes, grouping, and menu align, stacking and lock put back only the fields they changed, so later writing in the same item stays. The person's mind-map commands and some older commands put back whole items or the values they saved.
- **Conflicts stop saving; they do not merge.** A save based on an older `contentRev` is refused. That window stops saving to the vault and shows the conflict banner. Pull latest takes the vault's version of every item both copies have and keeps items only this window has, so an item deleted elsewhere can come back (`keepUnsavedShapesOnPull`).
- **`.bak` is a backup, not undo.** A write that changes the file first copies the old file to `<file>.json.bak`, replacing the one before. A6 reads it when the main file cannot be parsed. It holds one earlier save, not one edit, and Undo never uses it.

### Diagrams left to draw

A closed-board change saves the diagram's code. After a window opens the board, `src/canvas-engine/computed/drawWhenShown.js` draws it and removes the mark. A mistake in the code shows then, as a failed render. If the code was edited while it was being drawn, the drawing is dropped. If drawing crashes, the mark stays for the next opening.

## Vault layout

```
A6/
  canvases/daily/YYYY-MM-DD.json
  canvases/home.json
  canvases/projects/{slug}.json
  assets/{sha256}.{ext}
  threads/{threadId}.jsonl      # a board's chat is {boardId}.jsonl; a comment pin's is {boardId}.pin-{pinId}.jsonl
  comments/{boardId}.json       # comment pins on that board (never inside the canvas file)
  research/{boardId}.jsonl      # what Em's web searches on that board found: one row per source quote
  notes/{boardId}.md            # older board notes; read once into the board journal, never written
  memory/facts.jsonl
  memory/days/YYYY-MM-DD.md   # daily note ("dream"), written after the day closes
  memory/weeks/YYYY-Www.md    # weekly roll-up of the daily notes
  memory/episodes.jsonl       # older builds only; no longer written locally
  memory/summaries.jsonl
  memory/skills.jsonl         # legacy saved skills; still read as a fallback when no matching file exists in skills/
  memory/identity.json
  skills/{slug}.md            # custom Markdown skills (or skills/{slug}/SKILL.md); YAML frontmatter + instructions
  styles/{id}.json            # visual styles Em read from reference images (plain JSON, editable)
  .a6/config.toml
  .a6/schedules.json          # schedules you set with Em (what runs, when); run history stays in app-data
  .a6/skills.json             # enabled/disabled toggles and future safety controls for skills (never rewrites .md files)
  .a6/README.md
```

Canvas documents are `{ version, shapes, pages, currentPageId }`. A daily board also keeps `dailyLeaf: true` once it has been given its calendar leaf, so a leaf you deleted does not come back (`src/canvas-engine/core/dailyLeafSeed.js`; `src/storage/store.js` never drops the mark). Camera and background pattern stay in app-data: `GET/POST /api/canvas/view` is their only reader and writer, so every window on the vault sees the same view. Browser storage only caches them for first paint. Image `src` values are `a6-asset://{sha256}` — never `data:` on save.

Settings → Canvas picks the background for boards that have none of their own (it replaces `lastBackground`, the pattern last picked anywhere, in `/api/canvas/view` answers), what a new day's board starts with (`board.dailyStart`, a named choice: the calendar leaf unless it says `none`; read as a daily board opens, and with `none` the board gets no leaf and no mark) and how new items start (shape fill, sticky colour and font, text font and size, arrow colour, line, path and thickness, line colour, pen colour and size). It is a preference, not board content: app-data `canvas-defaults.json` through `GET/POST /api/canvas/defaults` (`src/lib/canvas-defaults.js`, `src/runtime/canvas-defaults-setting.js`). The canvas starts its tool styles from it (`applyCanvasDefaults` in the store); a style changed on the board still carries to the next item until the board reopens. Em's own shapes do not read it yet.

## App-data

```
# macOS:  ~/Library/Application Support/a6/<vault-id>/
# Linux:  ~/.local/share/a6/<vault-id>/
# Windows: %APPDATA%\a6\<vault-id>\
  a6.sqlite
  view/{canvasId}.json   # camera and background pattern for one board
  view/_defaults.json    # the background pattern picked last (boards with no pattern of their own)
  canvas-defaults.json   # Settings → Canvas: background for new boards and how new items start
  board-ask.json         # per-board "When Em asks" override ('several' | 'undo' | 'never')
  secrets.toml
  muse-turns.jsonl     # Em turn journal (latency, tools, memory counts, preview) — not the chat
  feedback.jsonl       # ratings (👍 / 👎) and reactions on Em's replies, plus what you told Em to log. Local unless Help improve A6 is on
  diagnostics.json     # Help improve A6: on/off, random install id, send cursor, last run
  beta-tester.json     # Feedback & trace sharing: on/off, random install id, how the last turn's send went
  voice-gists.json     # Recent Voice Em call gists (max 2 per scope, 24h TTL, never in vault)
  muse-board/{surfaceId}.json  # board index when Em's last reply ended (for "since your last reply")
  kv/{key}.json        # Em working state (tasks, job queue, recipe state); lists and sets are JSON arrays.
                       # task:local:*.json is Em's active task per board, shown as the checklist; Skip/Stop write here
  kv/feedback-checkin:local.json  # when Em last asked for feedback (at most weekly) and whether it waits on an answer
  kv/.ttl/{key}        # expiry in epoch ms for keys written with a TTL; expired keys read as missing
  jobs.lease           # which process runs background jobs for this vault (pid + last renewal)
  kv/dream:state.json  # which days/weeks were dreamed (ok / empty / kept / failed + retry count); vault notes still win
```

Beside the vault folders, `a6/models/` holds the dictation speech model for every vault on this Mac (see Dictation).

Conversation stays in vault `threads/`. Each row carries `at` (when it was sent, epoch ms) and any `reactions` (`[{ id, by }]`, ids from `shared/museReactions.js`): yours on Em's replies, and Em's ✓ (`done`) on your message when the board change it asked for landed. The turn journal is diagnostic only: duration, tools, scene count, a short user preview, and a pointer to the thread file. `timing` (`src/runtime/turn-timing.js`) splits the duration: the model in use, time before the first model call, each model call, time per tool name, and the answer check. Names and milliseconds only. `corrections` counts how often each correction of Em's turn loop fired in the turn (`CORRECTION_NAMES` in `server/agent-v2/loop.js`): names and counts only, `{}` when none fired, absent on rows written before the loop counted and on failed turns. It is not rebuilt by `a6 doctor --rebuild`.

Writes: a scratch `.tmp` file → fsync → rename → then SQLite upsert. The file being replaced is kept as `*.json.bak`: one earlier save, a backup and not undo. `git init` in the vault is a fine backup.

## Board viewer

`src/viewer/` is a read-only view of one board for a page that is not the app (a hosted page showing a backed-up board). It is built from this repo's canvas engine, so what it draws cannot drift from the app. `npm run build:viewer` (`vite.viewer.config.js`) writes `dist-viewer/`: `a6-viewer.js` (one ES module with its own React), `a6-viewer.css` and `fonts/` (the Inter files the CSS names, by relative address). A host pins a version of that folder.

```js
import { mountViewer } from './a6-viewer.js'            // and <link rel="stylesheet" href="./a6-viewer.css">
const viewer = mountViewer(element, { document, resolveAssetSrc })
viewer.unmount()
```

`document` is a canvas document as the vault stores it (above). `resolveAssetSrc(src, shape)` maps an image address to one a browser can load; a vault address (`a6-asset://…`) the host does not map is dropped, never asked of the host's origin. The element needs a size; the viewer fills it.

How it stays read-only: it mounts the engine's drawing layers only (dot grid, mind-map edges, `ShapeLayer`, `ArrowLayer`) and never `CanvasRoot`, so the gestures, keys, clipboard, menus, toolbars, selection, comments, saving and loading are not there. `src/viewer/readOnlyGuard.js` stops every pointer, key, paste and drop event on the canvas before a card hears it, and does the viewer's own pan and zoom. The store's `readonly` switch is set too. It makes no request of its own and writes no browser storage; the bundle swaps the Mermaid renderer for a stub, so a diagram shows the drawing it was saved with. The canvas store is one per bundle, so one viewer shows at a time. Proof: `test/viewer-read-only.test.js`, and `node scripts/viewer-shot.mjs` against the built bundle.

Not in the viewer yet: comment pins, the board's own background pattern and camera (both live in app-data, not the document; each page opens fitted to the window), scrolling inside a long document card, and opening a portal card.

## Em

Em is a flat v2 agent loop (`server/agent-v2`, `POST /api/muse/v2`) with one prompt file, tools, and skills. It talks and acts on the board. Code, routes, settings ids and file names still say `muse`; prose and the UI say Em. There is no Thought Partner / Canvas Agent split.

Memory is vault files; FTS in SQLite is derived. After a new machine or a deleted app-data folder, conversations reload from `threads/`, explicit memories from `memory/facts.jsonl`, and daily and weekly notes from `memory/days/` and `memory/weeks/`. Vision reads `assets/` / `a6-asset://`.

Memory is time-based, not per turn (`src/runtime/dreaming.js`, `local-memory.js`):

- **Before each turn** (`buildLocalMemoryPrompt`): read from the vault, right after the prompt file, capped at 1,850 characters: in this order: Em's learned working-style playbook (`memory/em-playbook.md`, up to 600 chars), a compact Table of Contents for the compiled workspace index (`memory/workspace-index.md`, up to 320 chars, pointing to `/canvases/memory/index.md` via `canvas_bash`), last week (the latest complete weekly note), this week so far (up to 6 deduped "What you worked on" / "Open threads" bullets from this week's daily notes, Monday up to but not including yesterday, most recent first — no model call; empty on Monday and Tuesday), yesterday's daily note (or the last active day within a week), what the person asked Em to remember (explicit `memory` saves and approved facts, up to 640 chars), and reminders. Over budget, diary prose is trimmed first (this week so far, then last week, then yesterday); playbook, workspace map, explicit memories and reminders never are. Notes and the playbook are read as they are on disk, so an edited file is what Em sees. Background, not board truth or a task. The observer reading (canvas evolution) stays off locally.
- **After each turn:** nothing. Per-turn fact and episode extraction is off locally; the explicit `memory` tool (save/recall) and reminders work as before.
- **Daily dream:** a day closes at 04:00 the next morning, machine time zone. On the first launch after that (or at 04:00 if A6 is open overnight, via the runner's minute scan), the runner reads the day's chronology — Em exchanges on every board (the turn journal's time and preview line the thread messages up to the day), board-change counts from the journal, the daily board's text, and explicit memories saved that day — and makes one model call. It writes one quiet note, `memory/days/YYYY-MM-DD.md`: What you worked on; Open threads / follow-ups; Decisions; Things to remember; Details (1–3 concrete things worth keeping exactly: a quote in the person's words, a name, a number, a link they shared, or a thing they made, each with a link to its board); Energy / mode (only if the person said it). Each board in the chronology carries its id (`[board: project-pottery]`) so a detail can link back. No board card, no notification. Days with no activity get no note. Catch-up covers at most the last 7 closed days.
- **Weekly roll-up:** from Monday 04:00, one call over the finished week's daily notes writes `memory/weeks/YYYY-Www.md`: Themes; In detail (2–4 moments that bring the week back, each with its day and a link copied from that day's note); Progress; Recurring; Faded; Open threads (at most the last 2 complete weeks). Themes stay zoomed out; the other lists name the actual project, piece, person or number rather than a category. Links point at the local runtime (`A6_HOST` / `A6_PORT`, default `http://127.0.0.1:7340`); Em reads them as board names, not URLs.
- **Notes:** markdown with a small front-matter (`date` or `week`, `chats`, `sources`, `generated_at`, `hash`). The hash covers the body A6 wrote; if it no longer matches, the person edited the note and A6 never overwrites it (the journal says `kept`).
- **Runs:** inside the local job runner, only while it holds `jobs.lease`, so dreams never double-run and happen only while A6 is open. Minimal reasoning, `max_tokens` 2,000 (reasoning tokens count against it). A reply that is not the expected JSON writes no note; the day or week is tried once more on the next launch, then marked done-with-failure (`gave-up`, journal `final: true`) so nothing waits on it. A weekly roll-up waits only for failed days that can still be retried inside the 7-day window. A weekly reply with every list empty is journaled `empty`. `A6_DREAMING=0` turns dreaming off; `A6_DREAM_MODEL` picks another model.
- **Web-search record** (`src/vault/research-record.js`): every `web_search`, `search_and_create_document` and research job saves what each source said to `research/{boardId}.jsonl` (`at`, `query`, `provider`, `engine`, `url`, `title`, `publisher`, `quote`; up to 3 quotes of 600 characters per source; sources with no text are not saved). It is a vault file because report footnotes rest on these quotes; nothing indexes it, and `a6 doctor --rebuild` has nothing to rebuild. Each turn Em gets one line of at most 300 characters naming the board's earlier searches; `recall_research` returns up to 6 matching sources and 4,000 characters of quotes on demand. Report writers get up to 8 matching earlier sources (900 characters each) next to the fresh search, in their own model call. There is no time limit. Past 256 KB a board's file drops its oldest rows whose url is cited in no other vault file; a url cited anywhere in the vault (a report on any board, a thread, a note) is never trimmed, even after the report that first cited it is deleted.
- **Detail on demand:** `read_conversation` returns the day's note with a date (and a weekly note for "last week" or `YYYY-Www`); `search_workspace` also searches the notes.
- The turn journal records memory size and section names (`week`, `yesterday`, `collaborator`, `reminders`) — never memory text. Dream rows carry `kind: "dream"`: day or week, sources, chars, ms, tokens, cost, status. `npm run jev:watch` prints `Dreamed  2026-09-27 · 14 chats · 1.8k chars · $0.004`.

Providers (first Em use, not install): OpenRouter, or a local OpenAI-compatible base URL (Ollama or LM Studio). Our model calls go through OpenRouter; a user's own provider key (BYOK) may call that provider directly from the Settings key flow. `npm run check:llm-providers` enforces this (see [Environment](ENVIRONMENT.md)). Keys never enter the vault.

Outside agents can use Em's canvas tools on an open board over MCP (`POST /mcp`, [A6 over MCP](MCP.md)); changes run in the board window like Em's.

Filesystem and shell tools are off. A later, user-enabled code skill can attach another local agent; that is not the default.

### Turn rules

Rules a turn depends on. Each one fixed a real failure.

- **Direct replies.** When Em can answer directly, she starts with the useful answer, observation or question. Tool-capable model rounds are held until their tool calls are known. Required capability/approval boundaries stay explicit.
- **Em's opening.** When a request needs real work first, the tone instruction (`userFacingToneInstruction` in `server/agent-v2/loop.js`) asks Em to write one or two sentences beside her first tool call: what she understood and how she will go about it, plus one question if a detail would change the approach (with the assumption she uses meanwhile). It is the same model call as the tool call, so it costs no extra request and is never a stock line. The loop shows it once that step's tools have run for `OPENING_GRACE_MS` (1.5 s), or when the next step calls tools again. If the tools finish inside the grace and the next step is the answer, the turn was quick and only the answer shows, however long that answer takes to write. A stock filler, an opening under five words, or one that claims work is done stays internal (`usableOpening`); a reply to a folded-in message may be as short as three words. Narration on later tool rounds stays internal. On a deliberate turn Em's own opening replaces the fixed line when she wrote one. A shown opening also cancels a pending wait nod, so the two never stack.
- **Occasional wait nod.** The controller (`server/agent-v2/nod.js`) arms only for deep research or when an in-turn `search_and_create_document` / `create_canvas_image` operation actually starts. At that point one small OpenRouter call (`nodLine.js`, the registry's `budget` model) prepares a contextual update using the request, up to four recent text messages, and the activity that started. It has no tools or retries. The existing ten-second timer (`A6_NOD_AFTER_MS`) publishes the prepared line or the fixed fallback and cancels unfinished generation; it never waits for the helper. Ordinary and deliberate conversation, quick reads, and background-job starters make no helper call. An answer, error, completion or Stop cancels both the pending nod and its helper. Local-model-only setups retain the fixed fallback. `A6_NOD=0` disables it.
- **Nod and answer spacing.** If the actual answer arrives within 1.5 seconds after a nod (`A6_NOD_QUIET_MS`), `content_set` replaces the nod and saved chat contains only the answer. Otherwise the nod stays above the answer. The nod remains outside model reply/promise detection; the journal records status and timings, not its text. `A6_NOD_MODEL` is no longer used.
- **Messages sent mid-turn.** A message typed while Em works goes to the running turn's inbox (`POST /api/muse/turn-message`, `src/runtime/muse-task.js`) and shows under the composer as "Got it. I'll read this at my next step." At the next step boundary (after the tool calls in flight finish, before the next model call) Em reads it as a round note, the panel gets `turn_messages` and moves it into the chat above the reply, and the vault saves it between the turn's first message and the reply. Em keeps edits that already landed and changes course from there. If she continues with tools, the sentence she writes beside her next tool call shows in chat at once as her reply to that message (`onRoundStart` returns `{ note, answer: true }`); if she is finishing, her answer covers it; Stop is still the way to halt. A message that arrives after Em's last step, or when no turn runs, stays queued and runs as the next turn, as before. The × takes it back while it is still in the inbox. The turn's routing (initiative, effort, hard gates) is set by its first message and does not change mid-turn. At most five messages wait per turn. Em's ✓ for a change that landed goes on the latest message Em read, since that is the one she acted on.
- **A turn stays on its board.** The window has one canvas store, and opening another board loads it into that store. So the board view reports which board is open and ready (`src/services/emTurnBoard.js`), and a turn's board actions (edits, reads, captures) run only on the board the turn started on. While another board is open they wait in the window for as long as it takes, or until Stop; the window tells the runtime (`POST /api/muse/board-away`), and the runtime stops those actions' deadlines until the board is back (`src/runtime/action-registry.js`). They then run on that board. `change_board` with another board's id is the exception: it writes that board's file, and only while no window shows it (`src/runtime/em-other-board.js`, [Open and closed boards](#open-and-closed-boards)). The turn's chat rows live outside the panel while it runs (`src/services/emTurnThreads.js`), so the reply stays in its own board's thread across board switches and panel remounts. A page that reloads or closes mid-turn cannot finish it: the runtime saves "(Stopped.)" as for any hang-up, and the panel marks that reply "Interrupted" instead of showing a stop the person never asked for.
- **Prompt cache.** The system prompt has a stable half (the profile's prompt file, the capability table, the skill list) and a live half (memory, daily note, task, scene, viewport, notes). Only the stable half and the tool schemas are cached, so nothing that changes per turn, per day or per board edit may go in it (`buildSystemPromptParts` in `src/runtime/localPrompt.js`). For Gemini the live half goes out as a labelled user-role note, because a changed system message rewrites the whole cache. The cache breakpoint is sent only while a write is under 4 minutes old; otherwise the turn goes out without it and a 1-token warm-up writes the cache in the background (`src/runtime/promptCache.js`).
- **Forced tool rounds** send only the tools that round needs. Gemini rejects `tool_choice: required` over the full tool list (`server/agent-v2/loop.js`).
- **Talk stays talk.** When Jev is at least 0.6 sure the turn does not touch the board and the keyword check agrees, "I'll make a note of that" or "let me think" does not force a board tool, and a claim that board work is done gets rewritten.
- **Unconfirmed edits.** A board edit the window did not confirm returns `landed: false` with a reason and no made-up id, and it does not join the turn's scene. The next reply sees one `[Board check]` line naming what missed (`server/agent-v2/memory/editCheck.js`).
- **Glance.** A glance picture is sent for one model round, then replaced by its text key. Saved chat keeps a one-line "(looked at: …)". Text-only changes do not attach a glance on their own (`server/agent-v2/memory/boardGlance.js`). The picture is the live board: the browser clones the shapes from the canvas and rasterises them, then draws ink, connectors and the numbered tags on top (`src/canvas-engine/export/glanceRenderer.js`). If that capture fails, it draws a schematic and says so. The key also says where small handwriting is, as a box; target `area` draws that box large, and a tall one as up to three pictures for one look (`shared/glanceArea.js`).
- **Time.** Each turn starts with one local date-and-time line from this machine (`src/runtime/local-now.js`). It is not saved in the chat or the system prompt.
- **Apply.** One step that would change 8 existing items or delete 3 asks first. Deleting a frame or group counts what goes with it; locked items that stay do not count. Redrawing a page in place changes the parts A6 drew, and deletes the person's items it takes off the board. New items, and later changes to items Em made earlier in the same turn, apply without asking. Cancel skips that call; ten minutes of silence skips it too (`src/runtime/bulk-approval.js`).
- **Saved skills** (`src/vault/skills.js`, `src/runtime/skills-http.js`) live as plain Markdown files in vault `skills/` (`skills/{slug}.md` or `skills/{slug}/SKILL.md`), with legacy fallback to `memory/skills.jsonl`. Every turn reads them fresh from disk (sorted alphabetically so the stable prompt cache holds when files have not changed). Enabled/disabled state for both user skills and built-ins lives in `.a6/skills.json` so toggling a switch in Settings → Skills never rewrites a person's Markdown file; invalid `.a6/skills.json` is never overwritten. Raw ```` ```tools ```` blocks in user files are ignored. A user skill with `extends: <builtin-id>` appends its body under `## Personal preferences` whenever that built-in skill loads. Typing `/<slug>` in Em preloads that skill deterministically.
- **Search is not exhaustive.** `search_workspace` reads saved canvas text and notes, not pixels or attached PDFs, so an empty result is not proof nothing was said. Another board's chat is `read_conversation`.
- **Whose a drawn part is** (`src/canvas-engine/core/ownership.js`). `meta.source: 'layout:…'` says A6 drew a page's or tray's part. The board engine keeps a fingerprint of its words and look in `meta.drawn` each time Em writes it; a part that no longer matches was changed by a person. A person's copy is marked `meta.theirs`, and an edit Em wrote over afterwards `meta.edited`. A redraw deletes those as the person's items, so the Apply card counts them, also when a new part takes over the id (`server/agent-v2/canvas-program/clearForRedraw.js`). A new part never takes the id of an item that stays on the board: one dragged out, adopted, or held by a lock. A locked page is not redrawn. Moving, resizing and cropping do not count. Neither does what a person edits, or copies onto a page that was already there, while the turn that redraws it is running: the Apply card takes every item added since the turn began for Em's own (`isOwn` in `src/runtime/bulk-approval.js`).
- **canvas_bash** (A6-594, `src/runtime/canvas-bash.js`). A simulated bash (the `just-bash` library) over an in-memory folder built from the vault: `/canvases/<board>.md` (one line per paragraph of a shape, tagged `[<shape id> <type>]`), `/canvases/notes/<key>.md` and `/canvases/conversations/<board>.md`. It is not a real shell: no host files, no environment, no network, no Python, a 10 s cap and 16k characters of output. `js-exec` runs JavaScript in just-bash's QuickJS sandbox (WASM, 64 MB, the same 10 s), with `require('fs')` over the same folder and no network; Em uses it for edits that need logic. Files are read lazily under a 60 MB budget. The open board's file is rendered from the live board (the window's copy), with label lines tagged `[<id> <type>, label]`. `grep -r` is fast; the library's `rg` is about 30× slower, so Em is told to prefer grep.
- **canvas_bash edits** (A6-594 phase 2, `src/runtime/canvas-bash-edit.js`). Within one turn, edits to the open board's file are kept (`createCanvasBashSession`); edits to any other file are thrown away after the command. `a6-diff` shows what would change. `canvas_bash_apply` compares the file with the board as Em read it and lands each changed line in place in the shape's real text, so untouched paragraphs, blank lines and formatting stay. The text edits go to the window as one `batch` (one undo step), through the same approval gate (`bulk-approval.js`), edit check and board read-back as Em's other edits. These text edits change words in existing notes, text and documents only. They are refused, per line with the canvas tool to use instead, for: new shapes, removing every line of a shape, labels and captions, a paragraph with inline formatting, new paragraphs in formatted text, and a shape that changed on the board since Em read it. On the default `empowered` profile, `canvas_bash_apply` first sends the `change_board` call staged in `_work/changes.json`, if there is one, as its own batch (`src/runtime/canvas-bash-script.js`).
- **Jev wait.** Local Jev may take up to 550 ms before the first model call (hosted 300 ms). `A6_JEV_WAIT_BUDGET_MS` overrides either, capped at 800 ms.
- **Blank messages** (empty, spaces, or invisible characters only) are refused: no model call, no journal row, no history (`shared/museMessage.js`).
- **Busy panel.** A message typed while Em works shows a fixed line in the panel. That line is not what gets sent and is not saved; the real turn starts when Em is free.
- **Late thread load.** If the saved thread arrives after the person has sent, the saved rows go before this session's rows and the live turn stays put (`src/services/museConversationSession.js`).
- **Image generation** runs inside the turn and saves a vault asset. It is not a background job.

### Comment pins

Option/Alt+click on the canvas (select tool, no drag) drops a comment for Em at that spot. On a shape the pin keeps the shape id and an offset, so it follows the shape; elsewhere it keeps the board point. `x`/`y` always hold the last known spot, so a pin whose shape is deleted stays where it was. Alt+drag keeps its meaning: duplicate a shape (the clones are made once the pointer passes the 4 px dead zone), or pan on empty canvas.

- **Cursor and tool.** Holding Option/Alt with the pointer shows the comment cursor (`src/canvas-engine/rendering/canvasCursor.js`; not while focus is in a text field, and the drag cursor takes over once an Alt+drag passes the dead zone). The toolbar's pointer button cycles Pointer / Hand / Comment and a hold opens a menu of the three; `C` picks Comment, `V` the pointer, Esc returns to the pointer. With the Comment tool a plain still click drops a pin.
- **Cursor over shapes.** Notes, images, and shapes paint their own cursor, so Comment, Hand, and Draw force `cursor: inherit` on them (`canvas-engine.css`). Some pointer events drop `altKey`; Option-click also reads the live key flag (`useInteraction.js`).
- **Storage.** `comments/{boardId}.json` in the vault, one write per pin (`POST /api/comments/pin`), newer `updatedAt` wins. Never the canvas file, so a pin write never moves the board's `rev` / `contentRev` and never trips the "changed in another window" check. SQLite does not index pins; `a6 doctor --rebuild` leaves them as they are.
- **Thread.** Each pin has its own conversation (`threadId: pin:{pinId}`, saved as surface `{boardId}.pin-{pinId}`). The Em panel shows it with a header (Comment on "Budget", back to the board chat, Resolve). Board-level state (board mark, edit ledger, task, Stop) stays on the board; the board's main chat is untouched.
- **What Em gets.** One line ahead of the user's words, from the board index (`server/agent-v2/memory/commentContext.js`): `[Comment pinned at (180, 150) on "Budget" (note), inside frame "Trip"; nearby: "Hotel", "Flights"]`. On the first turn of a pin's thread, the auto glance is a crop centred on the pin (`planGlance` target `point`, 720×480 board px) with a blue pin marker drawn at the exact spot. Em's tools are unchanged.
- **Journal.** `comment: { pin: true, anchored: 'shape' | 'point' }` and the pin thread's path. `jev:watch` prints a `Comment` line.

### The Notes pane

A lens onto the board's written shapes, docked beside the canvas on either side (titlebar notebook button or ⌘J). It edits the shapes in place, so the board's own save is the only save.

- **What it opens.** Docs, cards, stickies and text on the current page (`src/canvas-engine/utils/writtenShapes.js`). Home is a list with search and All / Docs / Cards / Stickies chips; a row can be shown on the board. Opening is explicit: right-click → Open in notes, or ⌘J with one written shape selected. A plain click on the canvas never switches the pane. While the pane is open, ⌘J with a different written shape selected switches to it; the same shape, no selection, or a press from inside the pane closes.
- **Placing on the board.** New doc and Pin to board place with Em's geometry (`server/agent-v2/tools/placement/geometry.js`: a free spot from `findFreeRect` or a spot beside an existing shape, `DEFAULT_GAP.document` clear of every shape on the page, nearest the view's center), then ease the camera out only if the doc is not already in view. ⇧⌘N with the pane closed places within the room the pane is about to leave.
- **Editing.** One live TipTap editor (`src/components/NotesEditor.jsx`), markdown input rules for `#`, `-`, `[ ]`, `>`. Each keystroke lands on the shape the way its own editor stores it (documents: HTML in `content`; cards, stickies and text: `htmlContent` plus plain `content`, with sticky richness). Changes from the canvas or Em flow back in unless they are the echo of the pane's own write.
- **Board journal.** A document shape with `meta.a6Kind: 'board-journal'` on page `a6-hidden`. No board has that page, and the canvas only draws, hit-tests, selects and fits shapes on the current page, so the journal is saved with the board but stays off the canvas. Pin to board moves it onto the current page; Unpin moves it back. It is made the first time the pane opens it, "Add to notes" needs it, or Em writes to it (opening a board or talking to Em makes none). Em's tools take the id `journal` for it (`server/agent-v2/tools/boardJournal.js`); the board engine starts it from the same `newJournal`, looking once more for one already there, so a board never has two. This works on a board that is not open too; an older `notes/{boardId}.md` (`GET /api/notes?board=`, read-only) is copied in then and left untouched.
- **Shortcuts.** ⌘J show / hide, ⇧⌘N new doc, ⌥⌘J switch side, ⇧⌘J focus (Esc leaves). In the Mac app, hold Right ⌥ to dictate (see Dictation). Open state and side live in localStorage (`a6:notes-pane`), width in `a6:notes-pane-width`. Focus collapses the canvas view without touching its camera.
- **What Em gets.** The request carries `notes: { open, openId, journalId }` (`src/services/notesPane.js`). A `## Notes pane` block in the system prompt (`src/runtime/notes-prompt.js`) names the shape open in the pane ("this" / "what I'm looking at") and the journal's id and text (first 4,000 characters; the journal is outside the scene graph), or says that the board has no journal yet and how to start it. Em uses `read_shape_content` and `edit_shape_content` (`append` adds to the end); the journal follows the same rules as any document.
- **From chat.** *Add to notes* on Em's replies appends to the shape the pane has open, else the journal.

### Dictation (on-device speech to text)

Speech becomes text on this Mac. Audio is never uploaded and never written to disk. English only.

- **Engine.** NVIDIA Parakeet TDT 0.6B v3 (int8) with Silero VAD, through the `sherpa-onnx-node` N-API addon (`src/runtime/dictation/engine.js`). It is N-API, so Electron needs no rebuild. Loading (about 2 s) and every read run on sherpa's native threads (`createAsync` / `decodeAsync`), so HTTP and Em turns keep going. One read at a time across sessions. The model unloads after 10 idle minutes. No external buffers, because the packaged app runs this server in Electron's main process.
- **Model.** A one-time download of about 672 MB from Hugging Face into OS app-data `models/` (shared by every vault; `A6_DICTATION_MODELS` overrides it). Every URL is pinned to a commit, and every file to a size and sha256 (`src/runtime/dictation/manifest.js`). A `.part` file resumes with a Range request. A file that fails its checksum is deleted. `.verified.json` records the check, so start-up only compares sizes. `a6 dictation status|download|rm`; `a6 doctor` reports `dictation.model`.
- **Live and final text.** `src/runtime/dictation/session.js`. The VAD cuts speech at pauses of 0.8 s. Phrases less than 1.5 s apart form a group of up to 15 s, and the whole group is read again when a phrase ends, so a pause mid-sentence is not a full stop. While someone speaks, the open group plus the speech so far is re-read about every 0.5 s: that is the live text. Stop flushes the VAD, then reads neighbouring groups once more as passages of up to 30 s, with 0.4 s of silence between groups (`readPassages`). Without that pass, every thinking pause over 1.5 s, and every 15 s group cap, ended a sentence: Parakeet capitalizes and closes each read as a whole statement, which chopped dictation into short sentences. A passage read that fails, or returns under 80% of the words, keeps the group reads. A single-group passage is not read again.
- **HTTP** (`src/runtime/dictation-http.js`). `GET /api/dictation/status` (with `settings`); `GET|POST /api/dictation/settings` `{ cleanup }`; `POST /api/dictation/cleanup` `{ text }` → `{ text, raw, via: 'em' | 'local' | 'off' }`; `POST|DELETE /api/dictation/model`, `POST /api/dictation/model/cancel`; `POST /api/dictation/sessions` → `{ id }`; `POST …/sessions/:id/audio` takes little-endian 16-bit PCM at 16 kHz and answers `{ text, partial, speaking }`; `POST …/:id/stop` → `{ text }`; `DELETE …/:id` cancels. Posts with an `Origin` that is not A6's own page get 403, so another website cannot start the download. A session with no audio for 30 s is dropped; one session stops at 15 minutes.
- **Where it writes** (`src/dictation/controller.js`, `src/dictation/targets.js`, `src/components/DictationPill.jsx`). Mac app only: dictation is on when the user agent has `A6Desktop/` and `status.enabled`; a plain browser has no mic, no Right ⌥ and no Settings → Dictation page. One app-level controller owns capture, the HTTP session, cleanup and the keys. Surfaces register as targets while they can take text: the notes pane, canvas stickies, cards, text boxes and mind-map ideas (`InlinePlainTipTapEditor`), an open document (`DocumentShape`, only while editing), and Em's composer (both layouts). Hold Right ⌥ (200 ms, so ⌥ chords still type; any other key with ⌥ cancels; Esc stops and keeps the words) to dictate into whichever target has focus; the notes toolbar mic dictates into its note. With nothing focused, the pill says "Click into a note, sticky, text box, or Em first." and nothing listens. The keys listen on window in the capture phase, registered at import, so Esc stops dictation before the canvas sees it and the shape stays open; the canvas skips its Option = comment cursor while a text surface has focus. The target is locked when a run starts and kept through cleanup. If it closes first (the shape stops editing, the note or Em thread changes), the words wait in a card under the pill with Copy text instead of landing somewhere else. An inline canvas editor stays open while dictation writes into it, so the macOS mic prompt taking window focus does not close the sticky.
- **Pill and live words.** Status shows in one pill centered in the top bar, not inside the surface, so nothing in it moves while you speak (asserted per surface in `tests/playwright/dictation-surfaces.spec.js`). The pill sits in the same box as the top-bar icons and shares their centerline; it is no-drag. It says where the words go ("into Sticky note", "into Em", or the note or document title). No model yet → a consent card under the pill names the size and source before anything downloads. An AudioWorklet sends 16 kHz 16-bit chunks of about 100 ms, one post at a time. In TipTap surfaces the live words are a grey ProseMirror decoration at the caret (`src/dictation/extension.js`; opacity, so they read on white, yellow and dark fills), so nothing reaches the note, the shape, or Em until you stop. Em's composer has no room for them, so they stream in the pill. A selection made before you start is replaced by the dictation.
- **Paragraphs per surface.** Cleanup's paragraphs land as real paragraphs in notes, stickies, cards, text boxes and documents, and as blank lines in Em's draft (Shift+Return already makes new lines there). A mind-map idea is one label, so its paragraph breaks become spaces (`oneParagraph` on the target).
- **Cleanup** (`src/runtime/dictation/cleanup.js`, `POST /api/dictation/cleanup`). On by default; Settings → Dictation → Tidy what I say turns it off (`dictation.json` in OS app-data). With the user's model key (OpenRouter, or a local base URL), Em turns spoken fragments and run-ons into readable sentences and coherent paragraphs, repairing grammar and removing fillers, stutters and explicit self-corrections. It preserves meaning, details, idea order, hedges and casual tone, without answering or summarizing. The transcript is passed as data at temperature 0 with minimal reasoning. `acceptCleanup` allows a bounded number of grammatical additions (at least three words, or one per four spoken words), with a tighter content-word budget (one per 20), a content-order check, a content-retention floor, and checks for hedges, negation, numbers and preambles. These lexical checks are conservative heuristics, not semantic guarantees. No key, a slow model (8 s), an error or a rejected response → local filler/punctuation rules, preserving existing paragraph boundaries. Fixtures: `test/fixtures/dictation/cleanup-cases.json`; `test/dictation-insertion.test.js` covers real paragraph insertion, undo and Show original. `A6_LIVE_MUSE=1 npm run eval` optionally runs the configured live model.
- **Undo and Show original.** Every surface gets two undo steps: exactly what was heard, then the tidied text over it, so one ⌘Z brings back the original. Em's composer gets them as native `insertText` edits, so its own ⌘Z works and React hears them through `onChange`; nothing is sent. The pill offers Show original / Use tidied until the next edit that is not dictation, undo or redo.
- **Off and test switches.** `A6_DICTATION=0` turns it off. `A6_DICTATION_ENGINE=fake` (tests and Playwright) uses a scripted transcript and a fake two-second download (`src/runtime/dictation/fake-engine.js`). `tests/playwright/notes-dictation.spec.js` plays a WAV through Chromium's fake mic; `notes-dictation-real.spec.js` does the same through Parakeet when run with `A6_DICTATION_ENGINE=parakeet`. `dictation-surfaces.spec.js` covers the canvas surfaces and Em with the dictation HTTP answers faked in the page, because the notes spec removes the model and turns cleanup off on the shared server.
- **Focused-input integration plan.** [Dictation integration](DICTATION_INTEGRATION.md) is the plan the surfaces above follow; its status section lists what is left.
- **Why "dictation", not "voice".** Voice already names Em's tone (`npm run voice:probe`, `memory-craft/voice.js`).

### Opinions (on v2, not a second agent)

- **Soul.** Words are not actions: Em never says it changed the board unless it did. Do not menu-option a decisive ask. Visual restraint: one color per group.
- **Shape routing.** 1–4 items → notes or cards. 5+ items or a checklist → one TipTap document with a task list. Diagrams → a computed mermaid/SVG artifact, not dozens of rectangles.
- **Spatial speech.** 12×12 grid, 480px cells, origin-aligned. Humans and Em share `gridRef` like `E-6`. Tools accept `gridRef`.
- **Client executes and verifies.** Canvas tools run in the browser (`emCanvasActionExecutor` + native adapter). `verify_visual` is a v2 tool, not a legacy Canvas Agent.
- **Meet-and-greet** on first open, once a key exists. No account.
- **`a6 memory ls|show|rm|export`** and Settings → Em → Memory (the saved facts, a delete on each) read the same vault files. `a6 memory ls --kind days|weeks` lists the notes; `a6 memory show 2026-09-27` or `show 2026-W39` prints one. `a6 memory draft 2026-W39` re-dreams a past week with the current prompts (each day from its chronology, falling back to the note on disk, then the week) and prints the new weekly draft next to the one on disk. Drafts go to app-data `dream-drafts/<week>/`; the vault notes, dream state and journal are untouched. `a6 dream status` reports dreaming health, due days/weeks and spend; `a6 dream run` runs due dreams on demand (and refreshes `memory/workspace-index.md`); `a6 dream audit [--days N] [--json]` runs a read-only, deterministic Stage-1 signal scan (`src/runtime/dream-signals.js`); `a6 dream index` compiles `memory/workspace-index.md` (0 LLM calls); `a6 dream playbook [--dry-run|--revert]` synthesizes or reverts `memory/em-playbook.md` from trusted user signals only; `a6 dream hygiene [--apply]` archives legacy inferred rows and near-duplicate facts reversibly; `a6 dream reflect [--days N]` runs a read-only dry-run weekly thought-partner reflection (writes nothing, not injected into Em yet).

### Background jobs (research reports)

Local A6 runs the shared durable job code (`server/agent-v2/jobs`) in process. The runner (`src/runtime/job-runner.js`) starts with `startServer` and stops on `close()`, so `a6 serve` and the Mac app share it. It runs only while A6 is open.

- **Enqueue.** `enqueue_research_report_job` writes the job to app-data kv and the queue (`muse-jobs-pending`), then returns. Local passes `jobQueueOnly`, so the tool never runs the job inline and the turn is not held. The runtime pokes the runner, which starts at once.
- **Tick.** The runner drains the queue with the shared `processNextEmJobTick`, one step at a time. Two queued jobs take turns step by step. The report writer defaults to the local conversation model (`src/runtime/local-model-defaults.js`, imported first by `serve.js` and `muse.js` because the shared research modules read model env at load); `MUSE_V2_RESEARCH_WRITE_MODEL` overrides it. The OpenRouter key comes from app-data `secrets.toml` (or env), never the vault.
- **Lease.** Only the process holding `jobs.lease` in app-data ticks. It is taken with an exclusive create, renewed every loop, and released on close. A holder whose pid is gone, or that stopped renewing for 30 s, is replaced. A second `a6 serve` on the same vault stays in standby.
- **Launch.** Sweep expired kv keys, put jobs left queued or running back on the queue (once), and remember finished results that were never placed for the one launch reminder.
- **Events.** `GET /api/muse/events` is one SSE stream per window: `job_progress`, `job_ready`, `job_failed`, `job_applied`, and `task` (checklist changes). Background work reports here, not as Em chat.
- **Checklist.** A started job becomes a checklist step (`waiting`, with its job id). With no task open, a one-step "Research: …" task is created. The step ticks when the job finishes.
- **Delivery.** The runtime does not place a finished job on the board itself. `GET /api/muse/jobs?surfaceId=` hands the window the finished job's canvas ops; the window runs them through the canvas action executor (new items directly, changes to existing items behind the inline Apply), acks them with `POST /api/muse/jobs/ack`, and merges only the new shapes into the board mark (`POST /api/muse/board-mark` with `merge`). Page capture uses that same rule: Em's `capture_page` tool places the tray through the open window, and `a6 capture` does too when this process is already listening (`POST /api/muse/jobs/place`). A command-line write of a board file is only for when A6 is closed, and only for a board id that already exists under `canvases/`. The recipe and research templates sign their work "by A6" ("Prepared by A6", "Research by A6", "Recipe by A6", "Extracted by A6", "Daily briefing"). On the way out, `src/runtime/em-labels.js` renames the old "Muse" bylines on jobs stored before that change to the same words; saved boards are not migrated. `GET /api/muse/jobs/ready` feeds the sidebar badges; with `launch=1` it also returns the one launch reminder.

Job state is app-data (a rebuildable working state). The report becomes a vault file once it is on the board.

### Schedules (recipes such as the morning briefing)

A schedule is user intent, so it lives in the vault: `.a6/schedules.json`, plain JSON with one entry per schedule (`id`, a human `when` line, `enabled`, a five-field `schedule` cron, the `timezone` of the machine it was set up on, and `params`). Custom recipe definitions and drafts sit in the same file. It survives a deleted app-data folder and syncs with the vault. What already ran (`runs`), the per-day locks (`recipe-run:*`) and the jobs stay in app-data.

- **Adapter.** The shared recipe store (`server/agent-v2/recipes/recipeStore.js`) keeps one document under `recipes:local`. `src/runtime/vault-kv.js` splits it at the host boundary: enrollments, custom recipes and drafts go to the vault file, `runs` to app-data. A write that changed only runs leaves the vault file alone, so a run marked in the background never puts back a schedule the person just turned off. `recipes:users` includes `local` whenever the vault file has a schedule, so a rebuilt app-data folder still finds it. A file that is not valid JSON is read as empty and never overwritten. `canvas:local:<board>` reads that board's vault file (read-only) so a second run on the same day updates its card instead of stacking a new one.
- **Scan.** The job runner scans with the shared `scanDueRecipes` once after its launch catch-up and then every minute, only while it holds `jobs.lease`. A due schedule becomes a normal queued job on that day's daily board (`daily-YYYY-MM-DD`); `MUSE_JOBS_WORKFLOW_DISABLED` defaults to true locally so shared code queues instead of running inline.
- **When.** The shared rule is "today, once, if the time has passed and it has not run". A schedule missed while A6 was closed runs once when A6 next opens that day; earlier days are not backfilled. A schedule set up after today's time starts on the next scheduled day. A failed scheduled run is not retried the same day.
- **Em.** Recipe tool calls go through `src/runtime/local-schedules.js`: the time zone is the machine's, `enable` starts no extra run unless Em asks for one, and the result carries the stored wording (`scheduleText`, `nextRun`, `confirm`). Em can list and turn schedules off with the recipe tools.
- **Delivery.** Same path as research reports: badge, one Em panel line ("Your scheduled “Morning Briefing” is ready."), a Mac notification when A6 is not in front, and one reminder on the next launch.

### Diagnostics (Help improve A6)

Off by default. When the person turns it on in Settings, `src/sync/diagnostics.js` sends new turn-journal and rating rows every 15 minutes to A6 Beta (`POST /api/diagnostics/ingest`), which writes them to the LangSmith project `A6-local`. It sends timings, tool names, counts, short errors, redacted error reports, and ratings with notes. It never sends board content, chat text, Em's replies, paths, or keys. Window, runtime and Electron errors are written to app-data `errors.jsonl` and `a6.log` whether or not sharing is on. Rules: [Tracing and diagnostics](TRACING.md).

### Feedback & trace sharing (full turns)

Off by default. When the person turns it on in Settings → Privacy and Feedback, `src/runtime/em-trace.js` records each Em turn in full (the prompt, every model call, every tool call with its arguments and result, and the reply) and posts it to A6 Beta (`POST /api/traces/ingest`) when the turn ends. A6 Beta forwards it to the LangSmith project `A6-local-traces` with its own key; A6-local holds none. Pictures are replaced by their size and fields named like a key are dropped. A turn that cannot be sent changes nothing for the person. Details: [TRACING.md](TRACING.md).

### Cloud backup to A6 Beta

Users asked for local and cloud together. Settings → Cloud backup copies the vault's boards to hosted A6 Beta every night, one way. The vault stays the source of truth: Beta is never read back into it, and nothing on Beta is deleted.

- **Connect.** "Connect to A6 Beta" registers A6 with Beta's OAuth server as an app on this machine (redirect `http://127.0.0.1:<port>/api/cloud/callback`, PKCE), opens the sign-in in the browser and asks for `boards:sync`. Beta grants that scope only to loopback redirects. Tokens go to app-data `cloud-auth.json` (mode 600), never the vault; refresh tokens rotate (`src/sync/cloud-auth.js`). The Allow page opens on the host Beta advertises in its OAuth metadata: the login host and the Allow host must be the same site, or the browser loops.
- **When.** The job runner's minute scan (lease holder only) runs it once a day after 03:30 local; a Mac that was closed or asleep catches up on the next scan after launch. "Back up now" runs it on demand. One run at a time per vault. Off with `A6_CLOUD_BACKUP=0`; the nightly switch is in Settings.
- **What.** Canvases (home, daily, project; archived boards skipped), the images they use, and each board's Em chat. Memory and comment pins stay local. Ids: `productCanvasId`.
- **Chat.** The chat goes wherever the board landed, Beta's own board or the "(from Mac)" copy. Beta keeps a chat someone continued there. A chat that fails to upload does not fail the board backup; it is tried again next run.
- **How** (`src/sync/cloud-push.js`). A board whose file hash matches the last push is skipped. Otherwise each `a6-asset://{sha256}` image goes to `POST /api/sync/push-asset` once (Beta checks the hash; too large means the board goes up without it), the refs are rewritten to the Blob URL, and the board goes to `POST /api/sync/push-board` with the Beta `updatedAt` from the last push.
- **Beta decides.** Missing: created. Unchanged since our last push: updated. Changed on Beta (or never pushed from this Mac but already there): Beta keeps its board and the Mac version lands beside it as project `from-mac-{id}`, "… (from Mac)". A project deleted on Beta is skipped.
- **State.** App-data `cloud-sync.json`: per board the pushed hash, Beta `updatedAt`, outcome; uploaded image URLs; the nightly setting; the last run, which Settings shows as one line ("Last backup today 03:30 · 12 boards · 1 side copy"). Losing it means the next run re-sends everything, and Beta's rules keep that safe.
- **Dry run.** `a6 sync --dry-run [--remote file.json]` plans without sending, reading Beta through the hosted MCP tool `a6_list_boards` (`A6_BETA_MCP_URL`, `A6_BETA_TOKEN`) or a saved listing.
- **Beta.** `A6_BETA_ORIGIN` (default `https://a-6.org`). The Beta routes are off until `A6_SYNC_PUSH_ENABLED=1` there.

## Canvas ink

Pen, highlighter, and eraser marks land exactly where the pointer put them. The layout engine (snapping, alignment guides, gutters, frame adoption, placement rules) helps when you move, resize, group, or edit a shape. It never touches the first mark.

- **Commit.** On pointer-up the stroke becomes a `draw` shape whose box is the points' bounds; points are stored relative to that box, with no snapping (`useInteraction.js`). The pixel eraser keeps the pieces it does not touch as new `draw` shapes in the same page positions (`utils/strokeEraser.js`).
- **Render.** `DrawShape` pins its `<svg>` to the box's top-left, out of layout flow. A shape box also carries text layout, so an inline `<svg>` sat on the text baseline and a flat stroke dropped ~15 px on commit.
- **Guard.** `tests/playwright/native-draw-flat-stroke-offset.spec.js` draws flat strokes with the pen and highlighter, erases through one, and checks the ink stays on the pointer line. A change to layout that moves ink fails it.

## Mind-map connectors

Mind-map and Flow connectors are not shapes. The canvas, PNG export, SVG export, and screen capture all draw them from `collectMindEdges` (`src/canvas-engine/rendering/mindEdgeGeometry.js`). A new export or capture path must call it too, or the curves go missing.

Mind-map edges and curved arrows bend by one rule, `curveHandle` (`src/canvas-engine/utils/curveHandle.js`). The handle is at least half the forward gap and never more than 3/4 of it, so close nodes do not kink.

## CLI

```
a6 init <folder>
a6 serve
a6 doctor
a6 doctor --rebuild | --reindex | --gc
a6 memory ls [--kind days|weeks] | show <YYYY-MM-DD|YYYY-Www> | rm <id> | export
a6 schedules ls | off <id> | on <id> | rm <id>
```

`a6 schedules` edits `.a6/schedules.json` directly; a running A6 picks the change up on its next minute scan.

`a6 doctor` warns if the vault sits in iCloud, Dropbox, OneDrive, or Google Drive (safe once WAL is out of the vault). `--gc` removes unused hashed assets only.
