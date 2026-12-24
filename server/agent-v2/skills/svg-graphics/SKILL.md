---
name: svg-graphics
description: "Draw one cohesive SVG picture: editorial infographics (editorial data spreads, comparative fact-boxes, visual explainers, annotated schematics), Tufte-style data graphics, models and diagrams, book-plate or linocut illustration, covers, marks and icons. Not for notes to move, pasted Mermaid or photos."
---

# SVG graphics

An SVG item is one cohesive vector picture: `change_board` create with `type: "svg"` and
`source` (the full `<svg>` markup). Draw it like a good print editor and book designer: few
marks, each one earning its place.

## Override precedence

Defaults are easy to override and must never fight a user's requested look. Resolve every
visual decision in this order:

1. **What the user explicitly asks for this turn** (palette, medium, curves, mood, density).
2. **Local board visual context** (colors and visual style already on the open board).
3. **Saved user preference or vault style card.**
4. **A6 Editorial House Default** (below) when unsteered.

## When SVG wins

Use SVG for a picture that only works as a whole: editorial infographics (editorial data
spreads, comparative fact-boxes, visual explainers, annotated schematics), models (2×2s, rings,
Venn, loops, schematics), Tufte data graphics, editorial and book illustration, covers, visual
metaphors, icons and marks with variants.

Stay native when the pieces matter more: notes, cards, shapes and arrows the person will move
or edit; one `mermaid` item for Mermaid code; `composeLayout` (`compose-layout`) when the
person wants editable multi-block prose spreads with an embedded SVG chart;
`create_canvas_image` for photography, painterly work or texture. Never default to raster
image generation for text-heavy or data-heavy infographics.

## Taste bar

### A6 Editorial House Default (Monocle Architectural Ink + Single Accent)

When no other look or lineage is requested, draw in A6's editorial house register — quiet
architectural ink, warm stone tones, and **one** flat spot color on open warm paper:

- **Ground & visual quiet.** Transparent on `#FDFCFB` warm paper unless the piece is a cover,
  poster or framed plate. Never draw rectangular boxes or borders around every section, card,
  or small multiple — rely on generous open `#FDFCFB` paper, subtle figure/ground stone washes
  (`#F4F1EC` / `#F5F3F0`), and whisper `0.75px` hairlines (`#E6E2DC` / `#D9D6D1`).
- **Single-Accent Editorial Palette (no muted rainbows).**
  - **One primary accent:** **Brick `#B4361C`** (with `#F8E1D9` soft tint) for the hero value,
    key series, or focal callout.
  - **Warm Ink-to-Stone tonal ramp** for all supporting series, comparisons, and hierarchy:
    `#1A1917` primary ink, `#5E5955` muted ink (AA 6.5:1), `#9C968E` mid stone, `#CFCBC4` pale
    stone, `#EAE6DF` soft stone, plus `#F4F1EC` stone wash and `#E6E2DC` / `#D9D6D1` hairlines.
  - **Never stack 4 muted colors (Brick + Petrol + Pine + Brass) on one chart by default.**
    Extra print-ink hues — **Petrol `#2C5570`**, **Pine `#3B6E57`**, **Brass `#C9971A`**
    (`#FCEFC4` note tint), **Taupe `#8C8279`** — stay strictly opt-in when the user explicitly
    asks for extra hues.
- **Stroke & form craft.** Dual-weight ink (`0.75` construction/detail, `1.5` primary contour,
  `2.25` occasional anchor), flat unshaded shapes, optional slight print-register offset wit,
  crisp orthogonal/geometric alignment when architectural or diagrammatic, generous negative
  space, zero gradients, zero drop shadows, and zero generic Corporate-Memphis blobs or
  clip-art.

### Contextual lineages

When the ask calls for a specific register, pick the lineage that fits and hold to it — aligned
to the single-accent + Ink-to-Stone palette above unless the person asks otherwise:

