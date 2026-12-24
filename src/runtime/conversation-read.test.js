import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { vaultPaths } from '../lib/paths.js'
import { localDateKey, readMessages, threadFiles } from './conversation-read.js'

const roots = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const NOW = new Date(2026, 8, 26, 9, 30)
const jsonl = (rows) => rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n'

async function vault(threads = {}) {
  const root = await mkdtemp(join(tmpdir(), 'a6-conversation-read-'))
  roots.push(root)
  const dir = vaultPaths(root).threads
  await mkdir(dir, { recursive: true })
  let t = 1_700_000_000
  for (const [surfaceId, rows] of Object.entries(threads)) {
    const file = join(dir, `${surfaceId}.jsonl`)
    await writeFile(file, typeof rows === 'string' ? rows : jsonl(rows))
    t += 60
    await utimes(file, t, t)
  }
  return root
}

const yesterday = [
  { role: 'user', content: 'update - end of day. How did the deck and the rest of the list shake out?' },
  { role: 'assistant', content: 'Tell me where the deck landed.' },
  { role: 'user', content: 'the deck and prototype presentations came together quite well, and I got to see the team hustle for it' },
  { role: 'user', content: 'i did not yet connect with policy - and the brand is still there' },
  { role: 'assistant', content: 'Both can safely wait until Monday.' },
]

// canvas_bash and the elsewhere note read saved conversations through these.
describe('saved conversations', () => {
  it('dates by the local calendar', () => {
    expect(localDateKey(NOW)).toBe('2026-09-26')
  })

  it('lists board threads, newest first', async () => {
    const vaultRoot = await vault({ 'daily-2026-09-25': yesterday, home: yesterday })
    const threads = await threadFiles(vaultRoot)
    expect(threads.map((t) => t.surfaceId)).toEqual(['home', 'daily-2026-09-25'])
    expect(await threadFiles(join(vaultRoot, 'missing'))).toEqual([])
  })

  it('skips malformed lines, tool rows, and empty messages', async () => {
    const vaultRoot = await vault({
      'daily-2026-09-25': jsonl([
        '{not json',
        { role: 'tool', content: 'raw tool output' },
        { role: 'assistant', content: '' },
        { role: 'user', content: [{ type: 'text', text: 'array content survives' }], timestamp: '2026-09-25T17:00:00Z' },
      ]),
    })
    const [thread] = await threadFiles(vaultRoot)
    const { messages } = await readMessages(thread.file, thread.size)
    expect(messages).toEqual([{ role: 'user', content: 'array content survives', at: '2026-09-25T17:00:00Z' }])
  })
})
