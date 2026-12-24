import { describe, expect, it } from 'vitest'
import { TRAY_FINISH, TRAY_KIND_SPECS, normalizeTrayFinish, planStagingTray } from './trayLayout.js'
import { isProvisionalTray, planKeepTray, readTray } from './trayKeep.js'
import { compileCanvasProgram } from '../canvas-program/compile.js'

const THEMES = ['Trust in sync', 'Finding things again', 'Capture is too slow', 'Organizing', 'Sharing breaks down', 'Pricing friction']
const LONG = 'Offline on the train, then everything duplicated when I got signal and I had to clean it all up by hand.'

function affinityItems() {
  return THEMES.flatMap((section, s) => Array.from({ length: 4 }, (_, i) => ({
    kind: 'note',
    text: i === 0 ? LONG : `${section} note ${i + 1}`,
    section,
    color: '#A8DAFF',
  })))
}

/** The board the batch would leave: one shape per create op, updates merged in. */
function boardFrom(ops, base = {}) {
  const shapes = { ...base }
  for (const op of ops) {
    const config = op.params?.config || {}
    if (op.actionType === 'create') {
      const { id, x, y, w, h, parentId, meta, ...props } = config
      shapes[id] = { id, type: op.params.type, x, y, w, h, parentId: parentId ?? null, meta: meta || {}, props }
    } else if (op.actionType === 'update') {
      const { id, x, y, w, h, parentId, meta, text } = config
      const prev = shapes[id]
      shapes[id] = { ...prev, x, y, w, h, parentId, meta: { ...prev.meta, ...meta }, props: { ...prev.props, ...(text ? { content: text } : {}) } }
    } else if (op.actionType === 'manipulate' && op.params?.operation === 'delete') {
      for (const id of op.params.targets) delete shapes[id]
    }
  }
  return shapes
}

const inside = (child, frame) => child.x >= frame.x - 1 && child.y >= frame.y - 1
  && child.x + child.w <= frame.x + frame.w + 1 && child.y + child.h <= frame.y + frame.h + 1
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe('tray finishes', () => {
  it('treats anything but committed as the provisional default', () => {
    expect(normalizeTrayFinish()).toBe(TRAY_FINISH.provisional)
    expect(normalizeTrayFinish('provisional')).toBe(TRAY_FINISH.provisional)
    expect(normalizeTrayFinish('committed')).toBe(TRAY_FINISH.committed)
    expect(normalizeTrayFinish('final')).toBe(TRAY_FINISH.committed)
  })

  describe('provisional presentation', () => {
    const plan = planStagingTray({ items: affinityItems(), title: 'Interviews', idPrefix: 'tray-p' })
    const configs = plan.ops.map(op => op.params.config)

    it('keeps the kicker to one short line', () => {
      const kicker = configs.find(c => c.meta?.role === 'tray-kicker')
      expect(kicker.content).toBe('PLACED HERE FOR NOW · 24 ITEMS')
    })

    it('writes section labels in readable sentence case', () => {
      const labels = configs.filter(c => c.meta?.role === 'tray-section-label')
      expect(labels.map(c => c.content)).toEqual(THEMES.map(t => `${t} · 4`))
      expect(labels[0].fontSize).toBeGreaterThanOrEqual(14)
    })

    it('remembers its finish, title and group names, and tags each item with its group', () => {
      const frame = configs[0]
      expect(frame.meta.tray).toMatchObject({ finish: 'provisional', title: 'Interviews', sectionLabels: THEMES })
      const items = configs.filter(c => c.meta?.role === 'tray-item')
      expect(items.every(c => THEMES.includes(c.meta.section))).toBe(true)
    })

    it('points to Keep this in the hint', () => {
      expect(configs.find(c => c.meta?.role === 'tray-hint').content).toMatch(/Keep this/)
    })

    it('gives a section that mixes images and notes the image shape, so photos are not cropped square', () => {
      const mixed = planStagingTray({
        items: [
          { kind: 'note', text: 'Why', section: 'Light' },
          { kind: 'image', src: 'data:image/png;base64,AA', section: 'Light' },
          { kind: 'image', src: 'data:image/png;base64,AA', section: 'Light' },
        ],
        idPrefix: 'tray-m',
      })
      const cell = mixed.sections[0].cell
      expect(cell.h / cell.w).toBeCloseTo(TRAY_KIND_SPECS.image.aspect, 1)
    })
  })

  describe('committed finish', () => {
    const plan = planStagingTray({ items: affinityItems(), title: 'Interviews', idPrefix: 'tray-c', finish: 'committed' })
    const configs = plan.ops.map(op => op.params.config)
    const frame = plan.frame

    it('drops the staging chrome and leads with a big title', () => {
      const roles = configs.map(c => c.meta?.role)
      expect(roles).not.toContain('tray-kicker')
      expect(roles).not.toContain('tray-hint')
      const title = configs.find(c => c.meta?.role === 'tray-title')
      expect(title.content).toBe('Interviews')
      expect(title.fontSize).toBeGreaterThanOrEqual(36)
    })

    it('gives every group a headed panel, headings as written', () => {
      const headings = configs.filter(c => c.meta?.role === 'tray-section-label')
      expect(headings.map(c => c.content)).toEqual(THEMES)
      expect(headings[0].fontSize).toBeGreaterThanOrEqual(20)
      expect(configs.filter(c => c.meta?.role === 'tray-panel')).toHaveLength(THEMES.length)
    })

    it('lays six small groups out in a grid, not one tall column', () => {
      expect(plan.stats.groupColumns).toBeGreaterThan(1)
      expect(frame.w / frame.h).toBeGreaterThan(1)
    })

    it('keeps full text and lets notes shrink to fit instead of clamping', () => {
      const first = configs.find(c => c.meta?.role === 'tray-item' && c.text?.startsWith('Offline'))
      expect(first.text).toBe(LONG)
      expect(first.meta.fitPolicy).toBe('shrink-font')
    })

    it('keeps every item inside the frame, with no overlaps between items or panels', () => {
      const items = configs.filter(c => c.meta?.role === 'tray-item')
      const panels = configs.filter(c => c.meta?.role === 'tray-panel')
      for (const c of [...items, ...panels]) expect(inside(c, frame)).toBe(true)
      for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) expect(overlap(items[i], items[j])).toBe(false)
      for (let i = 0; i < panels.length; i += 1) for (let j = i + 1; j < panels.length; j += 1) expect(overlap(panels[i], panels[j])).toBe(false)
      for (const item of items) {
        const panel = panels.find(p => p.meta.section === item.meta.section)
        expect(inside(item, panel)).toBe(true)
      }
    })

    it('puts three groups of four side by side, like an affinity wall', () => {
      const three = planStagingTray({ items: affinityItems().filter(i => THEMES.slice(0, 3).includes(i.section)), title: 'T', finish: 'committed' })
      expect(three.stats.groupColumns).toBe(3)
    })

    it('marks the frame as committed', () => {
      expect(configs[0].meta.tray).toMatchObject({ finish: 'committed', sectionLabels: THEMES })
    })
  })
})

