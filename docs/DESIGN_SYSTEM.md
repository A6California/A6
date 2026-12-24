# A6 design system

Status: **current** (2026-09-27). Supersedes the earlier SF Pro exploration and the style parts of [BETA_DESKTOP_PARITY.md](BETA_DESKTOP_PARITY.md). A6-local leads; hosted Beta follows later.

Bar: a Mac app you would pick up from Linear, Things or Craft's shelf. Light mode only for now.

Tokens: [`src/styles/tokens.css`](../src/styles/tokens.css). Guard: `test/design-tokens.test.js`. Visual audit: the “A6 Design System Audit” canvas.

**Scope: A6's chrome only.** The top bar, sidebar, Em, notices, menus, the canvas toolbar and Settings. The user's artifacts on the canvas (notes, stickies, documents, research reports, images) keep their own styling: the system never restyles them, and `writing.css` and the shape styles in `canvas-engine.css` sit outside the guard on purpose.

**Two systems, one family (direction, 2026-09-29).** A6 will carry two design systems:
- **Chrome UI/UX system** (this file): the app around the work. Quiet, consistent, owned by A6.
- **Canvas user system** (next): the defaults and vocabulary for what users make on the canvas (notes, stickies, documents, reports, diagrams), expressive and user-controllable.

They share one set of primitives in `tokens.css` (palette, type families, the paper and ink family) so they feel related, but each has its own role tokens and its own rules. A chrome change never cascades into canvas content, and a canvas default never changes the chrome.

## Principles

1. **Serif is the conversation and opt-in writing.** Georgia (`--font-content`) sets what you write to Em, what Em writes back, the composer, Home Desk's editorial greeting, and notes that choose serif.
2. **Sans is the interface and navigation.** Inter (`--font-ui`) sets the top rail, board names in the sidebar, `⌘K` switcher and Home Desk cards, controls, labels, dates, status, settings, and every piece of information the app itself transmits.
3. **Yellow is reserved for key actions and active signals.** Buttons across Settings, modals, notices, and popovers stay neutral paper and ink (`--surface` + `--border`, or solid `--surface-inverse` when emphasized). Strong `--action` yellow marks only key user actions (Em Send, Em Apply/Approve, selected calendar day). Soft `--action-wash` marks active tools, active formatting buttons, active Em task steps, Ready badges, and ON toggle switches. Nothing decorative is yellow, and hover alone is never yellow. Navigation selection, open popover triggers, and filter chips use quiet grey (`--surface-active`), never yellow.
4. **Chrome is paper and ink.** Neutral surfaces, three ink levels, hairline borders. Color belongs to the user's boards and images.
5. **Hands off the user's artifacts.** Chrome changes never change how notes, documents or reports on the canvas look. Their styling evolves separately, as its own decision. Text selection counts: `--selection-bg` (action yellow) is for the chrome; inside notes, selection follows the macOS model: system blue `#007AFF` at 30% over the note with the ink unchanged (on white this is exactly macOS's default `#B3D7FF`), because a yellow selection disappears on a yellow sticky.
6. **One token per decision.** Components read role tokens (`--surface-chrome`, `--text-secondary`, `--action`), never primitives (`--paper-100`) and never literals. A new value means a new token here first.
7. **Every control has four states:** rest, hover, pressed/selected, focus-visible (`--focus-ring`). Keyboard focus is always visible; mouse focus never draws a ring.
8. **Blue is the canvas's.** `--canvas-selected` (`#1971C2`) marks selected canvas objects, drag-select marquees, resize/endpoint handles, crop/framing mode, and connector targets only. Chrome never uses it.
9. **Links are colored text, not underlines.** `--link` is burnt amber (`#A85A00`): the action yellow darkened until it reads as text, and nudged toward orange so it keeps its chroma instead of going olive. It holds 5.1:1 on white, 4.6:1 on paper and 3.4:1 against body ink, so color alone marks it. It stays clear of the canvas-selection orange (hue 58 vs 41). The underline appears only on hover and keyboard focus. This applies to links in the chrome and in Em's replies; links inside canvas documents are the user's content and keep their own style.

## Tokens

### Type

