# Redraw a picture as SVG

Read when the person asks to recreate, vectorise or vary a picture on the board.

If a picture's `.measure.txt` says it cannot be studied, tell the person why and what to do in one line (it says both) **before** you redraw by eye. A redraw by eye is a reconstruction, looser than a traced one: say that too.

**Redraw the picture, in true lines.** A redraw is the same drawing, drawn well. There are
three ways to do it, and the plain ask means the middle one.

- *Traced*: every wobble kept. Only when the person asks for a faithful trace.
- *True lines* (the default): every thing stays **where it is, the size it is, the shape it
  is**. What changes is how it is drawn. A shaky ring becomes one true circle or oval at its
  own centre and size. A shaky edge becomes one straight line or one smooth curve
  (`smooth` through a few points, never the outline's every bump). A corner is two lines
  meeting at one computed point, sharp where the picture's is sharp and rounded where it is
  rounded. Lines that meet share that point. One line weight for one kind of line, and it
  is the picture's weight: the measure gives it (`line about 5 wide`), so do not draw
  heavier or lighter. Marks round a dial or along an edge stay at their own angles. Edges
  that are level or upright within a couple of degrees are drawn level or upright.
  Do **not** make two things the same size, move things onto one line, or even out gaps: a
  larger right eye stays larger, the low box stays low. That lopsidedness may be the
  drawing's character, and it is not yours to remove.
- *Tidied all the way*: like things one size, rows on one line, spacing even. Only when the
  person asks ("tidy it up", "make it even", "clean up the layout", "align it").

At every level keep **what the picture says**: what is there and how many, which way a thing
points or looks, what is bigger than what, which colour marks which thing. Pupils high and
left in their eyes are a look; a hand at two o'clock is a time; the one red bar is the point.

## The steps

A redraw is five moves. Each is one or two tool calls; none is spent exploring files or
trying the kit out. A turn has about twenty steps: have the first version on the board by
the seventh, spend the middle on two or three parts, and keep the last two for a look and
your reply.

1. **Look and decide.** `glance` at the picture. Say to yourself, in a line each: what it is;
   which part was asked for (all of it, or "the two figures", "the bottom vase"); what kind
   of drawing it is (ink line work, flat colour shapes, a diagram of boxes and arrows, a
   mix); what makes it itself (the things a careless redraw would lose: a look, a pattern, a
   lean, a line that swells). These choices steer everything after.
   Then one question: **are the lines you need already in the picture?** A drawing has
   them. A photograph, a painting or a soft render does not: what looks like an edge is
   light, blur and brushwork, and a study of it finds fragments. Then draw it first:
   *When the lines are not in the picture*, below.
2. **Take the part.** If only part was asked for, or the picture holds things that are not
   the drawing (a page's text, a margin, other sketches), look closer:
   `glance` with `shapeIds: [id]` and `part: { x, y, w, h }` in the picture's pixels. The
   whole picture's `.measure.txt` lists its *things* (ink that hangs together) with their
   boxes: often one of them is the part you want, with a little room added. You see the part
   large, and it gets its own study, `<id>.part.measure.txt`, with nothing else in it. A box
   that cuts the thing off or lets strangers in is fixed by looking again.
3. **Run the first version.** `cat` the measure of what you are redrawing (`.part.measure.txt`
   or `.measure.txt`). It opens with a short program, already saved beside it as `.first.mjs`:
   run that file with `js-exec`, then apply. Now a drawing is on the board beside the
   picture, and the edit answers with how close it is. Do this before any other script.
   The study's `.json` files are large: programs load them (`lines()`, `traced()`), you
   never `cat`, `ls` or pick through them. A graphic holds 100,000 characters: strokes
   (`art.pen`) are light, filled outlines (`art.brush`, traced regions) are heavy.
4. **Make it a drawing, part by part.** The first version is everything in one lump, and
   its program is now `/canvases/_computed/<its id>.kit.mjs`: edit that file and run it, and
   the same graphic updates. (A new script that redraws the same picture also replaces it:
   there is only ever one redraw of a picture, so nothing needs deleting.) Give
   the things names (`art.assign({ glasses: box, hair: box, … })`, `art.inBox(box)`), then
   take the part that most needs it and draw it true, one part per round:
   - a ring or a lens: a true circle or oval, at its own place and size. The first version
     already draws these (`art.true`); `fitCircle` is for one it missed
   - a long line of ink line work: one calm whole line (`art.gestures`), its ends landing on
     the lines they meet (`nearest`), drawn with a stroke at its weight (`art.pen` sorts
     lines into the picture's few weights); a line that swells and thins keeps it (`art.brush`)
   - straight geometry (a box, a product edge, a diagram): `art.straight`, corners shared
   - a repeated texture (dots, hatching, stripes): one named part, kept as a texture
     (`art.dots` are the stipple's dots; `art.pen(art.dots)` draws them)
   - a shaded or rough sketch (charcoal, smudge, a searching pencil): the marks are not
     the drawing, the thing is. Draw its outline as one calm closed line, then the few
     lines that say what it is (a rib, a rim, a fold), then at most a flat tone for the
     shade. Never the grain
   - lettering that is part of the drawing: `lettering`, fitted to its measured box
   - stray marks that are not the drawing (a neighbour's text, a note, a page edge): left
     out in one move, `lines(file).except(box)`, never hunted one by one
   `cat /canvases/_lib/guides/line-drawing.md` for ink line work before this step.
5. **Look, and stop well.** Glance at your graphic beside the picture. Fix what a designer
   would see first. Stop when a round gains little, and leave enough rounds to finish: a
   good whole drawing with two parts refined beats a half-built one. Say what you refined
   and what is still as first drawn.

## When the lines are not in the picture

A designer asked to vectorise a photo does not trace the photo. They draw over it first,
deciding what becomes a line and what becomes a shape, and then ink that drawing. Do the
same: make an **under-drawing**, then redraw it.

**The under-drawing must be simpler than the SVG it becomes.** An SVG redraw carries a
subject, a few flat shapes and clear lines. It does not carry a scene. Every extra thing
in the study (a room, a crowd, shading, a dark wall) costs the small things that make a
likeness, and a face is the first to go. So ask for less than you think you need.

1. **Look, then decide the drawing.** `glance` at the picture before you brief anything:
   you cannot design from a guess. Then the design, which is yours:
   - *The subject*: who or what the picture is of, and the key features that make it
     them. Keeping those is the art of it: the gesture (clasped hands, a hug, a lean), the
     thing in the hand, the cap, the smile. A portrait without its gesture is a passport
     photo. Everything else is left out.
   - *The background*: out, unless the person asked for the scene. Plain white paper.
     When the picture is of a place (a landscape, a street, a building where it stands),
     the place is the subject: its two or three big shapes (sky, hill, ground) and the one
     thing the eye goes to, in line. It still sits on white paper: one or two of the big
     shapes take the flat colours, and the rest (the sky, most often) stays bare paper. A
     study filled edge to edge with colour reads as a photograph, not a drawing.
   - *The look*: the person's, when they name one. Otherwise **the A6 house look**: an
     editorial line illustration. A confident black line drawing carries the whole
     picture. One or two muted colours, flat, sit on the few shapes that matter (a jacket,
     a cap, a dress), taken from the picture and quietened. Skin, faces, hands and hair
     stay line on bare paper. Nothing else is coloured.
2. **Make the under-drawing.** `create_canvas_image` with `mode: "study"` and
   `sourceShapeIds: [the picture's id]`. Brief the *look*, not the contents: the model
   sees the picture, and a thing you name wrongly is drawn wrongly. Write it for the pen
   that will follow: an editorial line illustration of the main subject only, on plain
   white paper, no background; outlines pure solid black, crisp, one even bold weight, the
   faces too; few, confident, continuous lines that close or end on another line; no
   shading, hatching, gradient, texture or text; fine strands and small creases left out;
   likeness, pose, gesture and framing kept, hands included. Then your decision, by name:
   "Flat muted navy: the dress. Everything else line only on white: skin, face, hair, the
   balloon." It lands beside the picture and stays there: the person sees the step between.
3. **Read its measure before you redraw it.** It says so when the study is still a
   photograph, or crowded. Then the brief did not land: make one simpler study that names
   the fault. One retry, not three. Simpler means fewer things, not no colour: the retry
   keeps the one or two flat colours of your design. A study of outlines alone gives a
   redraw of outlines alone.
4. **Redraw the under-drawing** with the five steps above, from the `shapeId` the tool
   answered with: run its first version and apply it.
5. **Look at the faces.** Glance at your graphic. A face is small in a whole picture, and
   it is where a redraw fails first: eyes gone, features run together. When a face is not
   the person, take it as a part of the under-drawing (step 2 of the five), run that
   part's first version, and keep those lines as the study gives them: a face made of true
   curves is someone else's face. Do this before you reply. It is the step that makes the
   redraw worth having.
6. **Compare with the picture you were given**, not with your under-drawing. Tell the
   person it is drawn from a study you made, so it is an interpretation, and that the
   study is on the board if they want it changed.

**Never draw the picture by hand instead.** When the redraw of a study is wrong, the fix is
a simpler study or a part studied closer. Shapes written by hand from a photograph are a
cartoon of somebody, not this person, and the study you already have is better than that.
This holds at the end most of all. When the redraw is on the board and you want more from
it (a colour, a shape it left out), add to its own program, or make one better study and
redraw that. A new program that draws the picture from your head replaces the redraw the
person was waiting for with a guess.

## The measure, read

`.measure.txt` gives the picture's colours and, for every region (`r1`, `r2`, …), its box,
centre, a circle fit when it is round, the line width when it is line work, and a few
outline points, in pixels, y down. *What goes together* reads the regions as a whole: the
true circle of a wobbly ring, pairs, rows, rings of marks, what sits inside what and off its
centre which way, where an arm points. Values after "Only when asked to tidy all the way" are
for that ask alone. `glance` with `regions: true` shows the picture with every region's
number on it.

Parts are named values at the top of the program, tied to what they are made from and what
they say: `// right eye: r2, true circle 306,225 r 57 (larger and lower than the left: kept)`.
Rebuild what has a construction (circles from measured centres, letters with `lettering`,
symmetry with `mirrorX`); take the region or the strokes themselves for what has none.

Each edit of a graphic that says `redraws` answers with a line such as `redraw … matches 88%
of the ink; 9% of the picture's ink is missing, most of it the top left; weakest parts: eye
58%`. The weakest parts are your next chunks. Variants come from the named values, and drop
`redraws` (they are not meant to match).

**The match is a guide, not the goal.** True lines match a little less of the picture's ink
than a trace does, because the wobble is ink too. Use the match to find a part that is
missing, misplaced, the wrong size or the wrong shape, and fix that. Never bend a true line
back onto the wobble to raise the number.

Do not present the first version as finished, and do not stop to ask whether to continue:
the person asked for the clean result.
