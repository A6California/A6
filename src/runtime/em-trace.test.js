import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createEmTrace, sanitizeForTrace, traceSettings as settingsFor, MAX_KEPT_TRACES, MAX_TRACE_STRING } from './em-trace.js'

// Beta tester mode on, unless a test says otherwise.
const traceSettings = (keys, options = {}) => settingsFor(keys, { betaTester: true, a6Origin: 'https://a6.test', installId: 'install-1', ...options })

function clock(start = Date.UTC(2026, 10, 11, 1, 0, 0)) {
  let t = start
  return { now: () => t, tick: (ms) => { t += ms } }
}
let n = 0
const ids = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

function recorder(status = 201) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return { ok: status < 300, status }
  }
  return { calls, fetchImpl }
}

describe('Em full traces', () => {
  it('is off unless beta tester mode is on, even with a key saved: nothing is wrapped, kept or sent', async () => {
    const { calls, fetchImpl } = recorder()
    const trace = createEmTrace({ settings: traceSettings({ langsmith: 'lsv2_saved' }, { betaTester: false }), fetchImpl })
    expect(trace.enabled).toBe(false)
    const llm = async () => ({ content: 'hi' })
    expect(trace.wrapModel(llm)).toBe(llm)
    expect(await trace.finish({ userMessage: 'x' })).toEqual({ sent: false, reason: 'off' })
    expect(calls).toEqual([])
  })

  it('sends one trace per turn: a root, then a run per model call and tool call, in order', async () => {
    n = 0
    const c = clock()
    const { calls, fetchImpl } = recorder()
    const trace = createEmTrace({ settings: traceSettings({ langsmith: 'lsv2_test', traceProject: 'My traces' }), fetchImpl, now: c.now, newId: ids, tags: ['lean'] })
    const system = { role: 'system', content: 'You are Em.' }
    const user = { role: 'user', content: 'Add a note' }
    const llm = trace.wrapModel(async ({ messages }) => {
      c.tick(900)
      return messages.length === 2
        ? { content: '', toolCalls: [{ name: 'change_board', arguments: { changes: [{ op: 'create', text: 'Hi' }] } }], usage: { prompt_tokens: 100, completion_tokens: 8 } }
        : { content: 'Added a note.', toolCalls: [] }
    }, { model: 'test/model' })
    const tool = trace.wrapTool(async () => { c.tick(120); return { confirmed: true, applied: 1 } })

    const first = await llm({ messages: [system, user], tools: [{ function: { name: 'change_board' } }] })
    await tool(first.toolCalls[0])
    await llm({ messages: [system, user, { role: 'assistant', content: null }, { role: 'tool', content: '{"confirmed":true}' }], tools: [{ function: { name: 'change_board' } }] })
    const sent = await trace.finish({ userMessage: 'Add a note', reply: 'Added a note.', surfaceId: 'home', metadata: { profile: 'lean', rounds: 2, ms: 1020 } })

    expect(sent).toMatchObject({ sent: true, runs: 4, project: 'My traces' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.smith.langchain.com/runs/batch')
    expect(calls[0].headers['x-api-key']).toBe('lsv2_test')
    const [root, call1, toolRun, call2] = calls[0].body.post
    expect(root).toMatchObject({ name: 'Em turn', run_type: 'chain', session_name: 'My traces', inputs: { message: 'Add a note', board: 'home' }, outputs: { reply: 'Added a note.', ok: true } })
    expect(root.tags).toEqual(['a6-local', 'em-turn', 'lean'])
    expect(root.extra.metadata).toMatchObject({ profile: 'lean', rounds: 2, steps: 3 })
    expect([call1.name, toolRun.name, call2.name]).toEqual(['model call 1', 'change_board', 'model call 2'])
    expect([call1.run_type, toolRun.run_type, call2.run_type]).toEqual(['llm', 'tool', 'llm'])
    // Every child hangs off the root and sorts after it.
    for (const run of [call1, toolRun, call2]) {
      expect(run.trace_id).toBe(root.id)
      expect(run.parent_run_id).toBe(root.id)
      expect(run.dotted_order.startsWith(`${root.dotted_order}.`)).toBe(true)
    }
    // The first call holds the whole prompt; the second only what is new.
    expect(call1.inputs.messages).toHaveLength(2)
    expect(call1.inputs.tools).toEqual(['change_board'])
    expect(call2.inputs.messages).toHaveLength(2)
    expect(call2.inputs.note).toMatch(/2 earlier ones/)
    expect(call1.outputs.usage).toEqual({ prompt_tokens: 100, completion_tokens: 8 })
    expect(toolRun.inputs).toEqual({ changes: [{ op: 'create', text: 'Hi' }] })
    expect(toolRun.outputs).toEqual({ result: { confirmed: true, applied: 1 } })
  })

  it('records a failed tool and a failed model call, and still sends', async () => {
    const { calls, fetchImpl } = recorder()
    const trace = createEmTrace({ settings: traceSettings({ langsmith: 'k' }), fetchImpl })
    await trace.wrapTool(async () => ({ error: 'No such item' }))({ name: 'change_board', arguments: {} })
    await expect(trace.wrapModel(async () => { throw new Error('provider down') })({ messages: [] })).rejects.toThrow('provider down')
    await trace.finish({ ok: false, error: 'provider down' })
    const [root, toolRun, call] = calls[0].body.post
    expect(toolRun.error).toBe('No such item')
    expect(call.error).toBe('provider down')
    expect(root.error).toBe('provider down')
    expect(root.session_name).toBe('A6-local-traces')
  })

  it('a trace that cannot be sent never throws', async () => {
    const down = createEmTrace({ settings: traceSettings({ langsmith: 'k' }), fetchImpl: async () => { throw new Error('offline') } })
    expect(await down.finish({})).toMatchObject({ sent: false, reason: 'offline' })
    const refused = createEmTrace({ settings: traceSettings({ langsmith: 'k' }), fetchImpl: recorder(403).fetchImpl })
    expect(await refused.finish({})).toMatchObject({ sent: false, reason: 'LangSmith answered 403' })
  })

  it('cuts long text, replaces pictures with their size, and drops anything named like a key', () => {
    const out = sanitizeForTrace({
      text: 'a'.repeat(MAX_TRACE_STRING + 50),
      image: `data:image/png;base64,${'A'.repeat(5000)}`,
      apiKey: 'sk-secret',
      nested: { authorization: 'Bearer x', keep: 1 },
      skill: { companionTools: ['a'] },
    })
    expect(out.text.length).toBeLessThan(MAX_TRACE_STRING + 60)
    expect(out.text).toMatch(/cut, \d+ chars in all/)
    expect(out.image).toMatch(/^<image\/png data, \d+ chars>$/)
    expect(out).not.toHaveProperty('apiKey')
    expect(out.nested).toEqual({ keep: 1 })
    // Cut a second time, the note still gives the length before any cut.
    expect(sanitizeForTrace(out.text, 0, 100)).toMatch(new RegExp(`<cut, ${MAX_TRACE_STRING + 50} chars in all>$`))
  })

  it('with no key of their own, a beta tester\'s turn goes to A6 with the install id and no key', async () => {
    const { calls, fetchImpl } = recorder()
    const settings = traceSettings({})
    expect(settings).toMatchObject({ enabled: true, to: 'a6', endpoint: 'https://a6.test' })
    const trace = createEmTrace({ settings, fetchImpl })
    await trace.wrapTool(async () => ({ ok: true }))({ name: 'observe_canvas', arguments: {} })
    const sent = await trace.finish({ userMessage: 'hello', reply: 'hi' })
    expect(sent).toMatchObject({ sent: true, to: 'a6', runs: 2 })
    expect(calls[0].url).toBe('https://a6.test/api/traces/ingest')
    expect(calls[0].headers).not.toHaveProperty('x-api-key')
    expect(calls[0].body).toMatchObject({ v: 1, installId: 'install-1' })
    expect(calls[0].body.post).toHaveLength(2)
    // A6 not taking it is reported, not thrown.
    const refused = createEmTrace({ settings, fetchImpl: recorder(404).fetchImpl })
    expect(await refused.finish({})).toMatchObject({ sent: false, to: 'a6', reason: 'A6 answered 404' })
    // A site without the intake answers 200 with its home page. That is not a turn taken.
    const homePage = createEmTrace({ settings, fetchImpl: recorder(200).fetchImpl })
    expect(await homePage.finish({})).toMatchObject({ sent: false, to: 'a6', reason: 'A6 did not take the turn (answered 200)' })
  })

  it('a turn too long to send whole keeps every step, with shorter text in each', async () => {
    const { calls, fetchImpl } = recorder()
    const trace = createEmTrace({ settings: traceSettings({}), fetchImpl })
    const tool = trace.wrapTool(async () => ({ text: 'y'.repeat(140_000) }))
    for (let i = 0; i < 30; i += 1) await tool({ name: 'read_shape_content', arguments: { id: `n${i}` } })
    const sent = await trace.finish({ userMessage: 'read everything', reply: 'done' })
    expect(sent).toMatchObject({ sent: true, runs: 31 })
    const body = JSON.stringify(calls[0].body)
    expect(body.length).toBeLessThan(3_000_000)
    expect(calls[0].body.post).toHaveLength(31)
    expect(calls[0].body.post[1].outputs.result.text).toMatch(/cut, 140000 chars in all/)
  })

  it('counts bytes, not characters, and always ends up small enough to send', async () => {
    const size = (call) => Buffer.byteLength(JSON.stringify(call.body), 'utf8')
    // Three bytes a character: under the limit in characters, over it in bytes.
    const wide = recorder()
    const a = createEmTrace({ settings: traceSettings({}), fetchImpl: wide.fetchImpl })
    const tool = a.wrapTool(async () => ({ text: '漢'.repeat(100_000) }))
    for (let i = 0; i < 12; i += 1) await tool({ name: 'read_shape_content', arguments: {} })
    await a.finish({ userMessage: 'read', reply: 'ok' })
    expect(size(wide.calls[0])).toBeLessThanOrEqual(3_000_000)
    expect(wide.calls[0].body.post).toHaveLength(13)

    // So many steps that even short text does not fit: the turn goes without its steps, and says so.
    const many = recorder()
    const b = createEmTrace({ settings: traceSettings({}), fetchImpl: many.fetchImpl })
    const big = b.wrapTool(async () => ({ text: '漢'.repeat(2_000) }))
    for (let i = 0; i < 900; i += 1) await big({ name: 'read_shape_content', arguments: {} })
    await b.finish({ userMessage: 'read', reply: 'ok' })
    expect(size(many.calls[0])).toBeLessThanOrEqual(3_000_000)
    expect(many.calls[0].body.post).toHaveLength(1)
    expect(many.calls[0].body.post[0].extra.metadata.stepsLeftOut).toBe(900)
  })

  it('uses another endpoint when one is set', () => {
    expect(traceSettings({ langsmith: 'k', traceEndpoint: 'https://eu.api.smith.langchain.com/' }).endpoint).toBe('https://eu.api.smith.langchain.com')
    expect(traceSettings({ langsmith: 'k' }).to).toBe('langsmith')
    // No key and nowhere to send: off.
    expect(traceSettings({ langsmith: '  ' }, { a6Origin: '' }).enabled).toBe(false)
  })
})

describe('Em traces in a folder on this Mac (A6_TRACE_DIR)', () => {
  it('writes each turn as one file, sends nothing, and needs no beta tester mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'a6-trace-'))
    const { calls, fetchImpl } = recorder()
    const settings = settingsFor({}, { betaTester: false, dir })
    expect(settings).toMatchObject({ enabled: true, to: 'dir', dir })
    const trace = createEmTrace({ settings, fetchImpl, newId: ids, ...clock() })
    const tool = trace.wrapTool(async () => ({ ok: true }))
    await tool({ name: 'change_board', arguments: { changes: [] } })
    const sent = await trace.finish({ userMessage: 'add three notes', reply: 'Added.' })
    expect(calls).toHaveLength(0)
    expect(sent).toMatchObject({ sent: true, to: 'dir', runs: 2 })
    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    const saved = JSON.parse(await readFile(join(dir, files[0]), 'utf8'))
    expect(saved.runs.map((run) => run.name)).toEqual(['Em turn', 'change_board'])
    expect(saved.runs[0].inputs.message).toBe('add three notes')
  })

  it('reads ~ as the home folder', () => {
    expect(settingsFor({}, { dir: '~/a6-traces' }).dir).not.toContain('~')
  })

  it('wins over beta tester mode, so a test run keeps its traces here', () => {
    expect(traceSettings({ langsmith: 'lsv2_x' }, { dir: '/tmp/a6-traces' }).to).toBe('dir')
  })

  it('records the outcome critic as a step: the text it read and its verdict', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'a6-trace-'))
    const trace = createEmTrace({ settings: settingsFor({}, { dir }), newId: ids, ...clock() })
    const critic = trace.wrapCritic(async () => ({ fits: false, goal: 'a poster', produced: 'a note', next: 'compose', model: 'test/critic', input: 'Person said: make a poster' }))
    const verdict = await critic({ actions: [], reply: '' })
    expect(verdict.input).toBe('Person said: make a poster')
    const quiet = trace.wrapCritic(async () => null)
    expect(await quiet({})).toBeNull()
    await trace.finish({ userMessage: 'make a poster' })
    const [file] = await readdir(dir)
    const runs = JSON.parse(await readFile(join(dir, file), 'utf8')).runs
    const steps = runs.filter((run) => run.name === 'outcome critic')
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({ inputs: { input: 'Person said: make a poster' }, outputs: { fits: false, goal: 'a poster', model: 'test/critic' } })
    expect(steps[0].outputs.input).toBeUndefined()
    expect(steps[1].outputs.verdict).toBeNull()
  })

  it('passes the critic through untouched when tracing is off', () => {
    const critic = async () => null
    expect(createEmTrace({ settings: settingsFor({}, {}) }).wrapCritic(critic)).toBe(critic)
  })
})