| Role | Token | Size / leading | Weight | Used for |
| --- | --- | --- | --- | --- |
| UI | `--text-2xs` | 11 / 14 | 400–600 | badges, shortcuts, tooltips, banners, save status |
| UI | `--text-xs` | 12 / 16 | 400–500 | section labels, meta, traces, task card, Em header |
| UI | `--text-ui` | 13 / 18 | 400–500 | menus, toasts, top-chrome title, compact forms |
| UI | `--text-sm` | 14 / 20 | 400 | helper text, subtitles, New Board |
| UI | `--text-base` | 16 / 24 | 400–500 | page-size form controls |
| UI | `--text-md` | 18 / 26 | 500 | section heads |
| UI | `--text-lg` | 22 / 28 | 600 | dialog titles (Settings) |
| UI | `--text-xl` | 28 / 34 | 600 | page titles |
| Content | `--content-xs` | 15 / 20 | 400 | a name in the chrome: the top-bar place title |
| Content | `--content-sm` | 16 / 1.55 | 400 | the conversation and composer (composer leading 23px so the field sizes in whole lines) |
| Content | `--content-md` | 17 / 1.4 | 400 | board names |

Weights: Inter ships 400, 500, 600, 700 (+ italics). Nothing else is requested. Uppercase section labels use `--tracking-wide`; small quiet labels use `--tracking-label`.

### Color roles

| Group | Tokens |
| --- | --- |
| Surfaces | `--surface-canvas`, `--surface-chrome`, `--surface`, `--surface-sunken` (your bubble), `--surface-inverse` (toast, tooltip), `--surface-hover`, `--surface-active`, `--surface-pressed`, `--scrim`, `--scrim-modal` + `--scrim-modal-blur` (behind Settings) |
| Ink | `--text-primary`, `--text-secondary`, `--text-tertiary`, `--text-placeholder`, `--text-inverse`, `--text-inverse-muted` |
| Lines | `--divider` (pane edges), `--border`, `--border-strong` |
| Action | `--action`, `--action-hover`, `--action-text`, `--action-wash`, `--focus-ring`, `--selection-bg` |
| Links | `--link` (deep ochre, `--ochre-700`) |
| Status | `--status-error`, `--status-warn`, `--status-ok` each with `-bg` / `-border` where a banner needs them, plus `-on-inverse` for toasts |
| Data | `--has-data` (saved-content underline) |
| Canvas | `--canvas-selected`, `--canvas-selected-light` |

### Space, shape, elevation, motion

- Space: `--space-1..8` = 4, 8, 12, 16, 20, 24, 32.
- Radius: `--radius-xs` 6 (icon buttons, row actions, tooltips) · `--radius-sm` 8 (rows, menus, toasts, banners) · `--radius-md` 12 (cards, inputs, buttons, bubbles) · `--radius-lg` 18 (composer, settings card) · `--radius-pill`.
- Elevation: `--shadow-sm/md/lg`, `--shadow-menu`, `--shadow-banner`, `--shadow-toast`, `--shadow-modal`.
- Motion: `--duration-fast` 150ms for hover/press, `--duration-normal` 250ms for panels. Respect `prefers-reduced-motion`.
- Layout: chrome row 44, pane header 40, row 28, icon button 28, controls 32 (28 compact), sidebar 220, Em 360.

## Components

### Scrollbars
All local surfaces use `src/styles/scrollbars.css`: a rounded 6px neutral thumb
inside a transparent 10px gutter, with no painted track, arrows, or corner.
The native track is inset 12px at each end to clear rounded surface corners.
Hover and dragging strengthen the thumb using the shared `--scrollbar-*` tokens.
Firefox uses its native thin scrollbar with the same colors. Document scroll
chrome uses the same thumb tokens and keeps its wider invisible pointer target.

### Top chrome
Single 44px top rail shared across the left sidebar, the Notes pane header, and the Em pane header (no dead 44px strip above docked panes). Icon buttons are 28×28, `--radius-sm`, 16px icon at stroke 1.65, `--text-secondary`; hover `--surface-hover` + primary ink; open panel `--surface-active`; pressed `--surface-pressed`. Left: sidebar toggle (`panel-left`) + place title (`Inter`, `--text-ui` 13px weight 500, `--text-primary` — matching `Notes › Board journal` and `Em` on the same 44px baseline). Right: quiet labeled `Notes` pill with warm-orange `book-open` call-out icon (`--writing-accent`), hairline divider, then monochrome `Settings` (`settings-2`) and `Em` (`panel-right`).

