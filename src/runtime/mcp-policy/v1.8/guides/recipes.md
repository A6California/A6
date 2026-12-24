# Recipes

Source: the `compose` op in the `change_board` tool description (Em trim, step 3: the recipes `execute_canvas_program`'s `composeRecipe` builds) and server/agent-v2/layout/recipes/ (A6-587), forked for outside agents.

A recipe is one call for a board A6 already knows how to lay out. You name what it is about, in the person's words. A6 picks every size, gap, colour and position on its board tokens, and the board stays live: add a line and the set grows, every member stays the same size and lined up.

| The ask | `recipe` |
| --- | --- |
| A trip by day, a plan, a roadmap, anything in order along time | `timeline` |
| Effort / impact, urgent / important, risk / reward: any 2×2 | `matrix` |
| Phone screens, a login flow, a wireframe | `screens` |
| A customer or user journey: stages along the top, lanes such as Does / Feels / Pain point down the side | `journey` |

## The call

One `change_board` change: `{ "op": "compose", "recipe": "<id>", "inputs": { … }, "style"?: { … } }`. It can share the call with the rest of the step (a note beside the board, an arrow to it: give the compose a `ref`), and the whole call is one undo. Give `x` and `y` only when the exact place matters; otherwise A6 finds free space.

## Inputs

**timeline**

```
{ title, steps: [{ label, date?, items: [text | { text, tag }], emphasis? }], tags?: { <tag>: "<colour word>" } }
```

A tagged item (a travel leg) is a chip in its tag's colour, the same on every step. Name the colour in `tags` with a word (`"blue"`); without one, A6 gives each tag the next free colour. `emphasis: true` marks one step at most.

**matrix**

```
{ title, x: { label, low, high }, y: { label, low, high },
  items: [{ text, x: "low" | "high", y: "low" | "high" }],
  highlight?: "top-left" | "top-right" | "bottom-left" | "bottom-right" | "none",
  titles?: { "top-left": "Do first", … } }
```

You place each item on the axes; A6 sorts it into its quadrant. High `y` is on top and low `x` on the left. The quick wins (top-left) get the emphasis unless `highlight` names another quadrant or `"none"`.

**screens**

```
{ title?, screens: [{ name, title?, parts: [
    { field, hint?, secure? } | { button, primary?, to? } | { link, to? } | { divider } | { text } ] }] }
```

Each screen is a phone with its name above. One button per screen is the primary (the one marked, else the last). `to: "<screen name>"` on a button or link draws the arrow to that screen.

**journey**

```
{ title, subtitle?, lanes: ["Does", "Feels", "Pain point"],
  stages: [{ label, cells: { <lane>: text } | [text per lane], focus?, tag? }],
  opportunities?: { <stage label>: text }, laneColors?: { <lane>: "<colour word>" } }
```

Each stage is a column; A6 numbers the headers ("1 Discover") and draws the arrows between them. Each lane is one strip, every cell the same height across stages, in the lane's colour (Does blue, Feels yellow, Pain point red unless `laneColors` names another word). One stage at most has `focus: true`: an outline around its column, and its `tag` ("Biggest drop-off") above it. `opportunities` adds an Opportunity lane, with cells only where you give one. Without `lanes`, A6 uses the lane names the cells use, else Does / Feels / Pain point. Up to 8 stages and 4 lanes.

## Example

```json
{ "board": "<board id>", "goal": "Trip timeline",
  "changes": [{ "op": "compose", "recipe": "timeline", "inputs": {
    "title": "Five days in Norway", "tags": { "travel": "blue" },
    "steps": [
      { "label": "Day 1", "items": [{ "text": "Fly Oslo to Bergen", "tag": "travel" }, "Check in at the harbour hotel"] },
      { "label": "Day 2", "items": ["Fløyen funicular", "Fish market lunch"] },
      { "label": "Day 3", "emphasis": true, "items": ["Bryggen walk", "KODE art museums"] } ] } }] }
```

A journey map, one change:

```json
{ "op": "compose", "recipe": "journey", "inputs": {
  "title": "Meal kit customer journey", "lanes": ["Does", "Feels", "Pain point"],
  "stages": [
    { "label": "Discover", "cells": { "Does": "Sees an ad from a friend", "Feels": "Curious", "Pain point": "Unsure what is in a box" } },
    { "label": "Sign up", "cells": { "Does": "Picks a plan and diet", "Feels": "Hopeful", "Pain point": "Too many plan options" } },
    { "label": "First box", "focus": true, "tag": "Biggest drop-off",
      "cells": { "Does": "Cooks the first meal", "Feels": "Rushed", "Pain point": "Recipes take longer than promised" } },
    { "label": "Reorder", "cells": { "Does": "Skips or keeps the next week", "Feels": "On the fence", "Pain point": "Skip is hard to find" } } ],
  "opportunities": { "First box": "A 20-minute first-week menu" } } }
```

## Follow-ups

The receipt names every part: "Day 3", "Travel: Fly Oslo to Bergen", "Log in button", the quadrant headings, "Stage 3 · First box", "Pain point · First box". Then:

- A small change (words, one colour, one item): edit by name with one `change_board` call, as in the playbook.
- A change to the content: compose it again with `replace: "<board name or id>"` and only the inputs that change. They merge over the stored inputs key by key, so send a whole list (`steps`, `items`, `screens`, `stages`) when you change it. Parts keep their ids, and the person's `style` stays.

## Colours and the person's look

- Colours are words (`blue`, `orange`, `teal`…) and the emphasis is a role (`emphasis`, `highlight`, `primary`), never hex you made up.
- What the person wants it to look like goes in `style`: `emphasis` (hex), `palette` (category name → hex, or a list of hex), `font` (`"rule"`, `"sans"`, `"serif"`), `fills` (`surface`, `paper`, `ink`, `white`, `rule` → hex), `density` (`"airy"`, `"normal"`, `"compact"`), `type` (step → px). Precedence: what they ask this turn, then what they asked earlier on this board (A6 stores it), then a saved style card, then the recipe's defaults.
- Their look wins even when it lowers contrast. The receipt then warns once ("Kept the colours you asked for, but … below AA contrast"); tell the person once, and leave their colours.
- An unknown key or a bad value comes back as a note in the receipt and the rest still builds.