// Espen, Nov 15 2026: beta tester traces go to A6 and a copy stays on this Mac,
// so a turn can be read here without fetching it back.
describe('beta tester mode also keeps a copy on this Mac', () => {
  const beta = (keepDir, a6Origin = 'https://beta.a6.example') => settingsFor({}, { betaTester: true, a6Origin, installId: 'i-1', keepDir })

  it('sends to A6 and writes the whole turn to the folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'a6-keep-'))
    const { calls, fetchImpl } = recorder()
    const settings = beta(dir)
    expect(settings).toMatchObject({ enabled: true, to: 'a6', keepDir: dir })
    const trace = createEmTrace({ settings, fetchImpl, newId: ids, ...clock() })
    await trace.wrapTool(async () => ({ ok: true }))({ name: 'change_board', arguments: { changes: [{ op: 'show', ids: ['a'] }] } })
    const out = await trace.finish({ userMessage: 'zoom to it', reply: 'There.' })
    expect(calls).toHaveLength(1)
    expect(out).toMatchObject({ sent: true, to: 'a6' })
    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    expect(out.keptAt).toBe(join(dir, files[0]))
    const saved = JSON.parse(await readFile(join(dir, files[0]), 'utf8'))
    expect(saved.runs[1]).toMatchObject({ name: 'change_board', inputs: { changes: [{ op: 'show', ids: ['a'] }] } })
  })

  it('keeps the copy when the send fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'a6-keep-'))
    const fetchImpl = async () => { throw new Error('offline') }
    const out = await createEmTrace({ settings: beta(dir), fetchImpl, newId: ids, ...clock() }).finish({ userMessage: 'x' })
    expect(out.sent).toBe(false)
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('keeps only the newest turns', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'a6-keep-'))
    const { fetchImpl } = recorder()
    for (let i = 0; i < MAX_KEPT_TRACES + 3; i += 1) {
      await writeFile(join(dir, `2026-01-01T00-00-${String(i).padStart(4, '0')}-old.json`), '{}')
    }
    await createEmTrace({ settings: beta(dir), fetchImpl, newId: ids, ...clock() }).finish({ userMessage: 'x' })
    const files = (await readdir(dir)).sort()
    expect(files).toHaveLength(MAX_KEPT_TRACES)
    expect(files.at(-1)).toMatch(/^2026-11-11/)
  })

  it('A6_TRACE_DIR still means this Mac only: nothing is sent', () => {
    expect(settingsFor({}, { betaTester: true, a6Origin: 'https://beta.a6.example', dir: '/tmp/a6-traces', keepDir: '/tmp/keep' })).toMatchObject({ to: 'dir', dir: '/tmp/a6-traces' })
  })

  it('off when beta tester mode is off', () => {
    expect(settingsFor({}, { betaTester: false, keepDir: '/tmp/keep' }).enabled).toBe(false)
  })
})