- *Tufte data graphics & proportions.* High data-ink, zero chartjunk, zero gridlines, zero
  legends. Prefer **direct-labeled ranked horizontal bars, dot-dumbbells, slopegraphs, and
  Tufte small multiples** over pie charts, with tabular numerals placed directly on the data.
  Label start, peak and end values directly with their numbers, and name each series at its
  end (no key or legend line at all, not even a one-line dot key). Peak and trough look
  different (filled Brick `#B4361C` accent dot, open `#5E5955` muted dot). Whisper `0.75px`
  hairline rules (`#E6E2DC` / `#D9D6D1`), quiet ticks, row labels centred on their band,
  shared scale across small multiples, and no boxes around individual multiples. When the user
  explicitly asks for a pie chart, draw a **modern borderless tonal ring/pie**: Brick `#B4361C`
  hero slice + warm Ink-to-Stone tonal ramp (`#1A1917`, `#5E5955`, `#9C968E`, `#CFCBC4`,
  `#EAE6DF`), **zero outer ring border**, crisp `2px` `#FDFCFB` paper gaps between slices,
  **direct inline labels, and no separate legend**.
- *Book-plate, editorial covers & printed book illustration.* Confident figure and ground,
  classical proportion, generous margins. Clear weight contrast: `0.6–0.75` hairlines and
  hatching, `1.5` form, `2.25–2.5` the anchor. Secondary motifs sit in open fields or ring
  bands, never fused onto pointer tips. Negative space that means something.
- *Expressive B&W ink: linocut, spot and picture-book illustration.* Bold solid-ink (`#1A1917`)
  figure/ground silhouettes, crisp monoline contours, white carved marks that sit fully inside
  the ink, never stranded on paper. In a character sheet or creature grid, vary ear angle, head
  proportion, posture, whiskers and expression per figure with seeded jitter, so they read as a
  cast, not clones. Compute hatching and woodcut stripes as clipped, contour-following strokes
  of slightly varied length and spacing, or tapered carved paths; never a flat rectangular
  `<pattern>` swatch.
- *Minimal marks and icons.* `viewBox="0 0 24 24"` or `"0 0 48 48"` with explicit
  `width`/`height` (`80`, `96`). One stroke weight, optical centring, deliberate
  `stroke-linecap` and `stroke-linejoin`, the fewest primitives that read. Beside an existing
  icon, match its optical weight and bounding proportion first; equal gaps across the row, seed
  included.

## Editorial Infographics (Monocle Briefing)

For editorial data spreads, comparative fact-boxes, visual explainers and annotated schematics,
compose a quiet, borderless Swiss/Monocle print plate on open warm paper rather than a
dashboard or slide deck:

- **Structure.** Open `#FDFCFB` paper organized by alignment, whitespace, occasional `#F4F1EC`
  stone washes, and whisper `0.75px` `#E6E2DC` / `#D9D6D1` hairlines — never rectangular boxes
  around every section, card, or small multiple, and never rounded SaaS cards with drop
  shadows.
- **Typographic hierarchy (top to bottom).**
  1. Top ink rule (`1.25–1.5px`, `#1A1917`) + tracked uppercase sans kicker (`10–11px`,
     `+0.08em`, Brick `#B4361C` or `#5E5955`).
  2. Georgia serif headline (`tight` leading, `#1A1917`) + concise 1-line deck (`#5E5955`).
  3. Direct-labeled hero visual, chart (ranked horizontal bars, dot-dumbbell, slopegraph, or
     small multiples) or annotated schematic — single Brick `#B4361C` accent + Ink-to-Stone
     tonal ramp; zero legends; zero gridlines; direct numbers and series end-labels; tabular
     numerals (`font-variant-numeric: tabular-nums` or mono numerals for clean column
     alignment).
  4. Optional unboxed 2–4 column stat/takeaway strip separated only by vertical `0.75px`
     `#E6E2DC` / `#D9D6D1` hairlines (never card borders).
  5. Quiet bottom rule (`0.75px`, `#E6E2DC` / `#D9D6D1`) + muted source/byline (`#5E5955`,
     signed `by A6`).
- **Routing.**
  - Compute exact coordinates, scales, bars and grid divisions via `canvas_bash` + `js-exec`
    for data-heavy or bespoke visual infographics.
  - Use `composeLayout` (load `compose-layout`) when the user wants editable multi-block prose
    spreads with an embedded SVG chart.
  - Never default to raster image generation (`create_canvas_image`) for text-heavy or
    data-heavy infographics.

### Shared craft rules

