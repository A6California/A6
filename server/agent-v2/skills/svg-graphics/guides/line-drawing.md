# Redraw a line drawing

Read when the picture is ink line work: a stamp, a crest, an icon, a sketch, an illustration drawn in line with or without fills.

**A line drawing** (a stamp, a crest, an icon, ink line work) is redrawn from its centre
lines, not its outline. The outline trace is one connected shape you cannot take apart;
`const art = lines('/canvases/_images/<image id>.lines.json')` gives every stroke as its own
path down the middle of the ink, cut at each junction, plus `art.lineWidth`.

- The clean version, in one step: `d.part('ink', art.shape, { stroke: INK, strokeWidth:
  art.lineWidth, linecap: 'round', linejoin: 'round' })`. Heavier or lighter is `strokeWidth`.
- By weight: `art.pen(strokes)` sorts lines into the few weights the picture uses, heaviest
  first, each `{ width, shape }` to draw with a stroke: a bold outline, a regular line, a
  fine detail line. `art.inks` are the strokes by the colour they were drawn in (black line
  work, then a blue pen's notes). `art.dots` are small round blobs (a stipple's dots, an
  eye): `art.pen(art.dots)` draws them as round-capped strokes of no length.
- Chunks, in one call: `const { parts, rest } = art.assign({ eyes: box, flower: box, …,
  outline: wholeBox })` gives every stroke to exactly one named part (boxes are tried in the
  order written: small things first, the big thing around them last). Print `rest.length`
  and fix the boxes until it is 0. Draw each part with its own width:
  `d.part(name, parts[name].shape, { ...pen, strokeWidth: parts[name].width })`; a fine symbol
  inside a bold outline keeps its finer line.
- Symmetry, in one call: `art.symmetrical(parts.outline.strokes, axisX)` pairs each left
  stroke with its mirror twin, averages the two and returns both sides as one clean shape.
  Use it for every element that is mirrored (outline, wings, shield, brow, tail).
- Refine a chunk by replacing its strokes with construction: a circle for an eye ring,
  `smooth(points)` through a stroke's `shape.points()` thinned to a few, one half then
  `mirrorX` for a symmetrical drawing. Keep the traced strokes for the rest.
- Lines that should meet, end on each other: compute the point, so nothing overshoots or
  overlaps. `crossings(a, b)` finds where two shapes cross, curves included; `nearest(shape,
  point)` snaps a loose end onto a line; `meet` does two straight lines.
- A wobbly ring or arc is a circle: `fitCircle(stroke.shape.sample())` → `{ centre, r }`.
  `shape.sample(gap)` gives points along any stroke (`points()` gives only its few corners).
- Colour under the lines (an illustration drawn in line with flat fills): `art.fills` are the
  colour areas, each `{ name, colour, area, box, shape }` reaching to the **middle** of the
  lines around it. Paint them first, then `art.solids`, then the line work: no slivers of
  paper show beside a line, and a line that meets an area's edge ends on it.
- **Colour behind line art is a wash, not a fill of each gap.** An illustrator paints one
  loose shape per object behind the lines (a pigeon's blue, a dog's white) and lets the line
  work sit on top. Build it that way: one calm closed shape per object from its outer line
  (`art.gestures` of that object, the longest closed one, or `smooth` through a few points
  of its silhouette), in the object's one main colour, painted before the lines. It need not
  meet the lines exactly, only cover the object. Never colour the small cells between inner
  lines one by one: that reads as blotches.
- **Line weight.** `art.lineWidth` and each stroke's width already count the soft edge of the
  picture's lines. If the redraw still looks lighter than the picture, it is: raise the
  weight (`art.brush(strokes, { scale: 1.15 })` or a larger `strokeWidth`) until the zoom
  matches. Too thin is the usual error, never too heavy.
- Short strokes are part of the drawing (toes, lashes, a mouth corner): check each small
  chunk in a zoom for marks the study dropped, and draw them at the weight of the line they
  join, ending on its middle.
- A joined line that wrongly runs on from one thing into another (one leg into the other, a
  table post into its foot): `art.gestures(strokes, { stops: [[x, y]] })` with a point where
  the two things touch. Real corners in a line are kept (`corner`, 55 degrees by default).
- Solid areas of ink among the lines (a filled eye, a nose, a black patch) have no centre
  line: they are in `art.solids`, each `{ name, colour, area, box, shape }`. Paint them with a fill,
  each in its own `colour`.
- **True lines, in one call.** `art.true(strokes)` joins the pieces into whole lines and
  draws each true: a wobbly ring as one true circle or oval, a straight run as one straight
  line, a bend as one smooth curve, corners kept. Each is `{ name, kind, width, closed,
  shape }`, `kind` being `round`, `straight`, `curve` or `mixed`. The first version of a
  redraw is drawn this way (`art.pen(art.true(ink.strokes))`), so a ring is already a true
  circle there: reach for `fitCircle` only where one was missed. `art.gestures` (below)
  joins the same whole lines but keeps the hand's sway: use it where true lines are wrong,
  such as a face.
- By place: `art.inBox(box)` are the strokes whose middle lies in a box. `art.only(box, …)`
  and `art.except(box, …)` give the whole study (strokes, solids, fills, dots) with only,
  or without, what lies in those boxes: a neighbour's text or a note goes in one move.
- **Draw, do not trace.** The study cuts every line at every junction, so redrawing stroke by
  stroke gives a tracing: a hat brim or a leg comes out as short pieces, each bent where
  something behind it touches. A person drew those as one line. `art.gestures(strokes)` joins
  the pieces back into whole lines, longest first, each with one calm curve as its `shape`
  (the hand's sway stays; the bumps at junctions go). Work in this order:
  1. The primary lines first, each on its own: the longest gestures (a silhouette, a brim, a
     limb, a table edge). Nothing behind a primary line may put a kink in it.
  2. Then the lesser lines, each ending exactly on the primary line it meets
     (`nearest(primary.shape, end)`), never pushing it.
  3. Then the small expressive marks (eyes, mouth, hands), from the last pass below, not
     from the trace: a few pixels of trace cannot carry an expression.
- Pick the look the picture has, then start from the helper that gives it:
  - **Even, clean line** (a logo, an icon, a crest): `art.shape` with a stroke, as above.
  - **Straight-line geometry** (a faceted animal, a diagram, a low-poly mark): `const flat =
    art.straight(strokes, { axis })` cuts every stroke to its fewest straight pieces, makes
    corners that nearly coincide one shared point, lands loose ends on the line they stop
    beside and squares up near-upright and near-level pieces. Paint `flat.shape` with
    `linejoin: 'miter'`. For a mirrored drawing pass the left half's strokes and the axis,
    then `flat.shape.and(flat.shape.mirrorX(axis))`. `flat.corners` are the shared points.
  - **Hand-drawn ink** (a sketch, a woodcut, brush or pen lines that swell and thin):
    `art.brush(strokes)` gives filled ink that is as thick and thin along each stroke as the
    picture drew it, so a gill line still tapers to nothing. Paint it with a fill. Do not
    flatten hand-drawn work to one even width: the swell is the character.

A photograph of a stamp or a pen drawing traces as whole ink lines too (grain and shading are
read out), though its edges keep some of the paper's wobble: when the person wants it clean and
the mark is symmetrical or geometric, use the trace for positions and proportions and rebuild
the outlines with `symmetric`, `smooth`, `mirrorX` and circles, then lay the small traced
symbols on top.
