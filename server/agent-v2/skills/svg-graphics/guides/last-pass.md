# The illustrator's last pass

Read before you call a graphic with several parts done. It is what turns a tidy construction into a drawing.

The last pass refines the drawing that is on the board, in its own program. It never starts
the picture again from shapes of your own: a redraw replaced by a new drawing is a redraw lost.

**The illustrator's last pass: one chunk at a time, named.** A clean redraw can still be
generic: a bull with no eyes, a compass with dots for points, an ear whose three lines stop a
few pixels apart. Closeness numbers do not see this. For each small chunk, before you call
the picture done:

1. Name it and write three to five features that make it read as that thing (a bull: horns,
   ears, eyes, brow, notched muzzle). Look at the picture's own chunk enlarged to find them.
   For a face or a figure, say what it is doing before you draw it: where the eyes look,
   what the mouth and the posture say ("peeking up and to her right over the paper"). The
   pupils' place inside the eyes is the expression: measure it in the enlarged picture and
   put it there. Eyes drawn as two centred dots look at nothing.
2. Say how its lines come together: which ends are true points, which joins are a clean T or
   Y, where several lines arrive at one corner, what stays white between lines.
   Save that read on the part: `d.part('eyes', shape, { ...paint, intent: 'peeking up to her
   right; pupils high and right in each lens' })`, and one line for the whole in
   `drawing({ …, intent })`. It is the intended design: the person sees it beside the values,
   and it is shown above the program the next time you edit the graphic. An edit keeps every
   intent true unless the person asked to change that very thing; then change the line too.
3. Rebuild only that chunk's function to match. A point is two straight runs meeting with
   `linejoin: 'miter'` (a `polyline` into the tip), not a round cap and not a `smooth` end.
   Lines that share a corner start from the same computed point (`meet`, `nearest`).
4. Where one line meets another, its end sits on the **middle** of the line it meets: not
   short of it, not on its edge, not past it. That one habit is what makes separate lines
   read as one drawing. Compute the end (`nearest(other, end)`, `meet`, `crossings`); the
   edit's answer names any end that is off (`ends at … off the middle of …`).
5. Say what is **in front**. Things overlap in a drawing as they do in the world: the
   newspaper is in front of the spectacles, the leg is in front of the table. Draw every
   object whole, as if nothing covered it (the full lens ring, the full table top), give the
   object in front a fill (the paper's colour if it has none), and paint back to front.
   The front object then hides what is behind it, cleanly and along its own edge. Never
   cut a back shape by hand to stop at the front one, and never let a line from behind
   run on into the front object's space: the answer names that too (`crosses into … and
   stops … inside it`).
6. Check the seams with its neighbours: where a chunk continues another chunk's line, both
   use the same end point, and the old line under it is removed, not left doubled.

Do this for every symbol and every junction the eye lands on. It is the difference between a
tidy trace and a drawing.