### Sidebar
- Board rows: Inter (`--font-ui`) `--text-ui` (13px), height 30px, `--radius-sm` (weight 500 when selected). Hover uses `--surface-hover`; selected uses quiet grey `--surface-active`. Rename input stays Inter with `--focus-ring`.
- Row actions (pin, archive): 24px, `--radius-xs`, appear on hover or keyboard focus-within.
- Activity indicator: a simple 6px `--action` yellow dot marks any board needing attention (changes ready to land, approval waiting, unread Em reply, or ready background result) with detail on hover; a quiet 6px `--text-tertiary` breathing dot marks a board where Em is actively working. When the sidebar is collapsed and another board needs attention, the same 6px `--action` dot sits on the top-bar sidebar toggle.
- **Yellow washes keep air:** a pill or highlight gets at least 4px above and below its text.
- Calendar: interface, so Inter `--text-xs` tabular numerals in 28px circles. Hover `--surface-hover`. Today: `--surface` circle with hairline `--border`. Selected: `--action`. Saved content: `--has-data` underline. Result ready: 5px `--action` dot.
- Month header: `--text-xs`, `--text-tertiary`. Month arrows are icon buttons.
- New board, Search, and Home are controls: Inter `--text-ui` (13px), `--text-primary`, hover `--surface-hover`, with a crisp `<kbd>` chip for `⌘K`.
- **Narrow windows (< 1024px):** opening Em or Notes auto-collapses the sidebar (and opening the sidebar auto-collapses Em and Notes), so the canvas keeps room for the toolbar and notices at the 880 × 560 minimum Mac window.

