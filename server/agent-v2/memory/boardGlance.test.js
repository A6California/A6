import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { buildStoreState } from '../../../src/runtime/store-state.js'
import {
  GLANCE_DROPPED_NOTE,
  GLANCE_IMAGE,
  GLANCE_TOOL_CAP,
  createGlanceTurn,
  dropUsedGlanceImages,
  glanceToolSchema,
  historyForModel,
  lookedLine,
  toolMessageContent,
  userContentWithGlance,
} from './boardGlance.js'

const note = (id, content, x, y) => ({ id, type: 'note', x, y, w: 200, h: 120, props: { content } })
const draw = (id, x, y) => ({ id, type: 'draw', x, y, w: 200, h: 150, props: {} })
const board = (shapes) => buildBoardIndex(buildStoreState({ shapes }))
const base = [note('n1', 'Trip', 0, 0), note('n2', 'Budget', 400, 0)]
const PNG = 'data:image/png;base64,iVBORw0KGgo='

function turn({ shapes = [...base, draw('d1', 0, 200)], enabled = true, render } = {}) {
  const renders = []
  const t = createGlanceTurn({
    enabled,
    previous: board(base),
    current: board(shapes),
    render: render || (async (plan) => { renders.push(plan); return { dataUrl: PNG, bytes: 900, ms: 12, mime: 'image/png' } }),
  })
  return { t, renders }
}

describe('glance tool description', () => {
  it('describes the tool factually, with no usage rules', () => {
    const text = glanceToolSchema.function.description
    expect(text).toMatch(/small picture of part of the board/)
    expect(text).toMatch(/Text changes are already in your notes/)
    expect(text).not.toMatch(/\b(must|should|always|never|only use|do not)\b/i)
  })
})