**Type.** Display lettering (a wordmark, a monogram, a cover title) is drawn as shapes with
the kit's `lettering`. For labels: the SVG is drawn as an image, so web fonts never load. System stacks only:
serif `Georgia, 'Iowan Old Style', 'Times New Roman', serif`; sans `-apple-system,
BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif`; mono `'SF Mono', Menlo, Consolas,
monospace`. One family per graphic (or serif headlines with sans kickers / mono numerals in
editorial infographics), captions at least `10px`, `text-anchor` and `dominant-baseline` on
every label, 24–40 px outer padding, short labels.

**Lines never cut text.** Break a ring, axis, tick or arrow cleanly around each label, or
knock it out behind the text (`paint-order="stroke"`, `stroke="#FDFCFB"` or the plate's
paper, `stroke-width="6"`).

**Arrows and leader lines point; they do not touch.** A label's arrow starts a small gap from
its label and ends a small gap from the thing it points at, with the head (if it has one)
aimed at it. Both gaps are the same named value, about two to three line widths. A leader that
touches its label or runs into its target reads as part of the drawing, and feels crowded.

**What is attached sits in front.** A handle, a strap, a knob, a clip is its own object on
top of the body it is fixed to: draw it whole with a fill and paint it after the body, so no
line of the body shows through it.

**Rings and lines.** No two near-concentric rings or parallel strokes as decoration: an
accent arc shares the base ring's radius or replaces it. Draw hub discs on top of spoke and
rose endpoints so stubs never poke through.

**Refuse clip-art.** No rainbow gradients, heavy borders, crowded text, Corporate-Memphis blobs,
smiley, cloud or lightbulb clichés, or shadow soup. `<script>` and `<foreignObject>` are
stripped.

## Workflow

**Build it, do not type it.** Any graphic where things must meet, line up, repeat, mirror or
flow (a mark, a letterform, an icon, a chart, a figure) is a short program on the
construction kit. You choose the design; the kit does the geometry, so nothing is a guess.
Type markup directly only for a graphic with no shared points: one `change_board`
`{ op: "create", type: "svg", source: "<svg …>…</svg>" }`.
A plain script that glues markup strings together is still typing: it saves no program, so
the person gets no values to change and the next edit starts from raw markup. Write the kit
program (`.mjs`, ending in `stage(d)`), also for textures and patterns.

When the person wants words they can edit, leave them out of the SVG: draw the forms with
the kit and add each line of text as its own text item over the graphic.

1. `canvas_bash`: write the program with a heredoc and run it, one call:

```
cat > /canvases/_work/mark.mjs <<'EOF'
import { drawing, polygon, line, stage, INK } from '/canvases/_lib/svgkit.mjs'
// Sizes the person may want changed go at the top, each with a name.
const barTop = 215, barBottom = 235, accent = '#B4361C'
const inL = line([150, 260], [200, 150]), inR = line([250, 260], [200, 150])
const d = drawing({ width: 480, height: 300 })
d.part('A', polygon([[100, 260], [200, 40], [300, 260], inR.a, inR.b, inL.a]), { fill: INK })
// The crossbar ends are computed onto the A's inner edges: they cannot miss.
d.part('crossbar', polygon([inL.pointAtY(barTop), inR.pointAtY(barTop), inR.pointAtY(barBottom), inL.pointAtY(barBottom)]), { fill: accent })
stage(d, { goal: 'A6 mark' })
EOF
js-exec /canvases/_work/mark.mjs
```

2. `canvas_bash_apply`: the graphic lands, with its program saved inside it.

**Rules of construction.**
- A point two shapes share is computed once and used by both: `line(a, b).pointAtY(y)`,
  `meet(l1, l2)`, `nearest`, `crossings`, `mirrorX`. Never type the same place twice.
- One half, then `shape.mirrorX(axis)`: a face, a moth, a letter A are symmetrical by
  construction. A soft form (a face, a vase) is `symmetric`; a hard-edged geometric one (a
  wing, a crest, an arrow) is a `polygon` half, `mirrorX`, then `union`.
- Curves that flow are `smooth(points, { closed })`; name the real corners with
  `sharp: [index]` (an ear tip, a leaf point). Never join hand-typed curve pieces.
- A thing in front hides the thing behind: give it `fill: PAPER` (or its colour) and add it
  after. Line art is filled shapes with an ink stroke, painted back to front, not loose lines.
- Every part has a name a person would use (`crossbar`, `left-ear`, `wheel-rear`). It becomes
  the element's id, and the name the checker and the person point at.
