import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { buildStoreState } from '../../../src/runtime/store-state.js'
import { GLANCE_RENDER_TIMEOUT_MS, createLocalGlance, glanceBoardReader } from '../../../src/runtime/glance.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../../../src/runtime/action-registry.js'
import { GLANCE_IMAGE, createGlanceTurn, dropUsedGlanceImages, toolMessageContent } from './boardGlance.js'

const box = (id, content, x, y, type = 'rectangle') => ({ id, type, x, y, w: 260, h: 105, props: { content } })
const board = (shapes) => buildBoardIndex(buildStoreState({ shapes }))
const PNG = 'data:image/png;base64,iVBORw0KGgo='
const start = [box('text-1', 'eBook UX research 101', 0, 0, 'text')]
const made = [...start, box('em-a', '1 · Define the goal', 600, 0), box('em-b', '2 · Select users', 1060, 0), box('mindnode-r', 'Identify learning questions', 600, 400, 'mindnode')]

function turnWith({ previous = board(start), refresh }) {
  const plans = []
  const t = createGlanceTurn({
    enabled: true,
    previous,
    current: board(start),
    refresh,
    render: async (plan) => { plans.push(plan); return { dataUrl: PNG, mime: 'image/png' } },
  })
  return { t, plans }
}

// Test run 2026-11-22: glance after Em's own change_board / mind_map in the same turn read the board from turn start.
describe('glance after an edit lands in the same turn', () => {
  it('target changes shows the shapes the turn just made', async () => {
    const { t, plans } = turnWith({ refresh: async () => board(made) })
    t.noteBoardChanged()
    const seen = await t.tool({ target: 'changes' })
    expect(seen.ok).toBe(true)
    expect(plans[0].keyIds).toEqual(expect.arrayContaining(['em-a', 'em-b', 'mindnode-r']))
    expect(seen.key).toContain('(added) — id em-a')
  })

  it('a second look at the view after the edit has a new plan fingerprint, so the browser draws it again', async () => {
    const viewport = { x: -100, y: -100, width: 1600, height: 900 }
    const plans = []
    const t = createGlanceTurn({ enabled: true, previous: board(start), current: board(start), viewport, refresh: async () => board(made), render: async (plan) => { plans.push(plan); return { dataUrl: PNG } } })
    await t.tool({ target: 'view' })
    t.noteBoardChanged()
    await t.tool({ target: 'view' })
    expect(plans).toHaveLength(2)
    expect(plans[1].fingerprint).not.toBe(plans[0].fingerprint)
    expect(plans[1].keyIds).toEqual(expect.arrayContaining(['em-a', 'em-b']))
  })

  it('target shapeIds finds ids made this turn, mind map nodes included', async () => {
    const { t } = turnWith({ refresh: async () => board(made) })
    t.noteBoardChanged()
    const seen = await t.tool({ target: 'shapeIds', shapeIds: ['em-a', 'mindnode-r'] })
    expect(seen.ok).toBe(true)
    expect(seen.key).toContain('id mindnode-r')
  })

  it('with no earlier reply, changes compares with the board the turn started from', async () => {
    const { t } = turnWith({ previous: null, refresh: async () => board(made) })
    expect((await t.tool({ target: 'changes' })).reason).toBe('no earlier board to compare with')
    t.noteBoardChanged()
    const seen = await t.tool({ target: 'changes' })
    expect(seen.ok).toBe(true)
    expect(seen.key).toContain('id em-b')
    expect(seen.key).not.toContain('id text-1 ')
  })

  it('reads the board once per landed edit, and keeps the old board when the read fails', async () => {
    let reads = 0
    const { t } = turnWith({ refresh: async () => { reads += 1; throw new Error('window gone') } })
    t.noteBoardChanged()
    expect((await t.tool({ target: 'shapeIds', shapeIds: ['text-1'] })).ok).toBe(true)
    expect((await t.tool({ target: 'shapeIds', shapeIds: ['text-1'] })).ok).toBe(true)
    expect(reads).toBe(1)
  })
})

describe('glanceBoardReader', () => {
  it('uses the window board after it settles, and Em\'s copy when the window does not answer', async () => {
    const state = buildStoreState({ shapes: start })
    const fromWindow = glanceBoardReader({ readBoard: async ({ settle }) => (settle ? buildStoreState({ shapes: made }).shapes : null), getStoreState: () => state, buildIndex: buildBoardIndex })
    expect(Object.keys((await fromWindow()).shapes)).toContain('mindnode-r')
    const fallback = glanceBoardReader({ readBoard: async () => null, getStoreState: () => state, buildIndex: buildBoardIndex })
    expect(Object.keys((await fallback()).shapes)).toEqual(['text-1'])
  })
})

