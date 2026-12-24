---
name: image-generation
description: "Generate AI images and place them on the canvas: photos, photo-illustrations, illustrations, a scene with a real person's face kept, or a set as a contact sheet. Honors the person's style and the board's look first, then A6's editorial house registers."
---

# Image generation

`create_canvas_image` makes one image per call and places it on the board when it is ready
(20–60 seconds). Call it without narrating your plan first; after it lands, say what you made in
a line.

## Size first

- **One to four images:** one call each, then one `change_board` `arrange` of the returned
  `shapeId`s (`columns: 2`, `gap: 40`; give `x, y` beside related content when it matters).
- **More than four** (nine photos, a set of twelve icons): name the size in one line and make
  **one contact sheet** first: a single image showing the whole set as a grid of frames. Then
  stop and offer to make any frame, or the full set, as separate images. Never fire one call per
  image on a big ask.

## Override precedence

Resolve the look in this order; a higher source always wins:

1. **What they ask for this turn** (a style, medium, era, film stock, "in the style of…").
   Build that craft fully; never pull it back toward A6 defaults.
2. **The board's own images.** When they share a clear visual language, match it and pass the
   most representative one as `referenceShapeId`.
3. **A saved preference or vault style card.**
4. **A6 Editorial House Defaults** (below) when nothing else applies.

## House registers

A6 runs `openai/gpt-5.4-image-2` with Gemini as fallback. Both want concrete, plain editorial
English: the medium, the subject with real materials, the light, the framing, and what to leave
out. No "8k", "masterpiece", "stunning", and no fake portrait-mode blur.

- **Quiet Editorial Visual** (a generic "make me an image"): real places, people, objects or
  food lean photo; abstract ideas and systems lean photo-illustration or illustration. One
  focal subject, generous negative space, restrained natural palette, crisp daylight.
- **Monocle Documentary** (a photo): editorial documentary photograph, 35mm Leica look,
  natural available light, moderate depth of field that keeps the setting legible, candid
  people, honest timber, stone and linen. Zero HDR, zero teal-and-orange, zero plastic skin.
- **Tactile Magazine Collage** (a photo-illustration): crisp daylight photograph of real
  objects or cut-outs on warm matte paper (`#FDFCFB`), warm stone and ink neutrals with one
  Brick accent (`#B4361C`), restrained paper-cut geometry or hairline annotation. Never a
  multi-colour rainbow, neon or 3D overlay.
- **Monocle Matte Gouache / Ink & Flat Wash** (an illustration): confident ink contours and
  flat matte washes on warm off-white paper, the same single Brick accent, quiet wit, generous
  margin. No glossy gradients or corporate clip-art.

On request, hold to the named craft: manga (clean linework, screentone), cinematic (35mm
grain, an era's colour grade), macro (razor-thin depth of field, side light), botanical
watercolour, impasto oil, sumi-e ink wash, die-cut sticker on white, nadir aerial pattern.

Aspect: `square` for concepts, portraits and stickers; `landscape` for scenes and spreads;
`portrait` for covers and tall pieces; `wide` for cinematic stills and headers.

## Photo or illustration

A photo is a real-looking scene from a camera. An illustration or photo-illustration is made,
not photographed. When they say only "image", use the routing in Quiet Editorial Visual. Never
call a generated picture a photo of a real event or person.

## Real faces: likeness vs reference

When a real person must stay recognizable in a new scene or card, use `mode: "compose"`:

```
create_canvas_image({
  mode: "compose",
  sourceShapeIds: ["image-abc123"],      // the one photo whose face to keep
  referenceShapeId: "template-shape-id", // optional: look or layout only
  prompt: "Appreciation card in red, black and cream, headline OTSUKARESAMA.",
  aspectRatio: "portrait"
})
```

- `sourceShapeIds` holds **likeness**: usually one id, the face to keep. Several ids only when
  they want several real people in one result.
- `referenceShapeId` holds **look**: a card template, a mood image. Never a face to keep.
- With two images selected, tell the person from the template by their captions; if "this" is
  still ambiguous, ask one short question.
- A selected image plus "darker" or "wider crop" is a refinement: `referenceShapeId` and the
  change in the prompt.

## After it lands

One short line: why it fits the board, or what surprised you, and one real next move. Do not
describe the image; they can see it.