describe('committed panels fit their items (A6-580)', () => {
  // Benchmark T4: a mood board, groups of 4, 3 and 4 (a note plus 4:3 images).
  const img = (section) => ({ kind: 'image', src: 'data:image/png;base64,x', width: 800, height: 600, section })
  const note = (text, section) => ({ kind: 'note', text, section })
  const items = [
    note('Pale wood and soft textiles keep the room warm.', 'Natural materials'), img('Natural materials'), img('Natural materials'), img('Natural materials'),
    note('Diffused light and no glare.', 'Soft light'), img('Soft light'), img('Soft light'),
    note('Muted sage, sand and dusty blue.', 'Quiet color'), img('Quiet color'), img('Quiet color'), img('Quiet color'),
  ]
  const configs = planStagingTray({ items, title: 'Calm teen room', idPrefix: 'tray-m', finish: 'committed' }).ops.map(op => op.params.config)
  const panels = configs.filter(c => c.meta?.role === 'tray-panel')
  const itemsIn = (panel) => configs.filter(c => c.meta?.role === 'tray-item' && c.meta.section === panel.meta.section)
  const PAD = 24
  const GUTTER = 20

  it('leaves no empty strip beside a group\'s items', () => {
    for (const panel of panels) {
      const right = Math.max(...itemsIn(panel).map(c => c.x + c.w))
      expect(panel.x + panel.w - right, panel.meta.section).toBeLessThanOrEqual(PAD + GUTTER)
    }
  })

  it('fills a short group to its row\'s height instead of leaving a strip below', () => {
    for (const panel of panels) {
      const bottom = Math.max(...itemsIn(panel).map(c => c.y + c.h))
      expect(panel.y + panel.h - bottom, panel.meta.section).toBeLessThanOrEqual(PAD + GUTTER)
    }
  })

  it('keeps panel edges aligned in each row and each column', () => {
    const rows = new Map()
    const cols = new Map()
    for (const p of panels) {
      rows.set(p.y, [...(rows.get(p.y) || []), p])
      cols.set(p.x, [...(cols.get(p.x) || []), p])
    }
    for (const row of rows.values()) expect(new Set(row.map(p => p.h)).size).toBe(1)
    for (const col of cols.values()) expect(new Set(col.map(p => p.w)).size).toBe(1)
  })
})

