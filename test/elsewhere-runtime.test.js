import { describe, expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { localDateKey } from '../src/runtime/conversation-read.js'
import { vaultPaths } from '../src/lib/paths.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function jevSays(board) {
  return async () => ({
    ok: true,
    json: async () => ({
      answers: {
        intent: { choice: 'informational', confidence: 0.9 },
        effort: { choice: 'fast', confidence: 0.9 },
        board: { choice: board, confidence: 0.9 },
      },
    }),
  })
}

async function turn(board, userMessage, yesterdayRows = null) {
  const t = await tempCtx()
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  const paths = vaultPaths(t.vault)
  await mkdir(paths.projects, { recursive: true })
  await writeFile(join(paths.projects, 'kitchen.json'), JSON.stringify({ title: 'Kitchen', shapes: {
    a: { id: 'a', type: 'note', x: 0, y: 0, props: { content: 'Oak or walnut?' } },
  } }))
  if (yesterdayRows) {
    const now = new Date()
    const day = localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    await mkdir(paths.threads, { recursive: true })
    await writeFile(join(paths.threads, `daily-${day}.jsonl`), yesterdayRows.map((row) => JSON.stringify(row)).join('\n'))
  }
  t.env.A6_JEV_WAIT_BUDGET_MS = '300'
  t.env.A6_NOD = '0'
  const seen = []
  const started = await startServer(t.vault, {
    ...t.ctx,
    skipVite: true,
    port: 0,
    jevFetch: jevSays(board),
    llm: async ({ messages }) => {
      seen.push(messages.at(-1))
      return { content: 'Hey.', toolCalls: [], streamed: false }
    },
  })
  const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userMessage, surfaceId: 'home', canvasContext: { shapes: [] } }),
  })
  await res.text()
  const journal = await readTurnJournal(t.vault, t.ctx)
  await started.close()
  await rmTempRoot(t.root)
  const last = seen[0]
  const text = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content)
  return { text, journal }
}

describe('elsewhere note in a real Em turn', () => {
  it('gives Em other recent boards on an open turn', async () => {
    const { text, journal } = await turn('none', 'just saying hi')
    expect(text).toContain('[ELSEWHERE')
    expect(text).toContain('Kitchen, edited just now: "Oak or walnut?"')
    expect(journal[0].elsewhere).toMatchObject({ given: true, reason: 'jev-open' })
    expect(JSON.stringify(journal[0])).not.toContain('Oak or walnut')
  })

  it('holds it when Jev reads a board change', async () => {
    const { text, journal } = await turn('change', 'add a note that says hello')
    expect(text).not.toContain('[ELSEWHERE')
    expect(journal[0].elsewhere).toMatchObject({ given: false, reason: 'jev-doing' })
  })

  it('puts yesterday\'s whole words in front of Em when the message points back, and journals only how many', async () => {
    const said = 'Honestly grumpy today. The deck review with John went sideways: he rewrote the milestones slide without asking, and the TPMs still do not know what we are aiming for.'
    const { text, journal } = await turn('none', 'slept on the grumpiness from yesterday', [
      { role: 'user', content: said },
      { role: 'assistant', content: 'That sounds frustrating.' },
      { role: 'user', content: 'Yeah. I will sleep on it.' },
    ])
    const lines = text.split('\n')
    const at = lines.findIndex((line) => line.includes('what they told you in the daily board chat:'))
    expect(lines.slice(at + 1, at + 3)).toEqual([`    "${said}"`, '    "Yeah. I will sleep on it."'])
    expect(journal[0].elsewhere).toMatchObject({ given: true, yesterday: 2 })
    expect(JSON.stringify(journal[0].elsewhere)).not.toContain('John')
  })
})
