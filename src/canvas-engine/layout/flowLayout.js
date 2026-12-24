/**
 * A6 Canvas Engine — flow layout for frames (stack and grid).
 *
 * A frame can carry `props.layout`, a small subset of CSS flexbox and grid:
 *
 *   { mode: 'stack', direction: 'column' | 'row', gap, padding, align, justify, hug }
 *   { mode: 'grid', columns, gap, rowGap, columnGap, padding, align, hug }
 *   { mode: 'multiples', columns, gap, rowGap, columnGap, padding, hug, stretch, lead }
 *
 * Multiples (A6-587, principle 6) is a set of members built from one
 * template: a day per column, a quadrant, a phone screen. Every member gets
 * the size of the largest (not its own hug), the k-th child of every member
 * sits on the same row (slot k is as tall as the tallest slot k, like CSS
 * subgrid), and `columns` is the most per row: A6 picks the count that fills
 * the rows, so no member sits alone on the last one. With `stretch`, a box
 * in slot k also takes slot k's height, so a row of cells reads as one strip
 * (a journey map's lanes), not just one top line. `lead` (px) gives the first
 * member its own width when the set fits on one row: a column of row labels.
 *
 * Grow, not squeeze (principle 7): content never overflows a layout frame;
 * a fixed-height frame grows to fit it, gaps stay at their value, and a
 * free-standing row grows wider instead of squeezing its children. A column
 * stack marked `wrap` with more than nine items wraps them into rows.
 *
 * Its children can carry `props.layoutItem`: { span, grow, align, aspect, ignore, before }.
 *
 * Layout is derived state. Children keep absolute page x/y/w/h like any shape;
 * this module computes where they should be, and the caller writes the
 * patches. A frame inside a layout frame is a box in its parent's flow and,
 * if it has its own layout, lays out its own children: hierarchy is nested
 * frames, the way Figma auto layout nests.
 *
 * Order is reading order: a child's place in the flow comes from where it
 * sits (top to bottom, then left to right), so dropping a shape between two
 * others inserts it there. No hidden order list to keep in sync.
 *
 * Pure: no store, no DOM. The canvas measures text for real (TextShape grows
 * to fit); the server passes an estimate. Same solver on both sides.
 *
 * @module canvas-engine/layout/flowLayout
 */

const ALIGNS = new Set(['start', 'center', 'end', 'stretch'])
const JUSTIFIES = new Set(['start', 'center', 'end', 'space-between'])
const MAX_COLUMNS = 12
const MAX_DEPTH = 8
const MIN_ROW_GROW_WIDTH = 24
/** More loose items than this in one stack is too many to scan (principle 7). */
export const MAX_SCAN_ITEMS = 9
const MODES = new Set(['stack', 'grid', 'multiples'])

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback)
const clampNum = (value, lo, hi, fallback) => Math.min(hi, Math.max(lo, num(value, fallback)))

/** Normalize padding to [top, right, bottom, left]. */
export function normalizePadding(value) {
  if (Array.isArray(value)) {
    const [t, r = t, b = t, l = r] = value.map(v => clampNum(v, 0, 2000, 0))
    return [t, r, b, l]
  }
  const p = clampNum(value, 0, 2000, 0)
  return [p, p, p, p]
}

/**
 * Clean a layout value from props, a model or a file. Returns null when the
 * frame has no layout (plain frame: children stay where they were put).
 */
