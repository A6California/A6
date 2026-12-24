# Groups and trays

Source: the staging-tray skill (server/agent-v2/skills/staging-tray/SKILL.md), forked for outside agents.

A tray is one frame with a section per group and a uniform grid in each section. A6 resolves every size, column, gutter and position. Use it for sorting many notes into groups (an affinity map, clusters, themes, keep/cut, a mood board) and for dropping three or more artifacts at once.

It has two finishes:

| Job | `finish` | Looks like |
| --- | --- | --- |
| Material the person will sort themselves; any ask that does not say | `provisional` (default) | A staging tray: "placed here for now", small section labels, short previews |
| Something finished to share or show | `committed` | A big title, one headed panel per group, groups laid out in a grid, full text that shrinks to fit |

Changed from v1.0: the example no longer passes `groupBy: "none"`, which removes the sections.

## How

One `execute_canvas_program` call with one `stageArtifacts` step:

```json
{
  "board": "<board id>",
  "goal": "Affinity map of interview notes",
  "program": {
    "version": 1,
    "steps": [{
      "op": "stageArtifacts",
      "title": "Interview notes: 6 themes",
      "finish": "committed",
      "items": [
        { "kind": "note", "text": "Lost a page after a sync conflict.", "section": "Trust in sync", "color": "blue" },
        { "kind": "note", "text": "Search only finds exact words.", "section": "Finding things again", "color": "violet" }
      ]
    }]
  }
}
```

- `section` names the group. Sections keep the order you first use them in.
- `color` per item: give each group its own colour word (`blue`, `violet`, `teal`…, the soft set in the playbook). Hex only when the person gives one. (Changed in v1.5, A6-587.)
- `kind`: `note` (sticky), `card` (wider, left-aligned, good for a full sentence), `document`, `text`, `image`, `shape`.
- In the provisional finish keep each item short: a tray cell is a preview, and long copy is clamped. In the committed finish the full text stays and the type shrinks to fit.
- Never pass `groupBy: "none"` when items have sections: it puts everything in one section.
- `title` says what the pile is, in the person's words.

## Rules

- Never pass coordinates (`x`, `y`, `w`, `h`) on items, and omit `origin` unless the person named a spot. A6 packs the tray into open space.
- Do not follow a tray with align, distribute or layout on its contents. The grid is already aligned.
- One tray per request. To revise it, pass `replaceFrameId` with the tray's frame id.
- The result carries `trayReview`. If `trayReview.ok` is false, fix what it names before you call the work done.
- To tidy items already on the board into a tray, pass their ids in `adopt` (they are moved and resized).

## Keep this

When the person settles on a provisional tray, keep it: one call turns it into the committed finish in place, and their items and edits stay.

```json
{ "board": "<board id>", "program": { "version": 1, "steps": [{ "op": "keepTray", "frameId": "<tray frame id>" }] } }
```

The person can do the same: right-click the tray, then Keep this layout.
