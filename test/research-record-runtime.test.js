import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { recordSearchResults } from '../src/vault/research-record.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function turn(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return res.text()
}

describe('local Em and the board research record', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('names earlier searches in one line and reads their quotes through recall_research', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await recordSearchResults(t.vault, 'project-wearables', {
      query: 'Fitbit Air launch date',
      provider: 'openrouter',
      engine: 'exa',
      results: [{ title: 'Introducing the all-new Fitbit Air', url: 'https://blog.google/products/fitbit/fitbit-air/', content: 'Fitbit Air ships May 26 for $99.99 in the US and Canada.' }],
    })

    const seen = []
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages, tools }) => {
        calls += 1
        seen.push({ user: messages.filter((m) => m.role === 'user').at(-1)?.content, tools: tools.map((x) => x.function.name), tool: messages.find((m) => m.role === 'tool')?.content })
        if (calls === 1) return { content: '', toolCalls: [{ id: 'r1', name: 'recall_research', arguments: { query: 'Fitbit Air launch' } }] }
        return { content: 'Google said May 26.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())

    await turn(started.port, { userMessage: 'When did the Fitbit Air ship again?', surfaceId: 'project-wearables', canvasContext: { shapes: [] } })
    const line = seen[0].user.split('\n').find((l) => l.startsWith('[Earlier web searches'))
    expect(line).toContain('"Fitbit Air launch date" (')
    expect(line.length).toBeLessThanOrEqual(300)
    expect(seen[0].tools).toContain('recall_research')
    expect(seen[1].tool).toContain('Fitbit Air ships May 26 for $99.99')

    // Another board has no record, so it gets no line.
    seen.length = 0
    calls = 1
    await turn(started.port, { userMessage: 'Hello', surfaceId: 'home', canvasContext: { shapes: [] } })
    expect(seen[0].user).not.toContain('[Earlier web searches')
  })
})
