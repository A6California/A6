# The construction kit: every helper

Reference for `/canvases/_lib/svgkit.mjs`. The SVG skill names the few helpers most graphics need; this is the whole list.

**The kit** (`/canvases/_lib/svgkit.mjs`; points are `[x, y]`; angles in degrees, clockwise
from 3 o'clock; `INK` and `PAPER` are the board's ink and paper colours):
- Points: `mid`, `dist`, `angleOf(a, b)`, `polar(centre, r, deg)`, `mirrorX(p, x)`.
- Lines: `line(a, b)` with `.pointAtY(y)`, `.pointAtX(x)`, `.at(t)`, `.length`, `.angle`;
  `meet(l1, l2)`, `foot(p, l)`.
- Shapes: `polygon(points)`, `polyline(points)`, `rect(x, y, w, h, r)`, `rounded(points, r)`,
  `circle(c, r)`, `ellipse(c, rx, ry)`, `arc(c, r, from, to)`, `sector(c, r, from, to)`,
  `ringSlice(c, r0, r1, from, to)`, `ring(c, r0, r1)` (paint with `fillRule: 'evenodd'`),
  `bar(a, b, width, { cap: 'round' })`, `outline(points, width, { closed })`,
  `smooth(points, { closed, sharp, tension })`.
- `taper(points, [w0, w1], { cap: 'round' })` is a stroke whose width changes along its length, as
  a filled shape (one width per point also works): a numeral's stem, a tail, a brush line.
- Line work: `arc`, `polyline` and an open `smooth` are lines. Paint them with
  `{ stroke, strokeWidth, linecap: 'round', linejoin: 'round' }` for an eye, a mouth, a whisker.
- Combine: `union(a, b, …)`, `subtract(a, b, …)` (b cut out of a), `intersect(a, b)`.
  A cutout or a counter is `subtract`, never a paper-coloured shape laid on
  top. Combined shapes fill correctly without a fill rule.
- `offset(shape, d)` grows a shape by `d` all round, following its contour (negative shrinks):
  a rim, a thinner or heavier letter, and with `subtract(a, offset(b, 5))` a 5-wide clearance
  around `b`. It refuses to shrink a shape past its thinnest part (the error says so):
  then use a smaller amount or a lighter face.
- `donut(c, r0, r1, [values], { gap, start })` returns one ring slice per value, sized by share.
- `fit(shape, { x, y, w, h }, { keep: 'ratio' })` puts a shape exactly in a measured box.
- `merge(a, b, …)` (or a list) makes several shapes one, to mirror, fit, move or paint together.
- `hatch(shape, { gap, angle, inset })` gives parallel lines clipped to a shape (shading, a
  beard, woodcut texture): paint them with a stroke.
- Depth. `disc(centre, r, { tilt, lean })`: a circle turned `tilt` degrees away from facing
  the camera (0 a circle, 90 edge-on), its axis pointing along `lean` in the picture.
  `cylinder(centre, r, depth, { tilt, lean, near })`: `centre` is the middle of the front
  face; the back face sits `depth × sin(tilt)` back along `lean`; `near` (about 1.03) makes
  the nearer face a touch larger. Paint `body` or `side`, then `front` on top. How much side
  shows is set by `tilt`: to show less of the underside, change the tilt or the lean, do not
  slide the front face. `vanishing(edges)` answers `{ point, off, worst, worstOff }` for edges
  that are parallel in space: `off` is each edge's error in degrees, `point` is null when they
  are parallel in the picture too.
- Gradient fills: `linear([x1, y1], [x2, y2], stops)` and `radial([cx, cy], r, stops, { focus:
  [fx, fy] })`, used as a part's `fill`. `stops` is colours evenly spaced, or `[offset, colour]`
  pairs. A lit, rounded thing (a button, a sphere) is a radial with its focus up and to the
  left of centre, light at the focus, the body colour at the rim.
- Soft shadow: `shadow: { dx, dy, blur, colour, opacity }` in a part's paint (`shadow: true`
  for a gentle default). The shadow follows the part's shape. One light for the whole
  graphic: every shadow falls the same way, from the same named values.
- `fromPath(d)` turns any path data (a selected icon's `d`) into a shape to transform or combine.
- Measure and join: `crossings(a, b)`, `nearest(shape, point)`, `fitCircle(points)`,
  `shape.sample(gap)`.
- Any shape: `.move(dx, dy)`, `.rotate(deg, about)`, `.scale(kx, ky, about)` (about its own
  centre unless told), `.mirrorX(x)`, `.mirrorY(y)`, `.and(other)` (compound; an inner outline
  is a hole with `fillRule: 'evenodd'`), `.bounds()` → `{ x, y, w, h }`, `.centre()`.
- Drawing: `drawing({ width, height, background, title, intent })`; for a redraw also
  `redraws: '<image id>'` and, of a part, `crop: { x, y, w, h }`. Then `.part(name, shape or [shapes], paint)`,
  `.text(name, string, { at, size, anchor, baseline, family, weight, fill })`. Paint keys:
  `fill`, `stroke`, `strokeWidth`, `linecap`, `linejoin`, `dash`, `opacity`, `fillRule`, `blend`.
- `stage(d or [d1, d2, …], { goal, place: { beside } })` stages them for `canvas_bash_apply`.
  A redraw of a picture that already has one updates it; `another: true` places a second.
- A picture's study: `lines(file)` gives its strokes, solids, fills and dots
  (`guides/line-drawing.md`); `traced(file)` gives its regions as outlines.