describe('viewport after an edit', () => {
  it('a view glance crops the camera the edit moved, not the turn-start one', async () => {
    const plans = []
    const t = createGlanceTurn({
      enabled: true,
      previous: board(start),
      current: board(start),
      viewport: { x: 0, y: 0, width: 800, height: 600 },
      refresh: async () => ({ ...board(made), viewport: { x: 2000, y: 1000, width: 1600, height: 900 } }),
      render: async (plan) => { plans.push(plan); return { dataUrl: PNG } },
    })
    await t.tool({ target: 'view' })
    t.noteBoardChanged()
    await t.tool({ target: 'view' })
    expect(plans[0].crop).toMatchObject({ x: 0, y: 0 })
    expect(plans[1].crop).toMatchObject({ x: 2000, y: 1000 })
  })

  it('a refresh without a viewport keeps the one the turn began with', async () => {
    const plans = []
    const t = createGlanceTurn({
      enabled: true,
      previous: board(start),
      current: board(start),
      viewport: { x: 0, y: 0, width: 800, height: 600 },
      refresh: async () => board(made),
      render: async (plan) => { plans.push(plan); return { dataUrl: PNG } },
    })
    t.noteBoardChanged()
    await t.tool({ target: 'view' })
    expect(plans[0].crop).toMatchObject({ x: 0, y: 0 })
  })

  it('glanceBoardReader carries the window viewport from a snapshot', async () => {
    const state = buildStoreState({ shapes: start })
    const viewport = { x: 5, y: 6, width: 700, height: 500 }
    const reader = glanceBoardReader({ readBoardSnapshot: async () => ({ shapes: buildStoreState({ shapes: made }).shapes, viewport }), getStoreState: () => state, buildIndex: buildBoardIndex })
    const index = await reader()
    expect(index.viewport).toEqual(viewport)
    expect(Object.keys(index.shapes)).toContain('em-a')
  })
})

describe('changes after Em edited this turn', () => {
  it('compares with the board the turn began on, not the last reply, so earlier user edits stay out', async () => {
    const userEdit = box('user-new', 'added between replies', 0, 3000)
    const plans = []
    const t = createGlanceTurn({
      enabled: true,
      previous: board(start),
      current: board([...start, userEdit]),
      refresh: async () => board([...start, userEdit, box('em-a', 'mine', 600, 0)]),
      render: async (plan) => { plans.push(plan); return { dataUrl: PNG } },
    })
    t.noteBoardChanged()
    await t.tool({ target: 'changes' })
    expect(plans[0].keyIds).toContain('em-a')
    expect(plans[0].keyIds).not.toContain('user-new')
  })

  it('before any edit, changes still compares with the last reply', async () => {
    const userEdit = box('user-new', 'added between replies', 0, 3000)
    const plans = []
    const t = createGlanceTurn({ enabled: true, previous: board(start), current: board([...start, userEdit]), render: async (plan) => { plans.push(plan); return { dataUrl: PNG } } })
    await t.tool({ target: 'changes' })
    expect(plans[0].keyIds).toContain('user-new')
  })
})

describe('glance turn: the visual receipt and the look cap', () => {
  const planned = (opts = {}) => {
    const plans = []
    const t = createGlanceTurn({
      enabled: true,
      previous: board(start),
      current: board(start),
      viewport: { x: 0, y: 0, width: 800, height: 600 },
      refresh: async () => board(made),
      render: async (plan) => { plans.push(plan); return { dataUrl: PNG, mime: 'image/png' } },
      ...opts,
    })
    return { t, plans }
  }

  it('receipt draws what changed, with the image and key, and spends no look or check', async () => {
    const { t } = planned()
    t.noteBoardChanged()
    const receipt = await t.receipt(['em-a'])
    expect(receipt.ok).toBe(true)
    expect(receipt.key).toContain('id em-a')
    expect(receipt[GLANCE_IMAGE].dataUrl).toBe(PNG)
    const counts = t.counts()
    expect(counts).toMatchObject({ receipts: 1, tool: 0, check: 0 })
    // The two looks and the check after a change are all still there.
    expect((await t.tool({ target: 'view' })).ok).toBe(true)
    expect((await t.tool({ target: 'view' })).ok).toBe(true)
    expect((await t.tool({ target: 'view' })).reason).toMatch(/limit reached/)
  })

  it('receipt falls back to the touched ids when nothing differs, and is { ok: false } when nothing can be drawn', async () => {
    const same = planned({ refresh: async () => board(start) })
    same.t.noteBoardChanged()
    const fallback = await same.t.receipt(['text-1'])
    expect(fallback.ok).toBe(true)
    expect(fallback.key).toContain('id text-1')
    const none = planned({ refresh: async () => board(start) })
    none.t.noteBoardChanged()
    expect(await none.t.receipt([])).toEqual({ ok: false })
    const failing = planned({ render: async () => ({ error: 'boom' }) })
    failing.t.noteBoardChanged()
    expect(await failing.t.receipt(['em-a'])).toEqual({ ok: false })
    expect(await createGlanceTurn({ enabled: false }).receipt(['x'])).toEqual({ ok: false })
  })

  it('toolCap raises the looks a turn gets', async () => {
    const { t } = planned({ toolCap: 4 })
    for (let i = 0; i < 4; i += 1) expect((await t.tool({ target: 'view' })).ok).toBe(true)
    expect((await t.tool({ target: 'view' })).reason).toMatch(/limit reached: 4 glances/)
  })

  it('a receipt on a tool result is an image part for one round, then its key and a note', async () => {
    const { t } = planned()
    t.noteBoardChanged()
    const receipt = await t.receipt(['em-a'])
    const { ok: _ok, ...result } = receipt
    const message = { role: 'tool', content: toolMessageContent({ confirmed: true, ...result, [GLANCE_IMAGE]: receipt[GLANCE_IMAGE] }) }
    expect(message.content.some((part) => part.type === 'image_url')).toBe(true)
    const messages = [message]
    dropUsedGlanceImages(messages)
    expect(JSON.stringify(messages)).toContain('image_url')
    dropUsedGlanceImages(messages)
    expect(JSON.stringify(messages)).not.toContain('image_url')
    expect(JSON.stringify(messages)).toContain('picture already shown earlier')
  })
})