describe('Keep this', () => {
  const provisional = planStagingTray({ items: affinityItems(), title: 'Interviews', idPrefix: 'tray-k', origin: { x: 200, y: 300 } })
  const board = boardFrom(provisional.ops)
  const frameId = provisional.frameId

  it('reads a tray back: title, groups in order, and the chrome to replace', () => {
    expect(isProvisionalTray(board[frameId])).toBe(true)
    const tray = readTray(board, frameId)
    expect(tray.title).toBe('Interviews')
    expect(tray.items).toHaveLength(24)
    expect([...new Set(tray.items.map(i => i.section))]).toEqual(THEMES)
    expect(tray.chromeIds.length).toBeGreaterThan(0)
    expect(tray.chromeIds.every(id => board[id].meta.role !== 'tray-item')).toBe(true)
  })

  it('rebuilds the same groups as the committed finish in place, moving items, never recreating them', () => {
    const kept = planKeepTray({ shapes: board, frameId })
    expect(kept.ok).toBe(true)
    const creates = kept.operations.filter(op => op.actionType === 'create')
    const updates = kept.operations.filter(op => op.actionType === 'update')
    expect(creates.some(op => op.params.type === 'note')).toBe(false)
    expect(updates).toHaveLength(24)
    const frameOp = creates.find(op => op.params.type === 'frame')
    expect(frameOp.params.config).toMatchObject({ id: frameId, x: 200, y: 300 })
    expect(frameOp.params.config.meta.tray.finish).toBe('committed')

    // Moved items keep their old stacking, so the plan lifts them above the new panels.
    const last = kept.operations.at(-1)
    expect(last.params).toMatchObject({ operation: 'bringToFront' })
    expect(last.params.targets).toHaveLength(24)

    const after = boardFrom(kept.operations, board)
    expect(isProvisionalTray(after[frameId])).toBe(false)
    const items = Object.values(after).filter(s => s.parentId === frameId && s.meta.role === 'tray-item')
    expect(items).toHaveLength(24)
    expect(items.every(s => s.meta.fitPolicy === 'shrink-font')).toBe(true)
    for (const s of items) expect(inside(s, after[frameId])).toBe(true)
    // The old kicker and hint are gone.
    expect(Object.values(after).some(s => s.meta?.role === 'tray-kicker' || s.meta?.role === 'tray-hint')).toBe(false)
  })

  it('keeps a note the person dropped into the tray, instead of deleting it as chrome', () => {
    const withMine = { ...board, mine: { id: 'mine', type: 'note', x: 260, y: 360, w: 200, h: 200, parentId: frameId, meta: {}, props: { content: 'My own idea' } } }
    const tray = readTray(withMine, frameId)
    expect(tray.chromeIds).not.toContain('mine')
    expect(tray.items.at(-1)).toMatchObject({ adoptId: 'mine', section: 'Added later' })
    const kept = planKeepTray({ shapes: withMine, frameId })
    const deleted = kept.operations.filter(op => op.params?.operation === 'delete').flatMap(op => op.params.targets)
    expect(deleted).not.toContain('mine')
    const after = boardFrom(kept.operations, withMine)
    expect(after.mine.parentId).toBe(frameId)
    expect(after.mine.meta.section).toBe('Added later')
  })

  it('refuses a tray that is already kept, and a frame that is not a tray', () => {
    const kept = planKeepTray({ shapes: board, frameId })
    const after = boardFrom(kept.operations, board)
    expect(planKeepTray({ shapes: after, frameId }).ok).toBe(false)
    const plain = { f: { id: 'f', type: 'frame', x: 0, y: 0, w: 10, h: 10, meta: {}, props: { label: 'Frame' } } }
    expect(planKeepTray({ shapes: plain, frameId: 'f' }).error).toMatch(/not a staging tray/)
  })

  it('reads group names from the labels of trays made before finishes existed', () => {
    const legacy = structuredClone(board)
    delete legacy[frameId].meta.tray.sectionLabels
    for (const s of Object.values(legacy)) {
      if (s.meta?.role === 'tray-item') delete s.meta.section
      if (s.meta?.role === 'tray-section-label') s.props.content = s.props.content.toUpperCase()
    }
    expect([...new Set(readTray(legacy, frameId).items.map(i => i.section))]).toEqual(
      THEMES.map(t => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase()),
    )
  })

  it('is a canvas program op for Em and outside agents', () => {
    const storeState = { shapes: board, camera: { x: 0, y: 0, zoom: 1 } }
    const compiled = compileCanvasProgram({ program: { version: 1, steps: [{ op: 'keepTray', frameId }] }, storeState })
    expect(compiled.errors).toEqual([])
    expect(compiled.ok).toBe(true)
    expect(compiled.plannedAnchors[0].tray).toMatchObject({ frameId, finish: 'committed' })
    const missing = compileCanvasProgram({ program: { version: 1, steps: [{ op: 'keepTray' }] }, storeState })
    expect(missing.errors.join(' ')).toMatch(/frameId/)
  })
})