export function normalizeLayout(raw) {
  if (!raw || typeof raw !== 'object') return null
  const mode = MODES.has(raw.mode) ? raw.mode : null
  if (!mode) return null
  const gap = clampNum(raw.gap, 0, 1000, 16)
  return {
    mode,
    direction: raw.direction === 'row' ? 'row' : 'column',
    columns: Math.round(clampNum(raw.columns, 1, MAX_COLUMNS, mode === 'multiples' ? 6 : 2)),
    gap,
    rowGap: clampNum(raw.rowGap, 0, 1000, gap),
    columnGap: clampNum(raw.columnGap, 0, 1000, gap),
    padding: normalizePadding(raw.padding ?? 0),
    align: ALIGNS.has(raw.align) ? raw.align : 'stretch',
    justify: JUSTIFIES.has(raw.justify) ? raw.justify : 'start',
    hug: raw.hug !== false,
    ...(raw.wrap === true ? { wrap: true } : {}),
    // The least height the frame takes (a phone screen, a fixed page). Kept
    // apart from its height, so a frame that grew shrinks back to it.
    ...(Number(raw.minHeight) > 0 ? { minHeight: clampNum(raw.minHeight, 1, 20000, 0) } : {}),
    ...(mode === 'multiples' && raw.stretch === true ? { stretch: true } : {}),
    ...(mode === 'multiples' && Number(raw.lead) > 0 ? { lead: clampNum(raw.lead, 1, 4000, 0) } : {}),
  }
}

/**
 * Columns for n members with at most `max` per row: the fewest rows, then
 * the fewest empty cells, and never a lone member on the last row when
 * another count avoids it (7 with max 6 is 4 + 3, not 6 + 1).
 */
export function multiplesColumns(n, max) {
  const cap = Math.max(1, Math.min(MAX_COLUMNS, Math.round(max) || 1))
  if (n <= cap) return Math.max(1, n)
  let best = cap
  let bestScore = Infinity
  for (let c = cap; c >= 2; c--) {
    const rows = Math.ceil(n / c)
    const last = n - (rows - 1) * c
    const score = (last === 1 ? 1000 : 0) + rows * 10 + (c - last)
    if (score < bestScore) { best = c; bestScore = score }
  }
  return best
}

/**
 * Grow, not squeeze: the least height a frame takes. A fixed height is a
 * floor, never a cap; `minHeight` names the floor so a frame that grew to
 * fit its content shrinks back to it.
 */
function floorOf(layout, box) {
  if (layout.minHeight) return layout.minHeight
  return layout.hug ? 0 : box.h
}

/** A column stack marked wrap with more than nine items lays them out as rows. */
function wrapsInto(layout, count) {
  if (!layout.wrap || layout.mode !== 'stack' || layout.direction !== 'column' || count <= MAX_SCAN_ITEMS) return 0
  return Math.ceil(count / MAX_SCAN_ITEMS)
}

export function normalizeLayoutItem(raw) {
  if (!raw || typeof raw !== 'object') return { span: 1, grow: 0 }
  return {
    span: Math.round(clampNum(raw.span, 1, MAX_COLUMNS, 1)),
    grow: clampNum(raw.grow, 0, 100, 0),
    ...(ALIGNS.has(raw.align) ? { align: raw.align } : {}),
    // Width ÷ height: a picture or a circle keeps its shape at any width.
    ...(Number(raw.aspect) > 0 ? { aspect: clampNum(raw.aspect, 0.05, 20, 1) } : {}),
    ...(raw.ignore === true ? { ignore: true } : {}),
    // Extra space above this child in a column stack, on top of the gap (CSS
    // margin-top). Negative pulls it up, as a byline tucks under its title.
    ...(Number(raw.before) ? { before: clampNum(raw.before, -500, 2000, 0) } : {}),
  }
}

export const layoutOf = shape => (shape?.type === 'frame' ? normalizeLayout(shape.props?.layout) : null)

/** Children that take part in a frame's flow (arrows and opted-out shapes keep their place). */
function flowChildren(childrenOf, frame, layout) {
  const kids = (childrenOf.get(frame.id) || []).filter(s => s.type !== 'arrow' && !s.props?.layoutItem?.ignore)
  // Reading order from current positions. Grid rows are banded by the
  // average child height so a shape dropped a little high still joins its row.
  if (layout.mode === 'stack' && layout.direction === 'row') {
    return kids.sort((a, b) => (a.x + a.w / 2) - (b.x + b.w / 2) || a.y - b.y || (a.zIndex ?? 0) - (b.zIndex ?? 0))
  }
  if (layout.mode === 'stack' && !wrapsInto(layout, kids.length)) {
    return kids.sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x || (a.zIndex ?? 0) - (b.zIndex ?? 0))
  }
  const band = Math.max(8, kids.reduce((sum, s) => sum + s.h, 0) / Math.max(1, kids.length) / 2)
  return kids.sort((a, b) => Math.round(a.y / band) - Math.round(b.y / band) || (a.x + a.w / 2) - (b.x + b.w / 2) || (a.zIndex ?? 0) - (b.zIndex ?? 0))
}