- Repeats come from a loop over numbers (bars, spokes, ticks, a row of icons), never copied
  by hand.
- Things that sit together are placed with clearance you can name: a gap between a bird and a
  hill, a dot wider than the line it sits on, a set of icons in one shared box
  (`merge(parts).bounds()` gives a composite's box, to centre it in its cell).
- End every statement with `;` or start no line with `[` or `(`: the sandbox does not insert
  semicolons, and `const a = 1` followed by a line starting `[` fails with a confusing error.
- The sizes, weights, counts and colours a person might want changed are plain constants at
  the top, one clear name each (`const barTop = 215, accent = '#B4361C'`). The person sees
  exactly these as fields beside the graphic and can change them without you, so choose and
  name them for a designer: `neckRadius`, not `n2`. Every dimension that carries weight gets a
  name (line width, dot radius, bar width, ring thickness, gap), so "make it lighter" is a
  few values, not a hunt through the program.

**The kit, in short** (`/canvases/_lib/svgkit.mjs`; points are `[x, y]`). Most graphics need only these:
- Shapes: `polygon`, `polyline`, `circle`, `ellipse`, `rect`, `rounded`, `bar`, `arc`, `ring`, `smooth(points, { closed, sharp })`, `taper(points, widths)`.
- Points that are computed, not typed: `line(a, b)` (`.pointAtY`, `.pointAtX`), `meet(l1, l2)`, `nearest(shape, point)`, `crossings(a, b)`, `mid`, `polar`, `mirrorX`.
- Combining: `union`, `subtract`, `intersect`, `offset(shape, d)`, `merge`, `shape.mirrorX(x)`, `shape.and(other)`, `symmetric(half)`.
- Letters and texture: `lettering(string, { face, size, at })`, `hatch(shape, { gap, angle })`.
  Faces: `inter-400/700/900`, `poppins-500/700`, `space-grotesk-700`, `playfair-700/900`, `source-serif-400/700`, `jetbrains-mono-500`, and `architect-hand-400`, a plain upright hand like an architect's notes: use it for the labels of a sketch or a hand-drawn diagram, never an italic type face.
- Light and depth, when the person asks for it: a part's `fill` can be `radial(centre, r, stops, { focus })` or `linear(from, to, stops)`, and `shadow: { dx, dy, blur, opacity }` puts a soft shadow under it. Name the numbers at the top so they can be tuned. A flat graphic stays flat unless asked.
- Round things at an angle are built, not nudged: `disc(centre, r, { tilt, lean })` is a circle seen at an angle; `cylinder(centre, r, depth, { tilt, lean, near })` is a knob, dial or cup and answers `{ front, back, side, body }`. One `tilt` and one `lean` for every round part of the same object. For a box, `vanishing([[a, b], …])` on the edges that run the same way gives the point they should meet at and names the edge that is off; draw the next edge with `line(corner, point)`.
- Before any shading or any solid thing drawn at an angle, read two facts off the picture and write them as named values or a comment: **where the light comes from** (which edges are bright, which side of an inset is dark: the shadow in a recess lies on the side nearest the light, a contact shadow under a thing is short and crisp, a cast shadow is longer and soft) and **where the camera is** (which sides of the solid show and which are hidden; a face nearer the camera is drawn a little larger; a knob seen from above shows its top side, not its underside). Every shadow and every visible side then follows from those two, the same way everywhere.
- The drawing: `drawing({ width, height, intent })`, `d.part(name, shape, { fill, stroke, strokeWidth, intent })`, `d.text(...)`, `stage(d)`.

**Guides.** Each is a page in the sandbox. `cat` the one that fits before that kind of work; do not load them otherwise.
- `/canvases/_lib/guides/kit.md`: every helper with its arguments. Read when the short list above lacks what you need.
- `/canvases/_lib/guides/last-pass.md`: the illustrator's last pass. Read before calling a graphic of several parts done.
- `/canvases/_lib/guides/redraw.md`: redrawing a picture on the board as SVG: the five steps, true lines with nothing moved, how far to tidy. Before you redraw, recreate or vectorise a picture, make your first command one `cat` of this guide and the picture's study, `/canvases/_images/<image id>.measure.txt`, together (no `ls`, no checks first).
- `/canvases/_lib/guides/line-drawing.md`: a picture made of ink lines (stamp, crest, sketch, line illustration with fills): whole lines, the three line looks, solids.

**Change a kit-drawn graphic.** Its program is `/canvases/_computed/<id>.kit.mjs`. Change the
one value or part the person asked for, run it, apply: one call, and nothing else moves.

```
sed -i 's/barTop = 215/barTop = 222/' /canvases/_computed/<id>.kit.mjs && js-exec /canvases/_computed/<id>.kit.mjs
```

For a bigger change, `cat` the program, write the new one to the same path with a heredoc, and
run it. If the file opens with a note that the person edited the markup by hand, read the
`.svg` beside it and carry their changes into the program before you run it. Variations: one
program, a loop over the values that differ, `stage([…])`.

**Undo.** The person's own undo (Cmd+Z) takes back the last board change as one step; they
need nothing from you for that. When they ask you to go back after later changes ("as it was
before", "undo the dial"), do not rebuild from memory: the graphic's earlier programs sit beside
its program, newest first (`/canvases/_computed/<id>.kit.earlier-1.mjs` is the one before now,
`earlier-2` the one before that). Run the one they mean, then apply; that lands as a new undo
step of its own.

```
js-exec /canvases/_computed/<id>.kit.earlier-1.mjs
```

To take back one part and keep the rest, `diff` the earlier file against the current one, copy
just that part's lines or values back into the current program, and run that. If there is no
earlier file, say so and ask what to restore.

**Big graphics: work in chunks.** A graphic of more than a few parts (a crest, a character, a
scene, an icon set) is not drawn in one go, and one long call can time out and lose it all.
1. **Deconstruct and intend.** Name the chunks a designer would name (outer silhouette, head,
   eyes, each symbol, the branch) and write one line per chunk: what it is and what makes it
   read as that. Save it with `intent`.
2. **One file per piece, one call each**, under `/canvases/_work/`: `00-values.mjs` holds the
   kit import, every named value and `const d = drawing({ … })`; one file per chunk
   (`10-shade.mjs`, `20-arm.mjs`, …) holds a function that takes the box it sits in and adds
   its parts to `d`, with no import lines; `99-stage.mjs` holds `stage(d, { goal })`.
3. **Get each chunk right alone.** Run a study that draws only that chunk at 300–400 wide,
   look, fix. Inside a chunk nothing overlaps by accident: lines end where they meet (compute
   the point), a shape in front has a fill, thin marks keep a line's width of air.
4. **Compose.** Join and run them as one program, so the graphic keeps one program for later
   edits: `cat /canvases/_work/[0-9]*.mjs > /canvases/_work/lamp.mjs && js-exec /canvases/_work/lamp.mjs`.
   Line ends sit on the middle of the line they meet; paint back to front; check the seams.
   When a part is crowded or rough, rewrite only that chunk's file and join again.

**From a selected icon or SVG.** Call `observe_canvas({ shapeIds: [id] })` first. An icon
returns `iconSvg` (its exact Lucide markup, sized as drawn) and its `x`, `y`, `w`, `h`; an SVG
item returns its `source` (also `/canvases/_computed/<id>.svg` in `canvas_bash`).

- Modify an icon in place: one batch that deletes it and creates the `type: "svg"` at the same
  `x`, `y`, `w`, `h`. Explorations go `beside` it; the original stays.
- Modify an SVG item that has no kit program: `{ op: "update", id, source }`. Change only
  what was asked. If the change needs things to meet or line up, rebuild it as a kit program.

**Look before you say done.** Every SVG create or `source` update returns a `visualReceipt`.
Inspect it like a design director:
1. Any line, ring, axis or arrowhead touching a letter.
2. Clipped, colliding or misaligned labels, or captions too small.
3. Uneven gaps, dead space, or weight mismatch between a seed and its variants.
4. Motifs colliding with pointers, ticks, borders or stray stubs.

One defect is enough: make one focused polish pass (change the program, or
`{ op: "update", id, source }`) and check the new picture before replying.

The edit's answer also lists geometry `problem` lines with coordinates (a corner off an edge,
a line running through a shape, a soft corner in a curve). Fix each in the program by
computing the point, not by nudging the number.

**Handoff.** When it helps, say in one line: right-click → **Copy as SVG** pastes into Figma;
double-click or **Source** shows the code.
