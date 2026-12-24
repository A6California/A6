/**
 * Regression proof for A6-515 (`em-thread-persists`):
 * A first-meeting intro request (`meetGreet: true`) must never run over or
 * replace a board that already has saved vault thread history, while a truly
 * fresh empty board still gets the first-meeting intro.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createSurfaceStore } from '../server/agent-v2/index.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function parseSseEvents(raw) {
  return String(raw || '')
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)))
}

describe('Em first-meeting intro vs restored vault thread (A6-515)', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()()
    }
  })

  it('skips meetGreet when the board already has saved vault thread history (even with empty chatHistory and wiped app-data)', async () => {
    const t = await tempCtx()
    cleanups.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-test-not-real' }, t.ctx)

    const savedThread = [
      { role: 'user', content: 'Let us review the harbor week roadmap' },
      { role: 'assistant', content: 'Here are the three harbor week milestones.' },
    ]
    await createSurfaceStore(createVaultKv(t.vault, t.ctx)).saveConversation('local', 'project-harbor', savedThread)

    // Wipe app-data KV so recovery must come from vault threads/project-harbor.jsonl.
    await rm(join(t.root, 'appdata', 'kv'), { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })

    const llm = vi.fn(async () => ({ content: 'I am Em — what is your name?' }))
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      jobRunner: false,
      llm,
    })
    cleanups.push(() => started.close())

    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetGreet: true,
        surfaceId: 'project-harbor',
        canvasId: 'project-harbor',
        chatHistory: [],
      }),
    })
    expect(res.status).toBe(200)
    const events = parseSseEvents(await res.text())

    expect(llm).not.toHaveBeenCalled()
    expect(events.filter((e) => e.type === 'content')).toEqual([])
    expect(events).toContainEqual(expect.objectContaining({
      type: 'done',
      meetGreet: true,
      conversationPersisted: false,
      skipped: 'existing-conversation',
    }))

    // The vault thread remains completely intact.
    const after = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'project-harbor')
    expect(after.map((m) => m.content)).toEqual(savedThread.map((m) => m.content))
  })

  it('skips meetGreet when the client already holds non-empty chatHistory', async () => {
    const t = await tempCtx()
    cleanups.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-test-not-real' }, t.ctx)

    const llm = vi.fn(async () => ({ content: 'I am Em — what is your name?' }))
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      jobRunner: false,
      llm,
    })
    cleanups.push(() => started.close())

    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetGreet: true,
        surfaceId: 'project-fresh-local',
        canvasId: 'project-fresh-local',
        chatHistory: [{ role: 'user', content: 'Already talking here' }],
      }),
    })
    expect(res.status).toBe(200)
    const events = parseSseEvents(await res.text())
    expect(llm).not.toHaveBeenCalled()
    expect(events.filter((e) => e.type === 'content')).toEqual([])
    expect(events).toContainEqual(expect.objectContaining({
      type: 'done',
      meetGreet: true,
      skipped: 'existing-conversation',
    }))
  })

  it('runs the first-meeting intro on a truly empty board thread', async () => {
    const t = await tempCtx()
    cleanups.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-test-not-real' }, t.ctx)

    const introReply = 'I am Em, your thinking partner in A6.\n\nThree quick questions:\n1. What is your name?'
    const llm = vi.fn(async ({ messages }) => {
      expect(messages.at(-1)).toEqual({ role: 'user', content: '__meet_greet__' })
      return { content: introReply, streamed: false }
    })
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      jobRunner: false,
      llm,
    })
    cleanups.push(() => started.close())

    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetGreet: true,
        surfaceId: 'project-brand-new',
        canvasId: 'project-brand-new',
        chatHistory: [],
      }),
    })
    expect(res.status).toBe(200)
    const events = parseSseEvents(await res.text())

    expect(llm).toHaveBeenCalledTimes(1)
    expect(events).toContainEqual({ type: 'content', content: introReply })
    expect(events).toContainEqual({
      type: 'done',
      toolsUsed: [],
      conversationPersisted: false,
      meetGreet: true,
    })

    // Intro is ephemeral and does not write a fake vault thread.
    const after = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'project-brand-new')
    expect(after).toEqual([])
  })
})
