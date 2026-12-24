import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { buildLocalMemoryPrompt } from '../src/runtime/local-memory.js'
import {
  formatRecentVoiceGistText,
  readRecentVoiceGists,
  saveVoiceGist,
  voiceGistsPath,
  VOICE_GIST_TTL_MS,
} from '../src/runtime/voice-gist.js'
import { rmTempRoot, tempCtx } from './helpers.js'

describe('voice-gist', () => {
  const clean = []
  afterEach(async () => {
    while (clean.length) await clean.pop()()
  })

  it('stores at most 2 recent gists per scope, prunes expired entries, and surfaces them in local memory', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const baseNow = Date.now()

    await saveVoiceGist(t.vault, { surfaceId: 'home', boardTitle: 'Inbox', gist: 'Old call expired.', at: baseNow - VOICE_GIST_TTL_MS - 1000 }, t.ctx)
    await saveVoiceGist(t.vault, { surfaceId: 'home', boardTitle: 'Inbox', gist: 'Call 1 gist.', at: baseNow - 3000 }, t.ctx)
    await saveVoiceGist(t.vault, { surfaceId: 'home', boardTitle: 'Inbox', gist: 'Call 2 gist.', at: baseNow - 2000 }, t.ctx)
    await saveVoiceGist(t.vault, { surfaceId: 'home', boardTitle: 'Inbox', gist: 'Call 3 gist — tightened launch headline.', at: baseNow - 1000 }, t.ctx)

    const scoped = await readRecentVoiceGists(t.vault, { surfaceId: 'home', now: baseNow }, t.ctx)
    expect(scoped).toHaveLength(2)
    expect(scoped.map((g) => g.gist)).toEqual([
      'Call 3 gist — tightened launch headline.',
      'Call 2 gist.',
    ])

    const text = await formatRecentVoiceGistText(t.vault, { surfaceId: 'home', now: baseNow }, t.ctx)
    expect(text).toContain('Call 3 gist')
    expect(text).not.toContain('Old call expired')

    const memory = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: null, surfaceId: 'home', now: new Date(baseNow), ctx: t.ctx })
    expect(memory.text).toContain('## Recent voice call')
    expect(memory.text).toContain('tightened launch headline')

    const otherBoard = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: null, surfaceId: 'project-other', now: new Date(baseNow), ctx: t.ctx })
    expect(otherBoard.text).not.toContain('tightened launch headline')

    const deskMem = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: null, surfaceId: '', now: new Date(baseNow), ctx: t.ctx })
    expect(deskMem.text).not.toContain('## Recent voice call')

    // Reading after TTL expires prunes stale entries on disk as well as in memory.
    const afterTtl = await readRecentVoiceGists(t.vault, { surfaceId: 'home', now: baseNow + VOICE_GIST_TTL_MS + 5000 }, t.ctx)
    expect(afterTtl).toEqual([])
    const onDisk = JSON.parse(await readFile(voiceGistsPath(t.vault, t.ctx.env, t.ctx.platform), 'utf8'))
    expect(onDisk.entries).toEqual([])
  })
})