/**
 * A layout frame's children in the order its flow places them (the order
 * solveLayout uses). Null when the frame has no layout.
 */
export function flowOrder(shapes, frameId) {
  const frame = shapes.find(s => s.id === frameId)
  const layout = layoutOf(frame)
  if (!layout) return null
  return flowChildren(indexChildren(shapes), frame, layout)
}

/** Index shapes by parent once. */
export function indexChildren(shapes) {
  const childrenOf = new Map()
  for (const s of shapes) {
    if (!s.parentId) continue
    if (!childrenOf.has(s.parentId)) childrenOf.set(s.parentId, [])
    childrenOf.get(s.parentId).push(s)
  }
  return childrenOf
}

function descendants(childrenOf, id, out = []) {
  for (const kid of childrenOf.get(id) || []) {
    out.push(kid)
    descendants(childrenOf, kid.id, out)
  }
  return out
}

/**
 * Lay out one frame and everything under it.
 *
 * @param {object[]} shapes   every shape that may be in the tree (absolute coords)
 * @param {string} rootId     a frame with props.layout
 * @param {object} [opts]
 * @param {(shape:object, width:number) => number} [opts.measure]  height of a leaf at a width
 * @returns {Map<string, {x:number,y:number,w:number,h:number}>} new boxes for shapes that move or resize
 */