### Em panel
- Header: 44px single top rail matching the window chrome; Em's flower mark (16px, `--text-primary`) in front of “Em” at `--text-ui` (13px) weight 500, `--text-primary`. The panel header is the one place the flower lives; toggles use panel icons.
- Your message: `--surface-sunken`, `--radius-md` with subtle tail corner (`--radius-xs`), Georgia `--content-sm`, max 80%.
- Em's reply: no bubble, Georgia `--content-sm`. Markdown headings stay at body size, weight 600. Links: `--link` text, underline on hover/focus. Code: `--font-mono` at `--text-ui`.
- Actions & reactions: hover reveals a quiet, centered, borderless action row below the message. Five 2.1px duotone reaction glyphs (`up`, `down`, `heart`, `idea`, `check`) live in a compact floating tray and land as grounded white-paper capsules (`--surface`, `--border`, `--shadow-sm`) tucked onto your bubble corner or directly under the left edge of Em's text.
- Traces (Em's working lines, summary toggle, expanded list, missed edits): Inter `--text-xs`, secondary for live, tertiary for past.
- Composer: `--surface`, `--border`, `--radius-md`, `--shadow-sm`, Georgia `--content-sm` (33px resting height growing to 8 lines); focus lifts with `--border-strong` + `--shadow-md`. Context chips wear color-coded call-out icons (`book-open` warm orange for Notes, pointer blue for selection). Send is a 28px circle (neutral `--surface-active` when idle, `--action` yellow when ready); Stop is an ink circle.
- Approval: Apply is an `--action` pill; Cancel is quiet text.

Em's chrome is the panel, the task card, and the composer. Do not port hosted Beta's old status tray.

### Task bar (Em's plan)
Docked as a calm collapsible bar under the Em header so the conversation and composer stay unobstructed. Transparent strip on the panel surface, `--border`, `--radius-md`, Inter `--text-xs`. Collapsed by default into one row (status glyph, headline, compact step/job progress, quick `Stop` while running, and chevron toggle). Expanding reveals the step drawer below a hairline divider: step rows are 26px (5px vertical padding) so the active step's `--action-wash` never touches its text. Steps: done = check, tertiary; active = circle-dot on `--action-wash`, with Skip; running job = spinner + tag; waiting/blocked = pause + tag; skipped = chevron + tag; pending = empty circle. Queued messages: dashed `--border-strong`. Arrivals: one quiet line each.

### Notices (toasts and banners)
Every temporal message lives in one place, in one style, and can be dismissed.
- **Place:** one stack, top-center of the visible canvas, just under the chrome row (`--app-chrome-height` + `--space-2`). It re-centers when a pane opens, closes or resizes, and never covers the sidebar, Em, or the toolbar. Newest last, `--space-2` apart.
- **Shape:** 36px row, `--radius-sm`, 1px border, `--shadow-banner`. Title `--text-xs` weight 500; detail inline in weight 400 `--text-secondary`.
- **Kinds:** info = `--surface` + `--border`; success adds a 6px `--status-ok` dot; warning and error use their status `-bg` / `-border` / ink with a dot.
- **Controls:** the emphasized next step is a neutral `--surface-inverse` pill; other actions (Pull latest) are `--surface` pills in the notice's ink. Every notice has a 24px Dismiss (×). Hover or focus pauses the timer. `role="status"`, or `role="alert"` for errors.
- The sync-conflict and runtime-down banners are notices in this stack. There is no dark toast.

### Save status
Saving is silent on A6 local: files are the source of truth and saving is expected, so there is no “Saved” or “Pulled” flash. Only problems speak. A conflict is a notice in the stack; a failed save shows in the bottom-left corner of the window, above every pane, vertically centered on the canvas toolbar's midline, `--text-2xs` weight 500 in its status color.

### Canvas toolbar
A floating 44px pill (`--app-chrome-height`) that never wraps. Grouped tools (Pointer / Hand / Comment, Pen / Highlighter / Eraser, Card / Sticky / Document) use explicit split-chevron triggers instead of hidden tap-to-rotate; clicking an active group icon or its chevron opens a calm popover (`--surface`, `--border`, `--radius-md`, `--shadow-menu`, 12px above the pill). The Ink popover combines the Pen / Highlighter / Eraser switcher with color swatches, eraser mode, and visual stroke-weight dots; the Zoom popover pairs a top `– / % / +` stepper with a 5-preset strip and single-line fit/grid actions. Pressing Escape closes any open popover without resetting the active tool. On a narrow canvas, Mind map, Text, Image, Marks, Ink, and then Style move into **More**, in that order. Pointer, More, and zoom always stay on the bar.

### Note editing (artifact-side rules)
These keep the user's notes stable while chrome changes. There is no page-wide `box-sizing: border-box`, so a note editor with `width: 100%` and padding sets `border-box` on itself, or it draws wider than the note and the line scrolls sideways. Stickies use equal 31px side padding so centered text sits on the note's center. Cards keep a wider left inset (28px left, 20px right).

### Notes pane (the note itself)
- **Font:** a note is set in the family it chose (`props.fontFamily`: `sans`, `serif`, `mono`). New docs and journals save `sans` (`--font-ui`). A note with no saved choice keeps the face it has always shown: stickies and older journals serif, docs, cards and text sans. The **Aa** switch at the start of the toolbar toggles Sans and Serif, shows "Aa" in the note's own family, and saves on the shape, so a doc on the board follows it.
- **Body:** `--writing-size` 16 / `--writing-leading` 1.6, the same as a doc on the board. Paragraphs `--space-3` apart. Line length caps at `--writing-measure` (600px, about 70 characters); focus mode centers that column.
- **Headings** use the interface scale at weight 600: H1 `--text-xl`/`--leading-xl`, H2 `--text-lg`, H3 `--text-md`. More space above than below: H1 `--space-8`/`--space-3`, H2 `--space-6`/`--space-2`, H3 `--space-5`/`--space-2`.
- **Edges:** the first block has no top margin and the last has no bottom margin, so the inset is `--space-5` on top and the sides and `--space-8` at the bottom. The crumb text, the note text and the list rows share one left edge (`--space-5`). The toolbar buttons line up with the crumb's hover box (`--space-4`).
- **Blocks:** quotes take the note's family in `--writing-quote-ink` (`--text-secondary`) with a `2.5px` `--writing-accent` left bar and `--space-4` inset. Inline code is `--font-mono` at `--writing-code-size` on `--writing-code-bg` (`--surface-active`). Code blocks are `--text-ui` on `--writing-pre-bg` (`--surface-chrome`), `--radius-sm`. Horizontal rules use `--writing-rule` (`--border`). A highlight is `--writing-highlight` (`--yellow-400`, `#f6d45a`): the action yellow 3.5% lighter and 2° less orange, so ink reads at 12.0:1 instead of 11.1:1. Text blocks on the board, white paper cards, documents, and their PNG and SVG exports use the same yellow (`TEXT_HIGHLIGHT` in `exportHighlightBar.js`). Document typographic accents (filled theme-accent checkboxes with white checkmarks, list markers, doc links, underline accents, blockquote bars, research callouts) read `--writing-accent` (`--orange-600`, `#DF5003`) — completely independent of `--canvas-selected` blue so canvas selection never leaks into user documents and writing themes can override the `--writing-*` tokens cleanly in one layer. The placeholder is `--text-placeholder`. Selection is `--selection-note-bg` (principle 5).
- Canvas documents and the Notes pane share one source of truth (`src/components/writing/writing.css`, mirrored in `svgSerializer.js`), so headings (`28/22/18`), lists, to-do boxes, quotes, code blocks, rules, and links read identically on the board, in Notes, and in exports.

### Menus and tooltips
Context menu: `--surface`, `--border`, `--radius-sm`, `--shadow-menu`, items `--text-ui` in `--text-primary`, hover and focus `--surface-hover`, shortcuts `--text-2xs` tertiary, danger `--status-error`. Tooltip: `--surface-inverse`, `--text-2xs`, `--radius-xs`, shortcut in `--text-inverse-muted`.

### Settings
A wide modal: `--settings-modal-w` × `--settings-modal-h` (1180 × 820), shrinking to fit the 880 × 560 minimum Mac window. `--radius-lg`, `--shadow-modal`. The backdrop is `--scrim-modal` (`rgba(0, 0, 0, 0.45)`) with a `--scrim-modal-blur` (2px) blur, so the sidebar and canvas behind read as out of reach. Clicking the scrim closes Settings; a drag that starts inside does not. The page behind is inert while Settings is open (native `showModal()`).
- **Nav (left):** `--settings-nav-w` 260, full height, `--surface-chrome`, hairline right edge. A visible "Settings" title (`--text-lg` 600), then a search field (32px, `--surface`, `--border`, `--radius-sm`, ⌘F). Items are 36px rows, `--radius-md`, 16px icon at stroke 1.6, `--text-sm`; the selected page is grey `--surface-active` with weight 500 — never yellow. Group labels `--text-ui` tertiary. Version line at the bottom, `--text-2xs` tertiary.
- **Pane (right):** `--surface`, padding 56 / 56 / 32 (32 in the smallest window), content centered at max `--settings-pane-max` 760. Page title Inter `--text-xl` 600 with one lead line in `--text-sm` secondary. Section heads `--text-base` 600, 48px above, 12px over their card.
- **Card:** a section's rows sit in one card: hairline `--border`, `--radius-lg`, 20px side padding.
- **Row:** label `--text-base` 500 and description `--text-sm` secondary on the left; one control on the right (32px, `--radius-md`), at most `--settings-control-w` 240. Min height `--settings-row-min-h` 64, hairline `--divider` between rows inside the card. A row opened by search or a deep link flashes `--action-wash`.
- **Controls:** Switch (`--switch-w` × `--switch-h`, off `--surface-pressed`, on soft `--action-wash` with hairline `--action` border); select, text fields and buttons 32 (`--control-h`), `--text-sm`, `--radius-md`; buttons stay neutral (`--surface` with `--border`, or solid `--surface-inverse` when emphasized); quiet buttons are text only.
- **One save rule:** switches and menus save when you change them; text saves on Enter or blur and shows a quiet "Saved"; keys save with their own Save button and then read "Saved" + Replace.
- **Registry:** pages and setting ids, labels, descriptions and search keywords live in `src/settings/registry.js`. Components: `src/components/settings/` (`SettingsShell`, `SettingsRow`, `controls`). Deep links: `openSettings('em.openrouterKey')` or `/settings/<id>`.

## Proof

Design PRs attach before/after shots. Capture them with:

```bash
A6_PROOF_DIR=docs/proof/<name> npx playwright test design-system-proof
```

`npm test` includes the token guard; run it before pushing.
