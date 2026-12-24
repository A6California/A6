/**
 * livePage — turn a composed page into live layout frames.
 *
 * composePage works out where every block sits. This pass keeps that first
 * picture exactly and restates it as structure the canvas can keep laid out
 * (src/canvas-engine/layout/flowLayout.js):
 *
 *   page frame        stack, padding = the page margins, blocks in reading order
 *   ├ eyebrow / lede  a text straight in the stack (it measures itself)
 *   ├ title + byline  a small stack box
 *   ├ grid block      a grid box; each cell a stack box (or a fixed box for a picture)
 *   └ columns, flow,  a fixed box that moves as one unit
 *     diagram, image
 *
 * Space between blocks becomes each block's `before`, so the page opens as it
 * was composed. Counter, footer and nav hint stay where they are (`ignore`).
 * After that, typing a longer lede pushes everything below it down.
 */

import { randomUUID } from 'crypto'

const cfg = op => op.params.config
// Connectors carry end points, not a box; they follow the shapes they bind to.
const boxed = op => Number.isFinite(cfg(op).y) && Number.isFinite(cfg(op).h)
const top = op => cfg(op).y
const bottom = op => cfg(op).y + cfg(op).h
const isText = op => op.params.type === 'text'
const space = n => Math.round(n)

function loosen(op, layoutItem) {
  const c = cfg(op)
  delete c.fixedHeight
  if (layoutItem && Object.keys(layoutItem).length) c.layoutItem = { ...(c.layoutItem || {}), ...layoutItem }
  return op
}

/**
 * @param {object} args
 * @param {object[]} args.ops      the page's ops, page frame first
 * @param {Array<{start:number,end:number,cells?:object}>} args.ranges  op ranges, one per block
 * @param {{x:number,y:number,w:number,h:number}} args.content  the content column on the page
 * @param {number} args.margin
 * @param {string} args.idPrefix
 * @param {string} args.source     meta.source for new boxes
 * @param {string} args.styleId
 * @returns {object[]} new op list
 */
export function livenPage({ ops, ranges, content, margin, idPrefix, source, styleId }) {
  const page = ops[0]
  const pageId = cfg(page).id
  let n = 0
  const boxOp = ({ parentId, x, y, w, h, layout, layoutItem }) => ({
    opId: randomUUID(),
    actionType: 'create',
    params: {
      type: 'frame',
      config: {
        id: `${idPrefix}-box-${(n += 1)}`,
        parentId,
        x: Math.round(x),
        y: Math.round(y),
        w: Math.max(1, Math.round(w)),
        h: Math.max(1, Math.round(h)),
        label: '',
        background: 'transparent',
        ...(layout ? { layout } : {}),
        ...(layoutItem && Object.keys(layoutItem).length ? { layoutItem } : {}),
        meta: { source, role: 'layout-box', styleId, zIndexHint: 'content' },
      },
    },
  })
  const reparent = (op, parentId) => { cfg(op).parentId = parentId; return op }

  // A stack of texts (title + byline, label + list, a grid cell): each keeps
  // the space it had above it.
  const textStack = (texts, parentId, box, layoutItem) => {
    const frame = boxOp({ parentId, ...box, layout: { mode: 'stack', gap: 0, padding: 0 }, layoutItem })
    const id = cfg(frame).id
    const kids = texts.map((t, i) => loosen(reparent(t, id), i ? { before: space(top(t) - bottom(texts[i - 1])) } : null))
    return [frame, ...kids]
  }
  // A unit that keeps its own drawing (columns, a diagram, a picture): every
  // shape stays put inside one box, and the box moves in the flow.
  const fixedBox = (slice, parentId, layoutItem) => {
    const shaped = slice.filter(boxed)
    const x = Math.min(...shaped.map(o => cfg(o).x))
    const y = Math.min(...shaped.map(top))
    const r = Math.max(...shaped.map(o => cfg(o).x + cfg(o).w))
    const b = Math.max(...shaped.map(bottom))
    const frame = boxOp({ parentId, x, y, w: r - x, h: b - y, layoutItem })
    return [frame, ...slice.map(o => reparent(o, cfg(frame).id))]
  }

  const firstOf = new Map()
  const inRange = new Set()
  let prevBottom = null
  let padTop = null
  for (const r of ranges) {
    const slice = ops.slice(r.start, r.end)
    if (!slice.some(boxed)) continue
    slice.forEach(o => inRange.add(o))
    const t = Math.min(...slice.filter(boxed).map(top))
    const b = Math.max(...slice.filter(boxed).map(bottom))
    if (padTop == null) padTop = t - cfg(page).y
    const before = prevBottom == null ? {} : { before: space(t - prevBottom) }
    prevBottom = b
    let made
    if (r.cells?.list?.length) {
      const g = r.cells
      const grid = boxOp({ parentId: pageId, x: content.x, y: t, w: content.w, h: b - t, layout: { mode: 'grid', columns: g.columns, columnGap: space(g.gutter), rowGap: space(g.rowGap), padding: 0 }, layoutItem: before })
      const gridId = cfg(grid).id
      made = [grid]
      for (const cell of g.list) {
        const cellOps = ops.slice(cell.start, cell.end)
        if (!cellOps.length) continue
        const box = { x: cell.x, y: cell.y, w: cell.w, h: cell.h }
        made.push(...(cell.picture || !cellOps.every(isText)
          ? fixedBox(cellOps, gridId)
          : textStack(cellOps, gridId, box)))
      }
    } else if (slice.length === 1 && isText(slice[0])) {
      made = [loosen(slice[0], before)]
    } else if (slice.length === 1 && cfg(slice[0]).meta?.role === 'rule') {
      const c = cfg(slice[0])
      const align = c.w >= content.w - 1 ? 'stretch' : c.x - content.x > 1 ? 'center' : 'start'
      c.layoutItem = { ...before, align }
      made = [slice[0]]
    } else if (slice.every(isText)) {
      made = textStack(slice, pageId, { x: content.x, y: t, w: content.w, h: b - t }, before)
    } else {
      made = fixedBox(slice, pageId, before)
    }
    firstOf.set(slice[0], made)
  }
  if (!firstOf.size) return ops

  cfg(page).layout = { mode: 'stack', gap: 0, padding: [space(padTop), margin, margin, margin], hug: false }
  const out = [page]
  for (const op of ops.slice(1)) {
    if (firstOf.has(op)) out.push(...firstOf.get(op))
    else if (!inRange.has(op)) {
      // Page furniture (counter, footer, nav) keeps its place.
      cfg(op).layoutItem = { ...(cfg(op).layoutItem || {}), ignore: true }
      out.push(op)
    }
  }
  return out
}
