/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNod, nodAfterMs, nodEnabled, nodQuietMs, NOD_FIXED_LINE } from '../server/agent-v2/nod.js'
import { runAgentLoop } from '../server/agent-v2/loop.js'

function setup(opts = {}) {
  const events = []
  const out = { write: (event) => events.push(event), end: vi.fn() }
  return { events, out, nod: createNod({ out, ...opts }) }
}

describe('occasional long-wait nod', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it.each(['fast', 'deliberate'])('never adds an opening to %s conversation, even when slow', async (mode) => {
    const { events, nod } = setup()
    nod.noteEffort(mode)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(events).toEqual([])
    nod.writer.write({ type: 'content', content: 'The actual answer.' })
    expect(events).toEqual([{ type: 'content', content: 'The actual answer.' }])
    expect(nod.visible('The actual answer.')).toBe('The actual answer.')
  })

  it.each(['deep_research', 'search_and_create_document', 'create_canvas_image'])('waits ten seconds after known long work begins: %s', async (kind) => {
    const { events, nod } = setup()
    await vi.advanceTimersByTimeAsync(5000)
    if (kind === 'deep_research') nod.noteEffort(kind)
    else nod.noteTool(kind)
    await vi.advanceTimersByTimeAsync(9999)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual([{ type: 'content', content: NOD_FIXED_LINE }])
    expect(nod.summary()).toMatchObject({ status: 'shown', source: 'fixed', readyMs: 5000, shownMs: 15_000 })
  })

  it.each(['read_shape_content', 'observe_canvas', 'web_search', 'research', 'spawn_research', 'enqueue_research_report_job'])('does not arm for %s', async (name) => {
    const { events, nod } = setup()
    nod.noteTool(name)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(events).toEqual([])
  })

  it('drops a pending nod if Em answers, even if more tools begin later', async () => {
    const { events, nod } = setup()
    nod.noteTool('create_canvas_image')
    await vi.advanceTimersByTimeAsync(9000)
    nod.writer.write({ type: 'content_set', content: 'The image is ready.' })
    nod.noteTool('search_and_create_document')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(events).toEqual([{ type: 'content_set', content: 'The image is ready.' }])
    expect(nod.summary().status).toBe('discarded')
  })

  it('shows at most once across multiple long tools', async () => {
    const { events, nod } = setup()
    nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(8000)
    nod.noteTool('search_and_create_document')
    await vi.advanceTimersByTimeAsync(30_000)
    nod.noteTool('create_canvas_image')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(events).toEqual([{ type: 'content', content: NOD_FIXED_LINE }])
  })

  it('prepares one contextual line during the existing wait and keeps live and saved text consistent', async () => {
    const line = "I'll look for 10 more arXiv papers from the last six months, with your projects as the relevance filter."
    const composeLine = vi.fn(async () => line)
    const { events, nod } = setup({ composeLine })
    await vi.advanceTimersByTimeAsync(5000)
    nod.noteEffort('deep_research')
    nod.noteTool('search_and_create_document')
    await vi.advanceTimersByTimeAsync(9999)
    expect(composeLine).toHaveBeenCalledOnce()
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual([{ type: 'content', content: line }])
    expect(composeLine.mock.calls[0][0].signal.aborted).toBe(true)
    expect(nod.summary()).toMatchObject({ status: 'shown', source: 'model', shownMs: 15_000 })
    expect(nod.note()).toContain(line)
    await vi.advanceTimersByTimeAsync(2000)
    nod.writer.write({ type: 'content_set', content: 'The answer.' })
    expect(events.at(-1).content).toBe(nod.visible('The answer.'))
    expect(nod.visible('The answer.')).toBe(`${line}\n\nThe answer.`)
  })

  it.each(['fast', 'deliberate', 'web_search', 'spawn_research', 'off'])('never calls the composer for %s', async kind => {
    const composeLine = vi.fn()
    const { nod } = setup({ composeLine, enabled: kind !== 'off' })
    nod.noteEffort(kind === 'off' ? 'deep_research' : kind)
    nod.noteTool(kind)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(composeLine).not.toHaveBeenCalled()
  })

  it.each(['invalid', 'reject', 'throw', 'late'])('uses the fallback on schedule when the composer is %s', async kind => {
    let resolve
    const composeLine = vi.fn(() => {
      if (kind === 'throw') throw new Error('offline')
      if (kind === 'reject') return Promise.reject(new Error('offline'))
      if (kind === 'invalid') return 'A cut-off fragment'
      return new Promise(r => { resolve = r })
    })
    const { nod, events } = setup({ composeLine })
    nod.noteTool('create_canvas_image')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events).toEqual([{ type: 'content', content: NOD_FIXED_LINE }])
    expect(composeLine.mock.calls[0][0].signal.aborted).toBe(true)
    resolve?.('This line arrived too late.')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events).toHaveLength(1)
    expect(nod.visible('Answer.')).toBe(`${NOD_FIXED_LINE}\n\nAnswer.`)
    expect(nod.summary().source).toBe('fixed')
  })

  it.each(['answer', 'stop', 'error', 'done', 'end'])('cancels unfinished composition on %s', async kind => {
    let resolve
    const composeLine = vi.fn(() => new Promise(r => { resolve = r }))
    const controller = new AbortController()
    const { nod, events } = setup({ composeLine, signal: controller.signal })
    nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(100)
    if (kind === 'answer') nod.writer.write({ type: 'content', content: 'Answer.' })
    else if (kind === 'stop') controller.abort()
    else if (kind === 'end') nod.writer.end()
    else nod.writer.write({ type: kind })
    expect(composeLine.mock.calls[0][0].signal.aborted).toBe(true)
    resolve('A late line about the request.')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(events.some(e => e.content === 'A late line about the request.')).toBe(false)
    expect(nod.summary().status).toBe('discarded')
  })

  it('retracts a contextual line when the actual answer follows immediately', async () => {
    const { nod, events } = setup({ composeLine: async () => 'I will compare the papers by their findings.' })
    nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(10_500)
    nod.writer.write({ type: 'content', content: 'Answer.' })
    expect(events.at(-1)).toEqual({ type: 'content_set', content: 'Answer.' })
    expect(nod.visible('Answer.')).toBe('Answer.')
    expect(nod.summary()).toMatchObject({ status: 'retracted', source: 'model' })
  })

  it.each(['content', 'content_set'])('retracts the nod when the actual answer follows immediately (%s)', async (type) => {
    const { events, nod } = setup()
    nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(10_500)
    nod.writer.write({ type, content: 'The answer.' })
    expect(events.at(-1)).toEqual({ type: 'content_set', content: 'The answer.' })
    expect(nod.visible('The answer.')).toBe('The answer.')
    expect(nod.summary().status).toBe('retracted')
    expect(nod.note()).toBeNull()
  })

  it('keeps a useful pause and answer consistent through streaming and replacements', async () => {
    const { events, nod } = setup()
    nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(nod.note()).toContain('Continue with the answer directly')
    nod.writer.write({ type: 'content', content: 'First part' })
    nod.writer.write({ type: 'content', content: ' and more.' })
    nod.writer.write({ type: 'content_set', content: 'Final answer.' })
    expect(events.slice(1)).toEqual([
      { type: 'content', content: '\n\nFirst part' },
      { type: 'content', content: ' and more.' },
      { type: 'content_set', content: `${NOD_FIXED_LINE}\n\nFinal answer.` },
    ])
    expect(nod.visible('Final answer.')).toBe(`${NOD_FIXED_LINE}\n\nFinal answer.`)
  })

  it.each(['done', 'error'])('cancels a pending nod on %s', async (type) => {
    const { events, nod } = setup()
    nod.noteEffort('deep_research')
    nod.writer.write({ type })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(events).toEqual([{ type }])
  })

  it('cancels pending work on Stop, end, or an already aborted turn', async () => {
    const controller = new AbortController()
    const current = setup({ signal: controller.signal })
    current.nod.noteTool('create_canvas_image')
    controller.abort()
    const ended = setup()
    ended.nod.noteEffort('deep_research')
    ended.nod.writer.end()
    const aborted = setup({ signal: controller.signal })
    aborted.nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(20_000)
    for (const run of [current, ended, aborted]) expect(run.events).toEqual([])
    expect(ended.out.end).toHaveBeenCalledOnce()
  })

  it('keeps A6_NOD=0 and timing overrides available', async () => {
    expect(nodEnabled({ A6_NOD: '0' })).toBe(false)
    expect(nodEnabled({})).toBe(true)
    expect(nodAfterMs({})).toBe(10_000)
    expect(nodAfterMs({ A6_NOD_AFTER_MS: '2500' })).toBe(2500)
    expect(nodAfterMs({ A6_NOD_AFTER_MS: 'abc' })).toBe(10_000)
    expect(nodQuietMs({})).toBe(1500)
    const { nod, events } = setup({ enabled: false })
    nod.noteEffort('deep_research')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(events).toEqual([])
    expect(nod.summary().status).toBe('off')
  })

  it('keeps nod text out of the model reply and forced tool detection', async () => {
    const { nod, events } = setup({ afterMs: 10, quietMs: 0 })
    nod.noteEffort('deep_research')
    const turn = runAgentLoop({
      messages: [{ role: 'user', content: 'What do you think?' }], tools: [],
      llm: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40))
        return { content: 'Here is my take.', toolCalls: [] }
      },
      onToolCall: async () => ({}), sseWriter: nod.writer, nod,
    })
    await vi.advanceTimersByTimeAsync(100)
    const result = await turn
    expect(result.rounds).toBe(1)
    expect(result.intentTelemetry.forcedRetries).toBe(0)
    expect(result.content).toBe('Here is my take.')
    expect(events.filter((e) => e.type === 'content').map((e) => e.content).join('')).toBe(`${NOD_FIXED_LINE}\n\nHere is my take.`)
  })
})
