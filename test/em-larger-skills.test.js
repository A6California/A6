import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createEmJob } from '../server/agent-v2/jobs/museJobStore.js'
import { buildResearchArtifact } from '../server/agent-v2/jobs/buildResearchArtifact.js'
import { rmTempRoot, tempCtx } from './helpers.js'

/**
 * What A6 promises about Em's larger skills (Linear A6-623, gaps 1, 2, 4
 * and 5). Espen decided each answer on 25 Nov 2026:
 *
 * 1. A skill that fails halfway leaves its partial work on the board, marked
 *    unfinished, and Em is told what is missing.
 * 2. Two skills on one board queue: the second waits for the first and the
 *    person sees it is next.
 * 4. Large work is split into chunks by default, and nothing is dropped
 *    silently.
 * 5. On a busy board, work lands in the nearest open space near the view,
 *    never on top of or moving what is there.
 *
 * Gap 3 (one undo for a whole piece of work) and the browser half of gaps 1,
 * 2 and 5 are in tests/playwright/em-larger-skills.spec.js.
 *
 * No live model: OpenRouter is answered by a fixed stand-in.
 *
 * `it.fails` marks a promise the product does not keep yet. Each one names its
 * product gap in Linear. When the product is fixed the test goes red; then
 * change `it.fails` to `it` in the same PR.
 */

const clean = []
const realFetch = globalThis.fetch

afterEach(async () => {
  while (clean.length) await clean.pop()()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  return t
}

async function serve(t) {
  const started = await startServer(t.vault, {
    ...t.ctx,
    skipVite: true,
    port: 0,
    jevFetch: async () => { throw new Error('offline') },
    jobRunnerOptions: { idleMs: 50 },
  })
  clean.push(() => started.close())
  return started
}

async function listen(port) {
  const controller = new AbortController()
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/events`, { signal: controller.signal })
  const events = []
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  ;(async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let end
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const line = buffer.slice(0, end).trim()
          buffer = buffer.slice(end + 2)
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch { /* aborted */ }
  })()
  clean.push(() => controller.abort())
  return events
}

async function getJson(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`)
  return res.json()
}

async function waitFor(check, { timeout = 15_000, step = 25 } = {}) {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - started > timeout) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, step))
  }
}

const searchText = (topic) => `${topic} findings: a long, well sourced paragraph about ${topic}. `.repeat(20)
const reportHtml = (topic) => `<h1>${topic}</h1><p>${`What the sources say about ${topic}. `.repeat(10)}</p>`

/**
 * Fake OpenRouter for research jobs. Web searches answer with text about the
 * topic they name; the writer answers with a report, or fails when
 * `writerFails` is set. `gate` holds every search until it is released.
 * Each call is logged in order as { kind: 'search' | 'writer', topic }.
 */
function stubOpenRouter({ topics, gate = null, writerFails = false }) {
  const calls = []
  const topicOf = (body) => topics.find((topic) => JSON.stringify(body).toLowerCase().includes(topic.toLowerCase())) || 'unknown'
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const target = String(url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    const topic = topicOf(body)
    if (body.plugins) {
      calls.push({ kind: 'search', topic })
      if (gate) await gate
      return new Response(JSON.stringify({
        output: [{ type: 'message', content: [{ type: 'output_text', text: searchText(topic), annotations: [{
          type: 'url_citation',
          url_citation: { url: `https://sources.example/${encodeURIComponent(topic)}`, title: `About ${topic}`, content: `A source about ${topic}.` },
        }] }] }],
      }), { status: 200 })
    }
    calls.push({ kind: 'writer', topic })
    if (writerFails) return new Response(JSON.stringify({ error: { message: 'writer is down' } }), { status: 500 })
    return new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ html: reportHtml(topic) }) }] }],
      choices: [{ message: { content: JSON.stringify({ sections: [{ kind: 'document', title: topic, html: reportHtml(topic) }] }) } }],
    }), { status: 200 })
  }))
  return calls
}

const UNFINISHED = /unfinished|not finished|incomplete/i
const isMarkedUnfinished = (config = {}) => config.meta?.a6Unfinished === true
  || UNFINISHED.test(`${config.title || ''} ${config.content || ''} ${config.text || ''}`)

describe('gap 1: a skill that fails halfway', () => {
  it('a report that dies after the search tells Em what is missing', async () => {
    const t = await vault()
    stubOpenRouter({ topics: ['solar sails'], writerFails: true })
    const kv = createVaultKv(t.vault, t.ctx)
    const started = await serve(t)
    const events = await listen(started.port)
    const job = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', outputStyle: 'executive_summary' })
    started.jobRunner.poke()

    const failed = await waitFor(() => events.find((event) => event.type === 'job_failed' && event.jobId === job.jobId))
    // The search worked; the write-up did not. The error says which step is missing.
    expect(failed.error).toMatch(/write the report/i)
  })

  // Product gap: A6-644 (A6-623 gap 1, research). Today the job fails with an empty
  // canvas queue, so nothing it found reaches the board.
  it.fails('a report that dies after the search keeps what it found on the board, marked unfinished', async () => {
    const t = await vault()
    stubOpenRouter({ topics: ['solar sails'], writerFails: true })
    const kv = createVaultKv(t.vault, t.ctx)
    const started = await serve(t)
    const events = await listen(started.port)
    const job = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', outputStyle: 'executive_summary' })
    started.jobRunner.poke()
    await waitFor(() => events.find((event) => event.jobId === job.jobId && (event.type === 'job_failed' || event.type === 'job_ready')))

    const { ready } = await getJson(started.port, '/api/muse/jobs?surfaceId=home')
    const configs = (ready.find((entry) => entry.jobId === job.jobId)?.ops || []).map((op) => op.params?.config || {})
    // What the search found is on its way to the board...
    expect(JSON.stringify(configs)).toContain('sources.example')
    // ...and it says plainly that it is not finished.
    expect(configs.some(isMarkedUnfinished)).toBe(true)
  })
})

