# Using A6

After `npx a6 serve --vault ~/Documents/A6`, the browser opens the Desk at [http://127.0.0.1:7340/](http://127.0.0.1:7340/).

## Surfaces

| Link | What it is |
| --- | --- |
| **Home** (`/`) | The Desk: pick up recent work, see results waiting, find any board |
| **Inbox** (`/home`) | The old Home board (`canvases/home.json`). New vaults have none: it shows in the Desk, sidebar and ⌘K only once something is on it, and it pins and archives like any board. The file title stays Home; the window shows Inbox while the title is still that default |
| **Today** | Daily board for the current date (`canvases/daily/YYYY-MM-DD.json`) |
| **Project** | A named project board (`canvases/projects/{slug}.json`) |

The sidebar is a short jump list, not the library. Recent is the ten boards edited most recently, and a board with a result waiting rises to the top. Pinned shows five, then "N more". The open board keeps a row even when it is old or archived. The full list is the Desk's **All boards** or ⌘K.

A new vault opens with a short welcome on the Desk. It stays until three boards besides Welcome have something on them, or until **Hide welcome**.

Project page tabs are off by default. A one-page board hides them; a board that already has two or more pages still shows them. To turn them on for a session: `localStorage.setItem('a6:ff:projectPageTabs', '1')`.

The canvas works with no model key. Open **Muse** (side panel) when you want a thinking partner on the board. Add keys and pick conversation / vision models in **Settings**.

## Get the latest

Does not overwrite vault files. Always run `npm install` after pulling — new UI may add packages.

```bash
cd /path/to/A6-local
git checkout main
git pull --ff-only origin main
npm install
npx a6 serve --vault ~/Documents/A6
```

If pull refuses because you have local edits: `git stash -u`, pull, `git stash pop`, then `npm install`. See [User instructions](USER_FEEDBACK.md) for the standing recipes agents should copy.

The unsigned Mac app uses the same vault. Right-click Open until Apple Developer is renewed. Recipe: [User instructions](USER_FEEDBACK.md#mac-app-unsigned-first-pass). Why Electron, and how updates will work: [Desktop](DESKTOP.md).

`/canvas-bench` is a contributor fixture. It is not in the nav.

## Tools

Bottom toolbar: select, pan, draw, shape, note, document, image, text, connector. Double-click a note or document to edit. On a narrow canvas the toolbar never wraps; tools move into **More** instead.

A mind map is a tree. Map, Tree, and Roots grow one way; **Flow** is the layout where paths merge or loop. Click **+** to add a child. Drag **+** onto another node of the same map to draw a link arrow.

When Em (or an agent connected over MCP) adds several things at once, they arrive in a tray: one frame marked "Placed here for now", a section per group, everything aligned so you can drag pieces out. When the arrangement is right, right-click the tray (or anything in it) and choose **Keep this layout**: the same groups become a finished board with a title, a headed panel per group, and full text. Your items and edits stay; ⌘Z puts the tray back. Ask for something finished ("make an affinity map the team can read") and Em delivers that finish straight away.

PDF import places up to 30 pages as images and refuses a file over 50 MB. A password-protected or corrupt file shows a notice and adds nothing.

## Shortcuts

| Key | Action |
| --- | --- |
| V | Select |
| H | Pan |
| N | Note |
| T | Text |
| W | Document |
| A | Connector |
| Delete | Delete selected |
| ⌘/Ctrl+Z | Undo |
| ⌘/Ctrl+Shift+Z | Redo |
| ⌘/Ctrl+C / V / D | Copy / paste / duplicate |
| Space+drag | Pan |
| ⌘/Ctrl + scroll | Zoom |
| ? | List every shortcut (the list is built from the canvas's real keymap, `src/canvas-engine/shortcuts.js`) |
| Tab / Enter (mind map) | Add a child / a sibling and edit it (while typing a label, Tab finishes it) |

A shape you draw opens for its label at once, so type to name it. Double-click the board's name in the top bar to rename the board.

## Files

The vault folder is the source of truth. Camera and model keys stay in OS app-data. See [Architecture](ARCHITECTURE.md) if you want the layout.

## If something goes wrong

See [Troubleshooting](../README.md#troubleshooting) in the README.