// A backgrounded or slow tab: the first look's time-out is the whole wait, not two of them.
describe('visual receipt when the browser does not answer', () => {
  afterEach(() => {
    vi.useRealTimers()
    __resetActionRegistryForTests()
  })

  /** A turn wired like the runtime: the render is a real request to the window, over a fake stream. */
  const localTurn = (onRequest = () => {}) => {
    const requests = []
    const sse = { write: (event) => { requests.push(event); onRequest(event, requests.length) } }
    const t = createLocalGlance({
      sse,
      enabled: true,
      previous: board(start),
      current: board(start),
      viewport: { x: 0, y: 0, width: 800, height: 600 },
      refresh: async () => board(made),
    })
    t.noteBoardChanged()
    return { t, requests }
  }

  it('asks the window once and waits one time-out, then answers { ok: false }', async () => {
    vi.useFakeTimers()
    const { t, requests } = localTurn()
    const began = Date.now()
    let waited = null
    const pending = t.receipt(['em-a']).then((receipt) => { waited = Date.now() - began; return receipt })
    await vi.advanceTimersByTimeAsync(GLANCE_RENDER_TIMEOUT_MS - 1)
    expect(waited).toBeNull()
    // Well past a second time-out: a second request would show up here.
    await vi.advanceTimersByTimeAsync(GLANCE_RENDER_TIMEOUT_MS * 3)
    expect(await pending).toEqual({ ok: false })
    expect(waited).toBe(GLANCE_RENDER_TIMEOUT_MS)
    expect(requests.filter((event) => event.type === 'action_request')).toHaveLength(1)
    expect(requests[0].params.plan.target).toBe('changes')
    // One look failed, no receipt, and none of Em's looks or her check were spent.
    expect(t.counts()).toMatchObject({ failed: 1, tool: 0, check: 0 })
    expect(t.counts().receipts).toBeUndefined()
  })

  it('a render that returns nothing counts as no answer: one request', async () => {
    const plans = []
    const t = createGlanceTurn({
      enabled: true,
      previous: board(start),
      current: board(start),
      refresh: async () => board(made),
      render: async (plan) => { plans.push(plan); return null },
    })
    t.noteBoardChanged()
    expect(await t.receipt(['em-a'])).toEqual({ ok: false })
    expect(plans).toHaveLength(1)
    expect(t.counts()).toMatchObject({ failed: 1 })
  })

  it('still falls back to the touched ids when the window answers with an error', async () => {
    vi.useFakeTimers()
    const { t, requests } = localTurn((event, n) => {
      if (n === 1) resolvePendingAction(event.actionId, { error: 'canvas not ready' })
      else resolvePendingAction(event.actionId, { dataUrl: PNG, mime: 'image/png' })
    })
    const receipt = await t.receipt(['em-a'])
    expect(receipt.ok).toBe(true)
    expect(receipt.key).toContain('id em-a')
    expect(requests.map((event) => event.params.plan.target)).toEqual(['changes', 'shapeIds'])
    expect(t.counts()).toMatchObject({ failed: 1, receipts: 1, tool: 0, check: 0 })
  })

  it('still falls back when a render throws, and when both looks fail the answer is { ok: false }', async () => {
    const plans = []
    const t = createGlanceTurn({
      enabled: true,
      previous: board(start),
      current: board(start),
      refresh: async () => board(made),
      render: async (plan) => { plans.push(plan); throw new Error('boom') },
    })
    t.noteBoardChanged()
    expect(await t.receipt(['em-a'])).toEqual({ ok: false })
    expect(plans.map((plan) => plan.target)).toEqual(['changes', 'shapeIds'])
    expect(t.counts()).toMatchObject({ failed: 2 })
  })

  it('a first look that draws is one request and no fallback', async () => {
    vi.useFakeTimers()
    const { t, requests } = localTurn((event) => resolvePendingAction(event.actionId, { dataUrl: PNG, mime: 'image/png' }))
    const receipt = await t.receipt(['em-a'])
    expect(receipt.ok).toBe(true)
    expect(receipt[GLANCE_IMAGE].dataUrl).toBe(PNG)
    expect(requests).toHaveLength(1)
    expect(t.counts()).toMatchObject({ receipts: 1, failed: 0 })
  })
})
