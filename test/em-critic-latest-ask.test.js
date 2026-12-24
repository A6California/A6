import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function streamSse(port, body, onEvent) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 2)
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue
      const event = JSON.parse(line.slice(6))
      events.push(event)
      await onEvent?.(event)
    }
  }
  return events
}

describe('the outcome critic reads what the person sent mid-turn (runtime)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  it('a change of course reaches the critic, so it does not send Em back to the first ask', async () => {
    // The advisory critic runs only on the skills control; the empowered default has none.
    const t = await tempCtx({ emProfile: 'skills' })
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const criticInputs = []
    let calls = 0
    let port = 0
    const post = (path, body) => fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).then((res) => res.json())
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      criticFetch: async (_url, init) => {
        criticInputs.push(JSON.parse(init.body).messages.at(-1).content)
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"fits": true, "goal": "", "produced": "", "next": ""}' } }] }) }
      },
      llm: async () => {
        calls += 1
        if (calls === 1) {
          expect((await post('/api/muse/turn-message', { surfaceId: 'home', id: 'q-1', text: 'Actually, make it about hiking in Lofoten instead' })).accepted).toBe(true)
          return { content: '', toolCalls: [{ id: 's1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
        }
        if (calls === 2) return { content: '', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: { type: 'note', x: 0, y: 300, props: { content: 'Hiking in Lofoten' } } }] }
        return { content: 'Made it about hiking in Lofoten.', toolCalls: [] }
      },
    })
    port = started.port
    clean.push(() => started.close())
    await streamSse(port, { userMessage: 'Draw a mind map about learning Norwegian', surfaceId: 'home', canvasContext: { shapes: [] } }, async (event) => {
      if (event.type === 'action_request') await post('/api/muse/action-result', { actionId: event.actionId, result: { id: 'real-1', success: true } })
    })
    expect(criticInputs).toHaveLength(1)
    expect(criticInputs[0]).toContain("Person's message: Draw a mind map about learning Norwegian")
    expect(criticInputs[0]).toContain('- "Actually, make it about hiking in Lofoten instead"')
  }, 20000)
})