export function solveLayout(shapes, rootId, { measure = defaultMeasure } = {}) {
  const byId = new Map(shapes.map(s => [s.id, s]))
  const childrenOf = indexChildren(shapes)
  const out = new Map()
  const root = byId.get(rootId)
  if (!root || !layoutOf(root)) return out

  const write = (target, shape, box) => {
    const next = { x: round(box.x), y: round(box.y), w: round(box.w), h: round(box.h) }
    target.set(shape.id, next)
  }

  /** Aspect ratio for a leaf: explicit layoutItem.aspect, else an image's own proportion. */
  function aspectOf(shape) {
    const explicit = normalizeLayoutItem(shape.props?.layoutItem).aspect
    if (explicit) return explicit
    if (shape.type !== 'image') return null
    const nw = Number(shape.props?.naturalWidth)
    const nh = Number(shape.props?.naturalHeight)
    if (nw > 0 && nh > 0) return nw / nh
    return shape.w > 0 && shape.h > 0 ? shape.w / shape.h : null
  }

  /** Height a child takes at a width (frames lay themselves out first). */
  function heightOf(shape, width, depth, sync = null) {
    const layout = layoutOf(shape)
    if (layout && depth < MAX_DEPTH) {
      return solveFrame(shape, { x: 0, y: 0, w: width, h: shape.h }, depth + 1, new Map(), sync)
    }
    if (shape.type === 'text') return Math.max(1, measure(shape, width))
    const aspect = aspectOf(shape)
    if (aspect) return width / aspect
    return shape.h
  }

  function shiftSubtree(shape, dx, dy, target, includeSelf = true) {
    if (includeSelf) write(target, shape, { x: shape.x + dx, y: shape.y + dy, w: shape.w, h: shape.h })
    for (const d of descendants(childrenOf, shape.id)) {
      write(target, d, { x: d.x + dx, y: d.y + dy, w: d.w, h: d.h })
    }
  }

  function shiftIgnoredChildren(frame, box, target) {
    const dx = round(box.x) - frame.x
    const dy = round(box.y) - frame.y
    if (!dx && !dy) return
    for (const kid of childrenOf.get(frame.id) || []) {
      if (kid.type === 'arrow' || kid.props?.layoutItem?.ignore) {
        shiftSubtree(kid, dx, dy, target, true)
      }
    }
  }

  /** Place a child; frames and groups bring their children along. */
  function place(shape, box, depth, target, sync = null) {
    if (layoutOf(shape) && depth < MAX_DEPTH) {
      solveFrame(shape, box, depth + 1, target, sync)
      return
    }
    if (shape.type === 'group') {
      const dx = round(box.x) - shape.x
      const dy = round(box.y) - shape.y
      write(target, shape, { x: box.x, y: box.y, w: shape.w, h: shape.h })
      if (dx || dy) shiftSubtree(shape, dx, dy, target, false)
      return
    }
    write(target, shape, box)
    if (shape.type === 'frame') {
      // A plain frame keeps its inner arrangement: move it as one piece.
      const dx = round(box.x) - shape.x
      const dy = round(box.y) - shape.y
      if (dx || dy) shiftSubtree(shape, dx, dy, target, false)
    }
  }

  // Leaves that set their own height (text, fixed aspect, images) and groups are not stretched.
  const stretchable = shape => shape.type !== 'text' && shape.type !== 'group' && !aspectOf(shape)

  /** A column stack's children with the width and natural height each takes. */
  function sizeColumn(layout, kids, innerW, depth) {
    return kids.map((kid) => {
      const item = normalizeLayoutItem(kid.props?.layoutItem)
      const align = item.align || layout.align
      // Groups keep their derived size; boxes with their own layout fill the width.
      const w = kid.type === 'group'
        ? kid.w
        : (align === 'stretch' || (layoutOf(kid) && !item.align) ? innerW : Math.min(kid.w, innerW))
      return { kid, item, align, w, h: heightOf(kid, w, depth) }
    })
  }

  const growFloorOf = s => (s.w > 1 ? Math.min(s.w, MIN_ROW_GROW_WIDTH) : MIN_ROW_GROW_WIDTH)
  const growNaturalOf = s => (s.w > 1 ? s.w : MIN_ROW_GROW_WIDTH)

  function distributeOverflowRow(sized, growers, fixedScalable, innerW, gaps, groupW, depth, pl, pr, fixed, growTotal) {
    const growNatural = growers.reduce((sum, s) => sum + growNaturalOf(s), 0)
    if (depth === 0) {
      for (const s of growers) s.w = growNatural * (s.item.grow / growTotal)
      return fixed + growNatural + gaps + pl + pr
    }
    const room = innerW - gaps - groupW
    const total = fixedScalable + growNatural
    if (room > 0 && total > 0) {
      const k = room / total
      const growPool = growNatural * k
      for (const s of sized) {
        if (s.kid.type === 'group') continue
        s.w = s.item.grow
          ? Math.max(1, growPool * (s.item.grow / growTotal))
          : Math.max(1, s.w * k)
      }
      return null
    }
    for (const s of growers) s.w = growNaturalOf(s)
    return null
  }

  function applyRowWidths(sized, innerW, gaps, pl, pr, depth) {
    const groupW = sized.filter(s => s.kid.type === 'group').reduce((sum, s) => sum + s.w, 0)
    const growers = sized.filter(s => s.item.grow > 0 && s.kid.type !== 'group')
    const fixed = sized.filter(s => !s.item.grow || s.kid.type === 'group').reduce((sum, s) => sum + s.w, 0)
    const fixedScalable = fixed - groupW
    const growTotal = growers.reduce((sum, s) => sum + s.item.grow, 0)
    const left = innerW - gaps - fixed

    if (growTotal > 0) {
      const minGrowNeed = growers.reduce((sum, s) => sum + growFloorOf(s), 0)
      if (left >= minGrowNeed) {
        for (const s of growers) s.w = left * (s.item.grow / growTotal)
        return null
      }
      return distributeOverflowRow(sized, growers, fixedScalable, innerW, gaps, groupW, depth, pl, pr, fixed, growTotal)
    }
    if (left < 0 && fixed > 0) {
      if (depth === 0) return fixed + gaps + pl + pr
      const room = innerW - gaps - groupW
      if (room > 0 && fixedScalable > 0) {
        const k = room / fixedScalable
        for (const s of sized) if (s.kid.type !== 'group') s.w = Math.max(1, s.w * k)
      }
    }
    return null
  }

  function solveRow(layout, kids, innerW, pl, pr, depth, boxW) {
    const sized = kids.map(kid => ({ kid, item: normalizeLayoutItem(kid.props?.layoutItem), w: kid.w }))
    const gaps = layout.gap * Math.max(0, sized.length - 1)
    const frameW = applyRowWidths(sized, innerW, gaps, pl, pr, depth) ?? boxW
    for (const s of sized) s.h = s.kid.type === 'group' ? s.kid.h : heightOf(s.kid, s.w, depth)
    const rowH = Math.max(0, ...sized.map(s => s.h))
    const used = sized.reduce((sum, s) => sum + s.w, 0) + gaps
    const spare = Math.max(0, innerW - used)
    let x = layout.justify === 'center' ? spare / 2 : layout.justify === 'end' ? spare : 0
    const between = layout.justify === 'space-between' && sized.length > 1 ? spare / (sized.length - 1) : 0
    const placements = []
    for (const s of sized) {
      const align = s.item.align || layout.align
      const h = align === 'stretch' && stretchable(s.kid) ? rowH : s.h
      const dy = align === 'center' ? (rowH - h) / 2 : align === 'end' ? rowH - h : 0
      placements.push({ kid: s.kid, x, y: dy, w: s.w, h })
      x += s.w + layout.gap + between
    }
    return { frameW, contentH: rowH, placements }
  }

  /** Natural height of each slot (flow child) of a member at a width, or null if it is not a column stack. */
  function slotHeights(member, width, depth) {
    const layout = layoutOf(member)
    if (!layout || depth >= MAX_DEPTH || layout.mode !== 'stack' || layout.direction !== 'column') return null
    const kids = flowChildren(childrenOf, member, layout)
    if (wrapsInto(layout, kids.length)) return null
    const [, pr, , pl] = layout.padding
    return sizeColumn(layout, kids, Math.max(1, width - pl - pr), depth + 1).map(s => s.h)
  }

  /** Rows of cells, each with its column, span, width and kid (grid and wrapped stacks). */
  function gridRows(kids, cols, colW, columnGap, spans) {
    const rows = []
    let row = []
    let used = 0
    for (const kid of kids) {
      const span = spans ? Math.min(cols, normalizeLayoutItem(kid.props?.layoutItem).span || 1) : 1
      if (used + span > cols && row.length) { rows.push(row); row = []; used = 0 }
      row.push({ kid, col: used, span, w: colW * span + columnGap * (span - 1) })
      used += span
    }
    if (row.length) rows.push(row)
    return rows
  }

  /**
   * Returns the frame's height after layout. `sync` comes from a multiples
   * parent: `slots` are the heights each child row must take (so slots line
   * up across members) and `h` the height every member shares.
   */
  function solveFrame(frame, box, depth, target, sync = null) {
    const layout = layoutOf(frame)
    const [pt, pr, pb, pl] = layout.padding
    const innerW = Math.max(1, box.w - pl - pr)
    const kids = flowChildren(childrenOf, frame, layout)
    const placements = []
    let contentH = 0
    let frameW = box.w
    const wrapCols = wrapsInto(layout, kids.length)

    if (layout.mode === 'multiples') {
      const cols = multiplesColumns(kids.length, layout.columns)
      // A lead member (row labels) takes its own width when the set is one row.
      const lead = layout.lead && cols > 1 && cols === kids.length ? Math.min(layout.lead, innerW / 2) : 0
      const colW = lead
        ? Math.max(1, (innerW - lead - layout.columnGap * (cols - 1)) / (cols - 1))
        : Math.max(1, (innerW - layout.columnGap * (cols - 1)) / cols)
      const widthOf = i => (lead && i === 0 ? lead : colW)
      const xOf = c => (lead && c > 0 ? lead + layout.columnGap + (c - 1) * (colW + layout.columnGap) : c * (colW + layout.columnGap))
      // Slot k is as tall as the tallest slot k among members built the same
      // way up to k (same kinds of child in slots 0..k): a heading row lines
      // up across every member, and a chip in one member does not open a gap
      // under a line of text in another.
      const measured = kids.map((kid, i) => slotHeights(kid, widthOf(i), depth))
      const signature = kids.map(kid => (layoutOf(kid) ? flowChildren(childrenOf, kid, layoutOf(kid)).map(c => c.type) : []))
      const syncs = kids.map((_, i) => {
        const own = measured[i]
        if (!own) return null
        const slots = own.map((_, k) => {
          const prefix = signature[i].slice(0, k + 1).join('>')
          return Math.max(...kids.map((__, j) => (measured[j] && signature[j].slice(0, k + 1).join('>') === prefix ? measured[j][k] || 0 : 0)))
        })
        return { slots, ...(layout.stretch ? { stretch: true } : {}) }
      })
      // Every member is as tall as the tallest.
      const memberH = Math.max(0, ...kids.map((kid, i) => heightOf(kid, widthOf(i), depth, syncs[i])))
      const rows = Math.ceil(kids.length / Math.max(1, cols))
      kids.forEach((kid, i) => {
        const r = Math.floor(i / cols)
        const c = i % cols
        const w = kid.type === 'group' ? kid.w : widthOf(i)
        const h = kid.type === 'group' ? kid.h : (stretchable(kid) ? memberH : heightOf(kid, widthOf(i), depth))
        placements.push({ kid, x: xOf(c), y: r * (memberH + layout.rowGap), w, h, sync: { ...(syncs[i] || {}), h: memberH } })
      })
      contentH = rows ? rows * memberH + (rows - 1) * layout.rowGap : 0
    } else if (layout.mode === 'grid' || wrapCols) {
      const cols = wrapCols || layout.columns
      const columnGap = wrapCols ? layout.gap : layout.columnGap
      const rowGap = wrapCols ? layout.gap : layout.rowGap
      const colW = Math.max(1, (innerW - columnGap * (cols - 1)) / cols)
      // Row-major, spans wrap to the next row when they don't fit.
      const rows = gridRows(kids, cols, colW, columnGap, !wrapCols)
      let y = 0
      rows.forEach((cells, r) => {
        for (const c of cells) c.h = c.kid.type === 'group' ? c.kid.h : heightOf(c.kid, c.w, depth)
        const rowH = Math.max(0, ...cells.map(c => c.h))
        for (const c of cells) {
          const align = normalizeLayoutItem(c.kid.props?.layoutItem).align || layout.align
          const w = c.kid.type === 'group' ? c.kid.w : c.w
          const h = align === 'stretch' && stretchable(c.kid) ? rowH : c.h
          const dy = align === 'center' ? (rowH - h) / 2 : align === 'end' ? rowH - h : 0
          placements.push({ kid: c.kid, x: c.col * (colW + columnGap), y: y + dy, w, h })
        }
        y += rowH + (r < rows.length - 1 ? rowGap : 0)
      })
      contentH = y
    } else if (layout.direction === 'column') {
      const sized = sizeColumn(layout, kids, innerW, depth)
      // A member of a set takes its set's slot heights, so rows line up.
      const advance = (s, i) => Math.max(s.h, sync?.slots?.[i] || 0)
      const gaps = layout.gap * Math.max(0, sized.length - 1) + sized.reduce((sum, s) => sum + (s.item.before || 0), 0)
      const natural = sized.reduce((sum, s, i) => sum + advance(s, i), 0) + gaps
      const frameH = Math.max(floorOf(layout, box), sync?.h || 0, natural + pt + pb)
      let spare = Math.max(0, frameH - pt - pb - natural)
      const growTotal = sized.reduce((sum, s) => sum + (s.kid.type === 'group' ? 0 : s.item.grow), 0)
      if (growTotal > 0) {
        for (const s of sized) if (s.kid.type !== 'group') s.h += spare * (s.item.grow / growTotal)
        spare = 0
      }
      let y = layout.justify === 'center' ? spare / 2 : layout.justify === 'end' ? spare : 0
      const between = layout.justify === 'space-between' && sized.length > 1 ? spare / (sized.length - 1) : 0
      sized.forEach((s, i) => {
        y += s.item.before || 0
        const x = s.align === 'center' ? (innerW - s.w) / 2 : s.align === 'end' ? innerW - s.w : 0
        // A stretched set: a box fills its slot's height, so a lane is one strip.
        const slot = advance(s, i)
        if (sync?.stretch && slot > s.h && stretchable(s.kid)) {
          placements.push({ kid: s.kid, x, y, w: s.w, h: slot, ...(layoutOf(s.kid) ? { sync: { h: slot } } : {}) })
        } else {
          placements.push({ kid: s.kid, x, y, w: s.w, h: s.h })
        }
        y += Math.max(s.h, slot) + layout.gap + between
      })
      contentH = natural
    } else {
      const row = solveRow(layout, kids, innerW, pl, pr, depth, box.w)
      frameW = row.frameW
      contentH = row.contentH
      placements.push(...row.placements)
    }

    const frameH = Math.max(floorOf(layout, box), sync?.h || 0, contentH + pt + pb)
    write(target, frame, { x: box.x, y: box.y, w: frameW, h: frameH })
    for (const p of placements) {
      place(p.kid, { x: box.x + pl + p.x, y: box.y + pt + p.y, w: p.w, h: p.h }, depth, target, p.sync || null)
    }
    shiftIgnoredChildren(frame, box, target)
    return frameH
  }

  solveFrame(root, { x: root.x, y: root.y, w: root.w, h: root.h }, 0, out)
  return out
}