describe('auto glance', () => {
  it('attaches one glance for a visual change, at most once per turn', async () => {
    const { t, renders } = turn()
    const first = await t.auto()
    expect(first.key).toMatch(/^\[Glance: changes since your last reply/)
    expect(first.key).toContain('1 = drawing (added) — id d1')
    expect(await t.auto()).toBeNull()
    expect(renders).toHaveLength(1)
    const content = userContentWithGlance('[Observed…]\n\nwhat did I do?', first)
    expect(content[0]).toEqual({ type: 'text', text: `[Observed…]\n\nwhat did I do?\n\n${first.key}` })
    expect(content[1]).toMatchObject({ type: 'image_url', imageUrl: { url: PNG }, image_url: { url: PNG } })
  })

  it('never attaches for text-only changes, or when the host cannot glance', async () => {
    const text = turn({ shapes: [...base, note('n3', 'Ferry', 0, 300)] })
    expect(text.t.wantsAuto()).toBe(false)
    expect(await text.t.auto()).toBeNull()
    expect(text.renders).toHaveLength(0)
    const off = turn({ enabled: false })
    expect(await off.t.auto()).toBeNull()
    expect(userContentWithGlance('hi', null)).toBe('hi')
  })

  it('skips quietly when the board does not answer', async () => {
    const { t } = turn({ render: async () => ({ error: 'timed out' }) })
    expect(await t.auto()).toBeNull()
    expect(t.counts()).toMatchObject({ auto: 0, failed: 1 })
  })
})

describe('glance tool caps', () => {
  it('two per turn, then a factual limit', async () => {
    const { t, renders } = turn()
    const a = await t.tool({ target: 'changes' })
    const b = await t.tool({ target: 'shapeIds', shapeIds: ['n2'] })
    const c = await t.tool({ target: 'view' })
    expect(a.ok && b.ok).toBe(true)
    expect(a[GLANCE_IMAGE]).toEqual({ dataUrl: PNG, mime: 'image/png' })
    expect(c).toEqual({ ok: false, reason: `limit reached: ${GLANCE_TOOL_CAP} glances per turn` })
    expect(renders).toHaveLength(2)
  })

  it('holds the cap when calls in one round run side by side', async () => {
    const { t, renders } = turn()
    const results = await Promise.all([1, 2, 3].map(() => t.tool({ target: 'changes' })))
    expect(results.map((r) => r.ok)).toEqual([true, true, false])
    expect(renders).toHaveLength(2)
  })

  it('the auto glance does not use up the tool glances', async () => {
    const { t } = turn()
    await t.auto()
    expect((await t.tool({ target: 'changes' })).ok).toBe(true)
    expect((await t.tool({ target: 'changes' })).ok).toBe(true)
    expect((await t.tool({ target: 'changes' })).ok).toBe(false)
  })

  it('keeps one check after a change lands, even when the looks are spent', async () => {
    // Recreates the 2026-11-11 organize turn: both glances went on finding
    // duplicates, so "Check the resulting layout" had nothing left to look with.
    const { t, renders } = turn()
    expect((await t.tool({ target: 'selection' })).ok).toBe(false)
    expect((await t.tool({ target: 'changes' })).ok).toBe(true)
    expect((await t.tool({ target: 'shapeIds', shapeIds: ['n2'] })).ok).toBe(true)
    expect((await t.tool({ target: 'changes' })).ok).toBe(false)
    t.noteBoardChanged()
    const check = await t.tool({ target: 'changes' })
    expect(check.ok).toBe(true)
    expect(await t.tool({ target: 'changes' })).toEqual({
      ok: false,
      reason: `limit reached: ${GLANCE_TOOL_CAP} glances per turn, and the check after your change is used`,
    })
    expect(renders).toHaveLength(3)
    expect(t.counts()).toMatchObject({ tool: 2, check: 1, refused: 2 })
  })

  it('a check slot is not taken while tool glances remain, and a failed check is given back', async () => {
    let fail = true
    const { t } = turn({ render: async () => (fail ? { error: 'timed out' } : { dataUrl: PNG, bytes: 9, ms: 1 }) })
    t.noteBoardChanged()
    fail = false
    await t.tool({ target: 'changes' })
    await t.tool({ target: 'changes' })
    t.noteBoardChanged()
    fail = true
    expect((await t.tool({ target: 'changes' })).ok).toBe(false)
    fail = false
    expect((await t.tool({ target: 'changes' })).ok).toBe(true)
    expect(t.counts()).toMatchObject({ tool: 2, check: 1 })
  })

  it('refusals from the planner are plain and cost nothing', async () => {
    const { t, renders } = turn()
    expect(await t.tool({ target: 'selection' })).toEqual({ ok: false, reason: 'nothing is selected' })
    expect(renders).toHaveLength(0)
    expect((await t.tool({ target: 'changes' })).ok).toBe(true)
  })
})

describe('tool message content', () => {
  it('JSON copies never carry the image; the tool message does', async () => {
    const { t } = turn()
    const result = await t.tool({ target: 'changes' })
    expect(JSON.stringify(result)).not.toContain('base64')
    expect(JSON.stringify({ ...result })).not.toContain('base64')
    const content = toolMessageContent(result)
    expect(content[0].type).toBe('text')
    // The key is its own text part right before the picture, not repeated in the JSON.
    expect(JSON.parse(content[0].text)).toEqual({ ok: true, size: result.size })
    expect(content[1]).toEqual({ type: 'text', text: result.key })
    expect(content[1].text).toContain('id d1')
    expect(content[2].imageUrl.url).toBe(PNG)
    expect(toolMessageContent({ ok: true })).toBe('{"ok":true}')
  })
})

describe('drop a glance picture after the round that saw it', () => {
  const images = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p?.type === 'image_url').length

  it('auto: the picture rides the first round; later rounds get the full key and the note', async () => {
    const { t } = turn()
    const glance = await t.auto()
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: userContentWithGlance('what did I do?', glance) },
    ]
    expect(dropUsedGlanceImages(messages)).toBe(0)
    expect(images(messages)).toBe(1)
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'u1', name: 'update_shape' }] })
    messages.push({ role: 'tool', toolCallId: 'u1', content: '{"ok":true}' })
    expect(dropUsedGlanceImages(messages)).toBe(1)
    expect(images(messages)).toBe(0)
    expect(messages[1].content).toBe(`what did I do?\n\n${glance.key}\n${GLANCE_DROPPED_NOTE}`)
    expect(messages[1].content).toContain('1 = drawing (added) — id d1')
    expect(GLANCE_DROPPED_NOTE).toContain('picture already shown earlier this turn')
    expect(GLANCE_DROPPED_NOTE).toContain('specific unresolved visual detail')
    // Round 3: still gone, still counted as a saved image round; text unchanged.
    expect(dropUsedGlanceImages(messages)).toBe(1)
    expect(messages[1].content).toBe(`what did I do?\n\n${glance.key}\n${GLANCE_DROPPED_NOTE}`)
  })

  it('tool: each glance is dropped after its own round; a second glance gets a fresh picture', async () => {
    const { t } = turn({ shapes: [...base, draw('d1', 0, 200), note('n3', 'Ferry', 0, 400)] })
    const messages = [{ role: 'user', content: 'look' }]
    expect(dropUsedGlanceImages(messages)).toBe(0) // round 1
    const first = await t.tool({ target: 'changes' })
    messages.push({ role: 'tool', toolCallId: 'g1', content: toolMessageContent(first) })
    expect(dropUsedGlanceImages(messages)).toBe(0) // round 2 sees the first picture
    expect(images(messages)).toBe(1)
    const second = await t.tool({ target: 'shapeIds', shapeIds: ['n3'] })
    messages.push({ role: 'tool', toolCallId: 'g2', content: toolMessageContent(second) })
    expect(dropUsedGlanceImages(messages)).toBe(1) // round 3: first dropped, second fresh
    expect(images(messages)).toBe(1)
    expect(messages[1].content).toBe(`${JSON.stringify({ ok: true, size: first.size })}\n${first.key}\n${GLANCE_DROPPED_NOTE}`)
    expect(messages[1].content).toContain('id d1')
    expect(messages[2].content[2].imageUrl.url).toBe(PNG)
    expect(dropUsedGlanceImages(messages)).toBe(2) // round 4: both gone
    expect(images(messages)).toBe(0)
    expect(messages[2].content).toContain('id n3')
    expect(messages[2].content.endsWith(`${second.key}\n${GLANCE_DROPPED_NOTE}`)).toBe(true)
  })

  it('leaves other images alone', () => {
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'this photo' }, { type: 'image_url', imageUrl: { url: PNG } }] }]
    expect(dropUsedGlanceImages(messages)).toBe(0)
    expect(dropUsedGlanceImages(messages)).toBe(0)
    expect(images(messages)).toBe(1)
  })

  it('journal counts add up what the loop saved', async () => {
    const { t } = turn()
    await t.auto()
    t.noteImageRoundsSaved(2)
    t.noteImageRoundsSaved(undefined)
    expect(t.counts()).toMatchObject({ auto: 1, imageRoundsSaved: 2 })
  })
})