describe('gap 2: two skills at once on the same board', () => {
  it('a second research job on the board waits until the first is written', async () => {
    const t = await vault()
    const calls = stubOpenRouter({ topics: ['solar sails', 'ion thrusters'] })
    const kv = createVaultKv(t.vault, t.ctx)
    const started = await serve(t)
    const events = await listen(started.port)
    const first = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', outputStyle: 'executive_summary' })
    const second = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'ion thrusters', outputStyle: 'executive_summary' })
    started.jobRunner.poke()
    await waitFor(() => [first, second].every((job) => events.some((event) => event.type === 'job_ready' && event.jobId === job.jobId)))

    const firstWrite = calls.findIndex((call) => call.kind === 'writer' && call.topic === 'solar sails')
    const secondStart = calls.findIndex((call) => call.topic === 'ion thrusters')
    expect(firstWrite).toBeGreaterThanOrEqual(0)
    expect(secondStart).toBeGreaterThan(firstWrite)
  })

  it('while the first job runs, the second shows it is next', async () => {
    const t = await vault()
    const calls = stubOpenRouter({ topics: ['solar sails', 'ion thrusters'], gate: new Promise(() => {}) })
    const kv = createVaultKv(t.vault, t.ctx)
    const started = await serve(t)
    const first = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', outputStyle: 'executive_summary' })
    const second = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'ion thrusters', outputStyle: 'executive_summary' })
    started.jobRunner.poke()
    await waitFor(() => calls.some((call) => call.topic === 'solar sails'))

    const { running } = await getJson(started.port, '/api/muse/jobs?surfaceId=home')
    expect(running.find((job) => job.jobId === first.jobId)).toMatchObject({ label: 'Reading sources' })
    expect(running.find((job) => job.jobId === second.jobId)?.label).toMatch(/next/i)
  })
})

describe('gap 4: a very large input', () => {
  // Product gap: A6-646 (A6-623 gap 4). The report is cut at 50,000 characters with
  // nothing on the page or in the result saying so.
  it.fails('a report longer than a page holds is not cut silently', () => {
    const body = Array.from({ length: 800 }, (_, i) => `<p>Paragraph ${i + 1} of a long report on solar sails, with enough words to matter.</p>`).join('')
    const html = `<h1>Solar Sails</h1>${body}<p>The last paragraph of the report.</p>`
    expect(html.length).toBeGreaterThan(50_000)
    const [op] = buildResearchArtifact([{ kind: 'document', title: 'Solar Sails', html }], { jobId: 'mj_long', title: 'Solar Sails' })
    const config = op.params.config
    const kept = config.content.includes('The last paragraph of the report.')
    const said = config.meta?.a6Truncated === true || /shortened|cut|continued|truncated/i.test(config.content.slice(-2_000))
    expect(kept || said).toBe(true)
  })
})

describe('gap 5: a skill on a busy board', () => {
  const VIEW = { x: 0, y: 0, w: 2400, h: 1500 }
  const REPORT = { w: 794, h: 1123 }
  const GAP = 48
  const overlaps = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad
  const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

  /**
   * A crowded board: the whole view is covered in a grid of sticky notes and
   * photos, with more work spilling past its left and top edges. Open space
   * is only to the right of and below the view.
   */
  function busyBoard() {
    const items = []
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 12; col += 1) {
        const photo = (row + col) % 5 === 0
        items.push({ x: -600 + col * 250, y: -400 + row * 250, w: photo ? 220 : 200, h: photo ? 160 : 200 })
      }
    }
    return items
  }

  /** The open spot whose centre is closest to the centre of the view, found by brute force. */
  function nearestOpenSpot(occupied) {
    const target = centre(VIEW)
    let best = null
    for (let x = VIEW.x - 3000; x <= VIEW.x + VIEW.w + 3000; x += 20) {
      for (let y = VIEW.y - 3000; y <= VIEW.y + VIEW.h + 3000; y += 20) {
        const rect = { x, y, ...REPORT }
        if (occupied.some((other) => overlaps(rect, other, GAP))) continue
        const d = distance(centre(rect), target)
        if (!best || d < best.d) best = { rect, d }
      }
    }
    return best
  }

  function placeReport(occupied) {
    return buildResearchArtifact([{ kind: 'document', title: 'Solar Sails', html: '<h1>Solar Sails</h1><p>Body.</p>' }], {
      jobId: 'mj_busy',
      title: 'Solar Sails',
      placementContext: { viewport: VIEW, viewportCenter: centre(VIEW), occupied },
    })
  }

  it('a report on a crowded board covers nothing and moves nothing', () => {
    const occupied = busyBoard()
    const ops = placeReport(occupied)
    // One new document; no op touches what is already there.
    expect(ops.map((op) => op.actionType)).toEqual(['create'])
    const { x, y, w, h } = ops[0].params.config
    const covered = occupied.filter((other) => overlaps({ x, y, w, h }, other))
    expect(covered).toEqual([])
  })

  it('a report on a crowded board lands in the open space nearest the view', () => {
    const occupied = busyBoard()
    const [op] = placeReport(occupied)
    const { x, y, w, h } = op.params.config
    const best = nearestOpenSpot(occupied)
    // No open spot more than a hand's width (200 px) closer to the view was passed over.
    expect(distance(centre({ x, y, w, h }), centre(VIEW))).toBeLessThanOrEqual(best.d + 200)
  })
})