/**
 * Default leaf height: keep the drawn height at the drawn width, scale it by
 * the change in width otherwise (fewer, longer lines). The canvas corrects it
 * on the next frame when the text measures itself.
 */
export function defaultMeasure(shape, width) {
  if (!shape.w || Math.abs(width - shape.w) < 1) return shape.h
  const lineH = (Number(shape.props?.fontSize) || 16) * (Number(shape.props?.lineHeight) || 1.3)
  const lines = Math.max(1, Math.round(shape.h / lineH))
  return Math.max(lineH, Math.ceil(lines * shape.w / width) * lineH)
}

/** Layout frames that are not inside another layout frame. */
export function layoutRoots(shapes) {
  const byId = new Map(shapes.map(s => [s.id, s]))
  return shapes.filter((s) => {
    if (!layoutOf(s)) return false
    let parent = s.parentId ? byId.get(s.parentId) : null
    let guard = 0
    while (parent && guard++ < 32) {
      if (layoutOf(parent)) return false
      parent = parent.parentId ? byId.get(parent.parentId) : null
    }
    return true
  })
}

/**
 * Every patch needed to bring all layout frames up to date, skipping boxes
 * that already match (within half a pixel), so applying them is idempotent.
 */
export function layoutPatches(shapes, opts) {
  const byId = new Map(shapes.map(s => [s.id, s]))
  const patches = []
  for (const root of layoutRoots(shapes)) {
    for (const [id, box] of solveLayout(shapes, root.id, opts)) {
      const s = byId.get(id)
      if (!s) continue
      const diff = {}
      for (const k of ['x', 'y', 'w', 'h']) if (Math.abs((s[k] ?? 0) - box[k]) > 0.5) diff[k] = box[k]
      // Groups derive w/h from refitGroupAncestors; never fight the store's group box.
      if (s.type === 'group') { delete diff.w; delete diff.h }
      // Text measures its own height; only push h when the width moved too.
      if (s.type === 'text' && diff.h !== undefined && diff.w === undefined) delete diff.h
      if (Object.keys(diff).length) patches.push({ id, ...diff })
    }
  }
  return patches
}

function round(v) {
  return Math.round(v * 2) / 2
}