describe('history', () => {
  it('replaces images with one line and folds the saved line into the text', () => {
    const history = historyForModel([
      { role: 'user', content: [{ type: 'text', text: 'what did I circle?' }, { type: 'image_url', imageUrl: { url: PNG } }] },
      { role: 'assistant', content: 'The Trip note.' },
      { role: 'user', content: 'and now?', looked: '(looked at: area around "Trip")' },
      { role: 'user', content: 'ignored', looked: 'not a glance line' },
      { role: 'assistant', content: '' },
    ])
    expect(history).toEqual([
      { role: 'user', content: 'what did I circle?\n\n(looked at: part of the board)' },
      { role: 'assistant', content: 'The Trip note.' },
      { role: 'user', content: 'and now?\n\n(looked at: area around "Trip")' },
      { role: 'user', content: 'ignored' },
    ])
    expect(JSON.stringify(history)).not.toContain('base64')
  })

  it('one line per turn, named by the area looked at', async () => {
    const { t } = turn()
    expect(t.historyLine()).toBeNull()
    await t.auto()
    await t.tool({ target: 'changes' })
    expect(t.historyLine()).toBe(lookedLine('area around "Trip"'))
  })
})

describe('journal counts', () => {
  it('counts auto and tool glances, bytes, render ms, and whether a key id was used', async () => {
    const { t } = turn()
    expect(t.counts()).toBeNull()
    await t.auto()
    await t.tool({ target: 'changes' })
    await t.tool({ target: 'changes' })
    await t.tool({ target: 'changes' })
    t.sawToolCall({ name: 'update_shape', arguments: { id: 'zz' } })
    expect(t.counts().keyIdsUsed).toBe(false)
    t.sawToolCall({ name: 'update_shape', arguments: JSON.stringify({ id: 'd1', props: { color: 'red' } }) })
    expect(t.counts()).toEqual({ auto: 1, tool: 2, check: 0, refused: 1, failed: 0, bytes: 2700, renderMs: 36, keyIdsUsed: true, imageRoundsSaved: 0 })
  })
})

describe('historyForModel with a tool trace', () => {
  const row = (n, withTrace = true) => ({ role: 'assistant', content: `reply ${n}`, ...(withTrace ? { toolTrace: [{ tool: 'change_board', summary: 'change_board → 6 created' }, { tool: 'glance', summary: 'glance(view) → ok 1024×989' }] } : {}) })

  it('adds one line to the last four assistant rows that have a trace, only when asked', () => {
    const history = [1, 2, 3, 4, 5, 6].flatMap((n) => [{ role: 'user', content: `q${n}` }, row(n)])
    const off = historyForModel(history)
    expect(JSON.stringify(off)).not.toContain('tools used')
    const on = historyForModel(history, { includeToolTrace: true })
    const lines = on.filter((m) => m.content.includes('(tools used:'))
    expect(lines.map((m) => m.content.split('\n')[0])).toEqual(['reply 3', 'reply 4', 'reply 5', 'reply 6'])
    expect(lines[0].content).toContain('(tools used: change_board → 6 created; glance(view) → ok 1024×989)')
  })

  it('leaves rows without a trace, and user rows, alone', () => {
    const on = historyForModel([{ role: 'user', content: 'hi', toolTrace: [{ tool: 'x', summary: 'x → ok' }] }, row(1, false)], { includeToolTrace: true })
    expect(on.map((m) => m.content)).toEqual(['hi', 'reply 1'])
  })
})
