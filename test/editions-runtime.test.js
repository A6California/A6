import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { atomicWriteJson } from '../src/lib/atomic-write.js'
import { canvasFile } from '../src/lib/paths.js'
import { editionsEnabled, readEdition, saveEdition } from '../src/vault/editions.js'
import {
  dreamingEnabled,
  editionsEnabledForVault,
  experimentalSettingsPath,
  setExperimentalSettings,
} from '../src/runtime/experimental-settings.js'
import { handleEmKeyRoutes } from '../src/runtime/muse-keys-http.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createJobRunner, publicJob } from '../src/runtime/job-runner.js'
import { buildSearchQuery, runEdition } from '../src/editions/runner.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { executeLocalEditionJob, runEditionsTool, scanDueEditions } from '../src/runtime/local-editions.js'
import { localCapabilityAccess } from '../src/runtime/local-skills.js'
import { localTurnTools } from '../src/runtime/local-turn-tools.js'
import { discoverMarkdownSkills, getVisibleSkillInventory } from '../server/agent-v2/skills/index.js'
import { CAPABILITY } from '../server/agent-v2/access/capabilityPolicy.js'
import { listSchedules, writeVaultSchedules } from '../src/vault/schedules.js'
import { toolActivityLine } from '../shared/emToolActivity.js'
import { getStarterEdition } from '../src/editions/starters.js'
import { normalizeEdition } from '../src/vault/editions.js'

const dirs = []
function makeTempDirs() {
  const root = mkdtempSync(join(tmpdir(), 'a6-editions-test-'))
  dirs.push(root)
  return {
    vaultRoot: join(root, 'vault'),
    appData: join(root, 'appdata'),
  }
}

// No test here may reach a real search provider with a developer's own key.
beforeEach(() => vi.stubEnv('TAVILY_API_KEY', ''))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true })
})

function callKeysApi(method, url, body, vaultRoot, ctx) {
  return new Promise((resolve, reject) => {
    const chunks = body == null ? [] : [Buffer.from(JSON.stringify(body))]
    const req = Readable.from(chunks)
    req.method = method
    req.url = url
    req.headers = { 'content-type': 'application/json' }
    let out = ''
    const res = {
      writeHead() {},
      end(chunk = '') {
        out += String(chunk)
        resolve(JSON.parse(out || '{}'))
      },
    }
    handleEmKeyRoutes(req, res, vaultRoot, ctx).catch(reject)
  })
}

describe('Editions off by default (fresh vault)', () => {
  it('keeps Editions off when A6_EDITIONS is unset and honours opt-in flags', () => {
    expect(editionsEnabled({})).toBe(false)
    for (const off of ['0', 'false', 'off', ' OFF ', '']) expect(editionsEnabled({ A6_EDITIONS: off })).toBe(false)
    for (const on of ['1', 'true', 'on', ' ON ']) expect(editionsEnabled({ A6_EDITIONS: on })).toBe(true)
  })

  it('leaves the editions skill and tool out by default and offers them when enabled', () => {
    const offAccess = localCapabilityAccess()
    expect(offAccess[CAPABILITY.EDITIONS]).toBe(false)
    expect(getVisibleSkillInventory({ capabilityAccess: offAccess }).builtIn).not.toContain('editions')
    expect(localTurnTools({ capabilityAccess: offAccess }).map((tool) => tool.function.name)).not.toContain('editions')

    const access = localCapabilityAccess({ editions: true })
    expect(access[CAPABILITY.EDITIONS]).toBe(true)
    expect(access[CAPABILITY.RECIPE_AUTHORING]).toBe(false)
    const visible = getVisibleSkillInventory({ capabilityAccess: access }).builtIn
    expect(visible).toContain('editions')
    expect(visible).not.toContain('recipe-authoring')
    expect(visible).not.toContain('morning-briefing')
    const ids = discoverMarkdownSkills().map((skill) => skill.id)
    expect(ids).not.toContain('recipe-authoring')
    expect(ids).not.toContain('morning-briefing')
    expect(localTurnTools({ capabilityAccess: access }).map((tool) => tool.function.name)).toContain('editions')
  })

  it('stores dreaming & editions off by default in app-data experimental.json and exposes them on status/keys', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const ctx = { env: { A6_APPDATA: appData } }
    expect(experimentalSettingsPath(vaultRoot, ctx.env).startsWith(vaultRoot)).toBe(false)
    expect(await dreamingEnabled(vaultRoot, ctx)).toBe(false)
    expect(await editionsEnabledForVault(vaultRoot, ctx)).toBe(false)

    const initialStatus = await callKeysApi('GET', '/api/muse/status', null, vaultRoot, ctx)
    expect(initialStatus).toMatchObject({ capturePages: false, dreaming: false, editions: false })

    // Saving a scheduled edition without turning Editions on does not enqueue it.
    await saveEdition(vaultRoot, normalizeEdition({
      id: 'gated-edition',
      name: 'Gated Edition',
      intent: 'Date only.',
      enabled: true,
      schedule: { type: 'daily', time: '06:00', timezone: 'UTC', daysOfWeek: [0, 1, 2, 3, 4, 5, 6], cron: '0 6 * * *', human: 'Daily at 06:00' },
      specimen: { bounds: { w: 200, h: 40 }, shapes: [{ slotId: 's1', role: 'date', type: 'text', dx: 0, dy: 0, w: 200, h: 40, props: { content: 'Nov 25' } }] },
    }))
    const kv = createVaultKv(vaultRoot, ctx)
    const now = new Date('2026-11-25T10:00:00Z')
    expect(await scanDueEditions({ vaultRoot, kv, now, env: ctx.env })).toEqual([])

    const toggled = await callKeysApi('POST', '/api/muse/keys', { dreaming: true, editions: true }, vaultRoot, ctx)
    expect(toggled).toMatchObject({ dreaming: true, editions: true })
    expect(await dreamingEnabled(vaultRoot, ctx)).toBe(true)
    expect(await editionsEnabledForVault(vaultRoot, ctx)).toBe(true)

    // With Experimental Editions enabled in app-data (and A6_EDITIONS unset), due editions enqueue.
    const started = await scanDueEditions({ vaultRoot, kv, now, env: ctx.env })
    expect(started).toHaveLength(1)

    // Env flags override app-data without mutating experimental.json.
    expect(await dreamingEnabled(vaultRoot, { env: { A6_APPDATA: appData, A6_DREAMING: '0' } })).toBe(false)
    expect(await editionsEnabledForVault(vaultRoot, { env: { A6_APPDATA: appData, A6_EDITIONS: '0' } })).toBe(false)
    await setExperimentalSettings(vaultRoot, { dreaming: false, editions: false }, ctx)
    expect(await dreamingEnabled(vaultRoot, { env: { A6_APPDATA: appData, A6_DREAMING: '1' } })).toBe(true)
    expect(await editionsEnabledForVault(vaultRoot, { env: { A6_APPDATA: appData, A6_EDITIONS: '1' } })).toBe(true)
    expect(await dreamingEnabled(vaultRoot, ctx)).toBe(false)
    expect(await editionsEnabledForVault(vaultRoot, ctx)).toBe(false)
  })
})

describe('Editions runtime, runner, passive learning, and chat cancel (A6-640)', () => {
  it('saves from selection, clones starters, updates, skips, pauses, and reverts', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const ctx = { env: { A6_APPDATA: appData, A6_EDITIONS: '1' } }
    const kv = createVaultKv(vaultRoot, ctx)
    const now = new Date('2026-11-25T16:00:00Z') // 8:00 AM America/Los_Angeles (after 6am)

    const storeState = {
      selectedIds: ['doc-1'],
      shapes: {
        'doc-1': {
          id: 'doc-1',
          type: 'document',
          x: 140,
          y: 120,
          w: 680,
          h: 820,
          props: {
            title: 'Morning Papers',
            content: '<h2>Papers</h2><p>Sample</p>',
            background: '#FBF1EE',
            shadow: false,
          },
        },
      },
    }

    const starters = await runEditionsTool({ action: 'starters' }, { vaultRoot, kv, now })
    expect(starters.ok).toBe(true)
    expect(starters.starters.length).toBeGreaterThanOrEqual(4)

    const batchSpy = vi.fn(async () => ({ ok: true }))
    const cloned = await runEditionsTool(
      { action: 'clone_starter', starterId: 'studio-morning', sampleSlots: { s2: { title: 'Custom Sample', content: '<p>Hi</p>' } } },
      { vaultRoot, kv, now, getStoreState: () => ({ shapes: {} }), clientBridge: { applyCanvasBatch: batchSpy } },
    )
    expect(cloned.ok).toBe(true)
    expect(batchSpy).toHaveBeenCalledTimes(1)
    expect(batchSpy.mock.calls[0][0].operations).toHaveLength(5)

    const saved = await runEditionsTool(
      {
        action: 'save',
        name: 'Morning Papers',
        intent: 'Short brief on new arXiv papers in HCI.',
        when: 'weekdays at 6am',
      },
      { vaultRoot, kv, now, timeZone: 'America/Los_Angeles', surfaceId: 'daily-2026-11-25', getStoreState: () => storeState },
    )
    expect(saved.ok).toBe(true)
    expect(saved.kept).toBe('one blush document (680×820, no shadow, 1 section)')
    expect(saved.confirm).toContain('Morning Papers')

    // Saved after 6am today → today's lock is set so it does not fire immediately
    const dueToday = await scanDueEditions({ vaultRoot, kv, now, env: ctx.env })
    expect(dueToday).toEqual([])

    const updated = await runEditionsTool(
      { action: 'update', id: saved.id, look: { background: '#EEF4EF', w: 600 } },
      { vaultRoot, kv, now, getStoreState: () => ({ shapes: {}, selectedIds: [] }) },
    )
    expect(updated.ok).toBe(true)
    expect(updated.version).toBe(2)

    const reverted = await runEditionsTool({ action: 'revert', id: saved.id }, { vaultRoot, kv, now })
    expect(reverted.ok).toBe(true)
    const afterRevert = await readEdition(vaultRoot, saved.id)
    expect(afterRevert.specimen.shapes[0].w).toBe(680)
    expect(afterRevert.specimen.shapes[0].props.background).toBe('#FBF1EE')

    const skipped = await runEditionsTool(
      { action: 'skip', id: saved.id, skipDate: 'tomorrow' },
      { vaultRoot, kv, now, timeZone: 'America/Los_Angeles' },
    )
    expect(skipped.ok).toBe(true)
    expect(skipped.skipDate).toBe('2026-11-26')

    const paused = await runEditionsTool({ action: 'pause', id: saved.id }, { vaultRoot, kv, now })
    expect(paused.enabled).toBe(false)
  })

  it('runs Learn → Gather → Fill → Stamp and auto-learns edits from yesterday on disk', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const ctx = {
      env: { A6_APPDATA: appData, A6_EDITIONS: '1' },
      editionLlm: vi.fn(async () => JSON.stringify({
        slots: {
          s1: { title: 'Morning Page', content: '<h2>From yesterday</h2><p>Fresh recap.</p><h2>One question</h2><p>What ships first?</p>' },
        },
        summary: 'Fresh morning page ready',
      })),
    }

    const starter = getStarterEdition('morning-page')
    const { edition } = await saveEdition(vaultRoot, normalizeEdition({
      id: 'morning-page',
      name: 'Morning Page',
      intent: 'Short reflection from yesterday’s work.',
      specimen: starter.specimen,
      placement: starter.placement,
    }))

    // Day 1 run
    const day1 = await runEdition({
      edition,
      vaultRoot,
      surfaceId: 'daily-2026-11-24',
      runDate: '2026-11-24',
      ctx,
      now: new Date('2026-11-24T14:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })
    expect(day1.ops).toHaveLength(1)
    expect(day1.learnedNote).toBeNull()
    expect(day1.webSearch).toBeNull()
    const deliveredId = day1.ops[0].params.config.id

    // Simulate user shrinking Day 1's delivered document to 520×680 and changing colour to blush
    await atomicWriteJson(canvasFile(vaultRoot, 'daily', '2026-11-24'), {
      version: 2,
      shapes: {
        [deliveredId]: {
          id: deliveredId,
          type: 'document',
          x: 120,
          y: 120,
          w: 520,
          h: 680,
          props: {
            title: 'Morning Page',
            content: '<h2>From yesterday</h2><p>Fresh recap.</p><h2>One question</h2><p>What ships first?</p>',
            background: '#FBF1EE',
            shadow: false,
          },
          meta: day1.ops[0].params.config.meta,
        },
      },
    })

    // Day 2 run learns the resize + blush colour automatically
    const updatedBeforeDay2 = await readEdition(vaultRoot, 'morning-page')
    const day2 = await runEdition({
      edition: updatedBeforeDay2,
      vaultRoot,
      surfaceId: 'daily-2026-11-25',
      runDate: '2026-11-25',
      ctx,
      now: new Date('2026-11-25T14:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })
    expect(day2.learnedNote).toContain('resized to 520×680')
    expect(day2.ops[0].params.config.w).toBe(520)
    expect(day2.ops[0].params.config.h).toBe(680)
    expect(day2.ops[0].params.config.background).toBe('#FBF1EE')

    const afterDay2 = await readEdition(vaultRoot, 'morning-page')
    expect(afterDay2.metrics.runs).toBe(2)
    expect(afterDay2.metrics.edited).toBe(1)
    expect(afterDay2.history).toHaveLength(1)
  })

  it('executes scheduled editions via jobRunner and lets chat discard_pending cancel waiting runs (A6-640)', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const now = new Date('2026-11-25T15:00:00Z') // 7:00 AM America/Los_Angeles (Wednesday)
    const ctx = {
      env: { A6_APPDATA: appData, A6_EDITIONS: '1', A6_DREAMING: '0', A6_CLOUD_BACKUP: '0', A6_DIAGNOSTICS: '0' },
      clock: () => now,
      timeZone: 'America/Los_Angeles',
    }

    // Keep-only + date edition runs with zero model key required
    await saveEdition(vaultRoot, normalizeEdition({
      id: 'desk-header',
      name: 'Desk Header',
      intent: 'Today’s date and a blank sticky.',
      enabled: true,
      schedule: { type: 'weekdays', time: '06:00', timezone: 'America/Los_Angeles', daysOfWeek: [1, 2, 3, 4, 5], cron: '0 6 * * 1,2,3,4,5', human: 'Weekdays at 06:00' },
      destination: { kind: 'daily' },
      specimen: {
        bounds: { w: 300, h: 250 },
        shapes: [
          { slotId: 's1', role: 'date', type: 'text', dx: 0, dy: 0, w: 300, h: 32, props: { content: 'Nov 24' }, example: { text: 'Nov 24' } },
          { slotId: 's2', role: 'keep', type: 'note', dx: 0, dy: 44, w: 200, h: 200, props: { content: '', color: '#FEF9C3', variant: 'sticky', shadow: false } },
        ],
      },
    }))

    const runner = createJobRunner({
      vaultRoot,
      ctx,
      clock: () => now,
      idleMs: 60_000,
      dreamer: null,
      cloudBackup: null,
      diagnostics: null,
      bugReports: null,
    })

    await runner.start()
    // Wait briefly for the queued edition job to finish both steps (queued → compose → done)
    await vi.waitFor(async () => {
      const board = await runner.boardJobs('daily-2026-11-25')
      expect(board.ready).toHaveLength(1)
    }, { timeout: 5000 })

    const beforeCancel = await runner.boardJobs('daily-2026-11-25')
    expect(beforeCancel.ready[0].title).toBe('Desk Header')
    expect(beforeCancel.ready[0].ops).toHaveLength(2)
    expect(beforeCancel.ready[0].ops[0].params.config.content).toContain('Nov 25')

    // User says "cancel" in chat → Em calls editions({ action: 'discard_pending' })
    const listed = await runEditionsTool({ action: 'list' }, { vaultRoot, kv: runner.kv, jobRunner: runner, now })
    expect(listed.pendingRuns).toHaveLength(1)

    const cancelled = await runEditionsTool(
      { action: 'discard_pending' },
      { vaultRoot, kv: runner.kv, jobRunner: runner, surfaceId: 'daily-2026-11-25', now },
    )
    expect(cancelled.ok).toBe(true)
    expect(cancelled.discarded).toBe(1)

    const afterCancel = await runner.boardJobs('daily-2026-11-25')
    expect(afterCancel.ready).toHaveLength(0)

    const afterEdition = await readEdition(vaultRoot, 'desk-header')
    expect(afterEdition.metrics.discarded).toBe(1)

    await runner.stop()
  })

  it('replaces legacy form recipes in Em capabilities when editions=true and retires matching legacy schedules on save', async () => {
    const armA = localCapabilityAccess({ editions: false })
    expect(armA[CAPABILITY.RECIPE_AUTHORING]).toBe(true)
    expect(armA[CAPABILITY.EDITIONS]).toBe(false)

    const armB = localCapabilityAccess({ editions: true })
    expect(armB[CAPABILITY.RECIPE_AUTHORING]).toBe(false)
    expect(armB[CAPABILITY.EDITIONS]).toBe(true)
    expect(toolActivityLine('editions', { action: 'save' })).toBe('Saving an edition.')
    expect(toolActivityLine('editions', { action: 'run' })).toBe('Running an edition.')

    const { vaultRoot, appData } = makeTempDirs()
    const ctx = { env: { A6_APPDATA: appData, A6_EDITIONS: '1' } }
    const kv = createVaultKv(vaultRoot, ctx)
    const now = new Date('2026-11-25T16:00:00Z')

    await writeVaultSchedules(vaultRoot, {
      enrollments: [{
        userRecipeId: 'user-hci-design-papers-abc',
        enabled: true,
        schedule: '0 6 * * 1,2,3,4,5',
        timezone: 'America/Los_Angeles',
      }],
      userRecipes: [{
        id: 'user-hci-design-papers-abc',
        recipeConfig: { id: 'user-hci-design-papers-abc', name: 'HCI + Design papers' },
      }],
    })

    const listed = await runEditionsTool({ action: 'list' }, { vaultRoot, kv, now })
    expect(listed.legacySchedules).toHaveLength(1)
    expect(listed.legacySchedules[0].name).toBe('HCI + Design papers')

    const saved = await runEditionsTool(
      {
        action: 'save',
        name: 'HCI + Design papers',
        intent: 'Two fuller prose paragraphs on one fresh HCI or design paper, no bullets.',
        when: 'weekdays at 6am',
      },
      {
        vaultRoot,
        kv,
        now,
        timeZone: 'America/Los_Angeles',
        getStoreState: () => ({
          selectedIds: ['doc-1'],
          shapes: {
            'doc-1': {
              id: 'doc-1',
              type: 'document',
              x: 120,
              y: 120,
              w: 646,
              h: 900,
              props: { title: 'HCI + Design papers', content: '<p>Prose.</p>', background: '#FBF1EE', shadow: false },
            },
          },
        }),
      },
    )
    expect(saved.ok).toBe(true)
    expect(saved.retiredLegacyId).toBe('user-hci-design-papers-abc')
    expect(saved.confirm).toContain('Turned off the older "HCI + Design papers" form schedule')

    const schedulesAfter = await listSchedules(vaultRoot)
    expect(schedulesAfter[0].enabled).toBe(false)

    // Same-turn edit + update: clientBridge.readBoard() returns the freshly edited shape
    const liveUpdated = await runEditionsTool(
      { action: 'update', id: saved.id, shapeIds: ['doc-1'] },
      {
        vaultRoot,
        kv,
        now,
        getStoreState: () => ({
          selectedIds: ['doc-1'],
          shapes: { 'doc-1': { id: 'doc-1', type: 'document', x: 120, y: 120, w: 646, h: 900, props: { title: 'Stale', content: '<p>Old</p>', background: '#FBF1EE', shadow: false } } },
        }),
        clientBridge: {
          readBoard: async () => ({
            'doc-1': { id: 'doc-1', type: 'document', x: 120, y: 120, w: 646, h: 900, props: { title: 'HCI + Design papers', content: '<h2>Thesis headline</h2><p>Full prose paragraph.</p>', background: '#FBF1EE', shadow: false } },
          }),
        },
      },
    )
    expect(liveUpdated.ok).toBe(true)
    const afterLive = await readEdition(vaultRoot, saved.id)
    expect(afterLive.specimen.shapes[0].example.headings).toEqual(['Thesis headline'])

    // Editions are off by default; explicit A6_EDITIONS=1 turns them on.
    expect(editionsEnabled({})).toBe(false)
    expect(editionsEnabled({ A6_EDITIONS: '1' })).toBe(true)

    // Legacy schedules in .a6/schedules.json can also be paused or removed via the editions tool
    await writeVaultSchedules(vaultRoot, {
      enrollments: [{
        userRecipeId: 'user-relevant-arxiv-papers-1',
        enabled: true,
        schedule: '0 6 * * *',
        timezone: 'America/Los_Angeles',
      }],
      userRecipes: [{
        id: 'user-relevant-arxiv-papers-1',
        recipeConfig: { id: 'user-relevant-arxiv-papers-1', name: 'Relevant arXiv papers' },
      }],
    })
    const pausedLegacy = await runEditionsTool(
      { action: 'pause', name: 'Relevant arXiv papers' },
      { vaultRoot, kv, now },
    )
    expect(pausedLegacy.ok).toBe(true)
    expect(pausedLegacy.legacy).toBe(true)
    expect((await listSchedules(vaultRoot))[0].enabled).toBe(false)
  })

  it('calls the real model endpoint via chatFetchForTarget for OpenRouter, OpenAI/ChatGPT, and local providers', async () => {
    const starter = getStarterEdition('morning-page')
    const baseEdition = normalizeEdition({
      id: 'morning-page',
      name: 'Morning Page',
      intent: 'Short reflection from yesterday’s work.',
      specimen: starter.specimen,
      placement: starter.placement,
    })

    // 1) OpenRouter target via real fetchImpl (no customLlm)
    const { vaultRoot: orVault, appData: orAppData } = makeTempDirs()
    const { edition: orEdition } = await saveEdition(orVault, baseEdition)
    const orFetch = vi.fn(async (url, init) => {
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
      expect(init.method).toBe('POST')
      expect(init.headers.authorization).toBe('Bearer sk-or-test')
      const body = JSON.parse(init.body)
      expect(body.response_format).toEqual({ type: 'json_object' })
      expect(body.stream).toBe(false)
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              slots: { s1: { title: 'Morning Page', content: '<h2>From yesterday</h2><p>OpenRouter prose.</p>' } },
              summary: 'OpenRouter edition ready',
            }),
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const orRun = await runEdition({
      edition: orEdition,
      vaultRoot: orVault,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: { env: { A6_APPDATA: orAppData, A6_OPENROUTER_API_KEY: 'sk-or-test' } },
      fetchImpl: orFetch,
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })
    expect(orFetch).toHaveBeenCalledTimes(1)
    expect(orRun.summary).toBe('OpenRouter edition ready')
    expect(orRun.ops[0].params.config.content).toContain('OpenRouter prose.')

    // 2) OpenAI / ChatGPT Responses SSE target via chatFetchForTarget
    const { vaultRoot: oaiVault, appData: oaiAppData } = makeTempDirs()
    const oaiCtx = {
      env: { A6_APPDATA: oaiAppData },
      openAiFetch: async () => new Response(JSON.stringify({ data: [{ id: 'gpt-6.1-terra' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    }
    await saveModelKeys(oaiVault, { openai: 'sk-openai-test', provider: 'openai' }, oaiCtx)
    const { edition: oaiEdition } = await saveEdition(oaiVault, baseEdition)
    const replyPayload = JSON.stringify({
      slots: { s1: { title: 'Morning Page', content: '<h2>From yesterday</h2><p>Responses API prose.</p>' } },
      summary: 'Responses API edition ready',
    })
    const oaiFetch = vi.fn(async (url, init) => {
      expect(url).toBe('https://api.openai.com/v1/responses')
      const body = JSON.parse(init.body)
      expect(body.stream).toBe(true)
      expect(body.text).toEqual({ format: { type: 'json_object' } })
      const sse = [
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: replyPayload })}`,
        `data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 } } })}`,
        'data: [DONE]',
        '',
      ].join('\n\n')
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    })
    const oaiRun = await runEdition({
      edition: oaiEdition,
      vaultRoot: oaiVault,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: oaiCtx,
      fetchImpl: oaiFetch,
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })
    expect(oaiFetch).toHaveBeenCalledTimes(1)
    expect(oaiRun.summary).toBe('Responses API edition ready')
    expect(oaiRun.ops[0].params.config.content).toContain('Responses API prose.')

    // 3) Local OpenAI-compatible server that rejects response_format with 400 falls back cleanly
    const { vaultRoot: localVault, appData: localAppData } = makeTempDirs()
    const { edition: localEdition } = await saveEdition(localVault, baseEdition)
    let localAttempt = 0
    const localFetch = vi.fn(async (_url, init) => {
      localAttempt += 1
      const body = JSON.parse(init.body)
      if (localAttempt === 1) {
        expect(body.response_format).toEqual({ type: 'json_object' })
        return new Response(JSON.stringify({ error: { message: 'response_format not supported' } }), { status: 400 })
      }
      expect(body.response_format).toBeUndefined()
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              slots: { s1: { title: 'Morning Page', content: '<p>Local model prose.</p>' } },
              summary: 'Local edition ready',
            }),
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const localRun = await runEdition({
      edition: localEdition,
      vaultRoot: localVault,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: { env: { A6_APPDATA: localAppData, A6_BASE_URL: 'http://127.0.0.1:11434/v1' } },
      fetchImpl: localFetch,
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })
    expect(localFetch).toHaveBeenCalledTimes(2)
    expect(localRun.ops[0].params.config.content).toContain('Local model prose.')

    // 4) Non-OK HTTP errors surface provider error details
    const errFetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'quota exhausted' } }), { status: 429 }))
    await expect(runEdition({
      edition: orEdition,
      vaultRoot: orVault,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: { env: { A6_APPDATA: orAppData, A6_OPENROUTER_API_KEY: 'sk-or-test' } },
      fetchImpl: errFetch,
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })).rejects.toThrow('quota exhausted')

    // 5) Invalid JSON or empty slots reject instead of silently stamping stale specimen content
    await expect(runEdition({
      edition: orEdition,
      vaultRoot: orVault,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: { env: { A6_APPDATA: orAppData } },
      customLlm: async () => 'not valid json at all',
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })).rejects.toThrow(/valid JSON/i)

    await expect(runEdition({
      edition: orEdition,
      vaultRoot: orVault,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: { env: { A6_APPDATA: orAppData } },
      customLlm: async () => JSON.stringify({ slots: {}, summary: 'nothing' }),
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })).rejects.toThrow(/did not fill any content slots/i)
  })

  it.each([
    ['exception', async () => { throw new Error('Search failed (429): quota exhausted') }, 'Search failed (429): quota exhausted'],
    ['exception', () => { throw new Error('Connection reset') }, 'Connection reset'],
    ['provider_error', async () => ({ results: [], providerError: 'Tavily 503' }), 'Tavily 503'],
    ['unconfigured', null, 'no search provider'],
    ['unconfigured', async () => ({ results: [], provider: 'none' }), 'no search provider'],
    ['empty', async () => ({ results: [], provider: 'openrouter' }), 'returned no results'],
    ['no_sources', async () => ({ results: [], rawExcerpt: 'Sorry, I do not have web search available.', provider: 'openrouter' }), 'Sorry, I do not have web search available.'],
    ['provider_error', async () => ({ results: [], rawExcerpt: "I can't search and don't have access.", providerError: 'Tavily 503' }), 'I can’t search and don’t have access.'],
  ])('carries %s through the fill prompt and finished job (case %#)', async (status, searchImpl, reason) => {
    const { vaultRoot, appData } = makeTempDirs()
    const { edition } = await saveEdition(vaultRoot, normalizeEdition({
      name: 'Design news',
      intent: 'Today’s design news.',
      specimen: getStarterEdition('morning-page').specimen,
    }))
    const editionLlm = vi.fn(async () => JSON.stringify({ slots: { s1: 'Local recap' } }))
    const ctx = { env: { A6_APPDATA: appData }, editionSearch: searchImpl, editionLlm }
    const job = { jobType: 'edition', phase: 'compose', editionId: edition.id, surfaceId: 'home' }
    await executeLocalEditionJob(job, null, { vaultRoot, ctx })

    const prompt = JSON.parse(editionLlm.mock.calls[0][0].messages[1].content)
    expect(prompt.webSources).toContain(reason)
    expect(prompt.webSources).not.toContain('(no web search run)')
    expect(job.webSearch).toEqual({ status, message: prompt.webSources })
    expect(job.logs).toContain(job.webSearch.message)
    expect(publicJob(job).webSearch).toEqual(job.webSearch)
    expect(job.status).toBe('done')
    expect(job.canvasQueue).toHaveLength(1)
    expect(job.sourceUrls).toEqual([])
  })

  it('searches with Tavily when no model helper key is configured', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const edition = normalizeEdition({
      name: 'Design news',
      intent: 'Today’s design news.',
      specimen: getStarterEdition('morning-page').specimen,
    })
    vi.stubEnv('TAVILY_API_KEY', 'tvly-fixture')
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({
      results: [{ title: 'New releases', url: 'https://example.org/releases', content: 'Out today.' }],
    })))
    vi.stubGlobal('fetch', fetchSpy)
    const result = await runEdition({
      edition, vaultRoot, surfaceId: 'home',
      customLlm: async () => JSON.stringify({ slots: { s1: 'Design recap' } }),
      ctx: { env: { A6_APPDATA: appData } },
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.tavily.com/search')
    expect(result.webSearch.status).toBe('ok')
    expect(result.sourceUrls).toEqual(['https://example.org/releases'])
  })

  it('keeps the subject that follows a formatting clause', () => {
    const intent = 'Find the latest news, write it in English, focusing on Japan and solar power'
    expect(buildSearchQuery({ intent }, 'Thursday, Dec 3, 2026'))
      .toBe('Find the latest news, focusing on Japan and solar power Thursday, Dec 3, 2026')
  })

  it.each([
    ['Find the latest news, write it in English focusing on Japan', 'Find the latest news focusing on Japan'],
    ['Latest papers, summarize each in prose about solar power', 'Latest papers about solar power'],
    ['Latest news, present them as a list of Japanese solar firms', 'Latest news Japanese solar firms'],
    ['Latest news; format it as bullet points with clean source links.', 'Latest news.'],
    ['Latest news, write in Tokyo about transit', 'Latest news, write in Tokyo about transit'],
  ])('strips only the formatting words from %j', (intent, query) => {
    expect(buildSearchQuery({ intent })).toBe(query)
  })

  it('redacts credentials from search errors before returning them or sending them to fill', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const edition = normalizeEdition({
      name: 'Design news',
      intent: 'Today’s design news.',
      specimen: getStarterEdition('morning-page').specimen,
    })
    const customLlm = vi.fn(async () => JSON.stringify({ slots: { s1: 'Local recap' } }))
    const result = await runEdition({
      edition, vaultRoot, surfaceId: 'home', customLlm,
      ctx: { env: { A6_APPDATA: appData, A6_OPENROUTER_API_KEY: 'fixture-value' } },
      searchImpl: async (_query, { apiKey }) => {
        throw new Error(`Unauthorized: ${apiKey}\nBearer example-token`)
      },
    })
    expect(result.webSearch.status).toBe('exception')
    expect(result.webSearch.message).toContain('Unauthorized')
    expect(result.webSearch.message).not.toMatch(/fixture-value|example-token|\n/)
    expect(JSON.parse(customLlm.mock.calls[0][0].messages[1].content).webSources).toBe(result.webSearch.message)
  })

  it('keeps usable fallback sources alongside a provider error', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const edition = normalizeEdition({
      name: 'Design news',
      intent: 'Today’s design news.',
      specimen: getStarterEdition('morning-page').specimen,
    })
    const customLlm = vi.fn(async () => JSON.stringify({ slots: { s1: 'Design recap' } }))
    const searchImpl = vi.fn(async () => ({
      provider: 'openrouter',
      providerError: 'Tavily 503',
      results: [{ title: 'New releases', url: 'https://example.org/releases' }],
    }))
    const result = await runEdition({
      edition, vaultRoot, surfaceId: 'home', customLlm, searchImpl,
      ctx: { env: { A6_APPDATA: appData } },
    })
    expect(searchImpl.mock.calls[0][1].intent).toMatchObject({ recency: 'day', kind: 'news' })
    expect(result.webSearch.status).toBe('partial')
    expect(result.sourceUrls).toEqual(['https://example.org/releases'])
    const { webSources } = JSON.parse(customLlm.mock.calls[0][0].messages[1].content)
    expect(webSources).toContain('Tavily 503')
    expect(webSources).toContain('New releases (https://example.org/releases)')
  })

  it('preserves todayLabel in long search queries, passes extractPoints:false, and forwards rawExcerpt to fill', async () => {
    const longIntent = 'Each weekday find one HCI or design paper from the last 7 days plus one article or blog post published that day, chosen for Espen preferences or recent topics, such as Anthropic, and summarize each in substantive prose paragraphs rather than bullets with clean source links; if no suitable same-day post is available, say so rather than invent one.'
    const query = buildSearchQuery({ name: 'HCI + Design papers', intent: longIntent }, 'Thursday, Dec 3, 2026')
    expect(query.length).toBeLessThanOrEqual(320)
    expect(query.endsWith('Thursday, Dec 3, 2026')).toBe(true)
    expect(query).toContain('HCI or design paper')
    expect(query).toContain('Anthropic')
    expect(query).not.toContain('prose paragraphs')

    const { vaultRoot, appData } = makeTempDirs()
    const starter = getStarterEdition('morning-page')
    const { edition } = await saveEdition(vaultRoot, normalizeEdition({
      id: 'hci-design-papers',
      name: 'HCI + Design papers',
      intent: longIntent,
      specimen: starter.specimen,
      placement: starter.placement,
    }))

    const searchSpy = vi.fn(async () => ({
      provider: 'openrouter',
      engine: 'web',
      results: [{ title: 'Anthropic Engineering Post', url: 'https://anthropic.com/news/test', content: '' }],
      rawExcerpt: 'Published Dec 3, 2026: Anthropic shared new findings on agent evaluation.',
    }))
    let capturedPrompt = ''
    const llmSpy = vi.fn(async ({ messages }) => {
      capturedPrompt = messages[1].content
      return JSON.stringify({
        slots: { s1: { title: 'HCI + Design papers', content: '<p>Substantive paragraph.</p>' } },
        summary: 'Briefing ready',
      })
    })

    const result = await runEdition({
      edition,
      vaultRoot,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: { env: { A6_APPDATA: appData } },
      searchImpl: searchSpy,
      customLlm: llmSpy,
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })

    expect(searchSpy).toHaveBeenCalledTimes(1)
    expect(searchSpy.mock.calls[0][0]).toBe(query)
    expect(searchSpy.mock.calls[0][1]).toMatchObject({ extractPoints: false, intent: { timeZone: 'America/Los_Angeles', recency: 'week', kind: 'general' } })
    expect(result.webSearch.status).toBe('ok')
    expect(result.sourceUrls).toEqual(['https://anthropic.com/news/test'])
    expect(capturedPrompt).toContain('Published Dec 3, 2026: Anthropic shared new findings on agent evaluation.')
  })

  it('retires matching legacy schedules on update, prevents stale passive learning from clobbering explicit updates, and skips passed-today schedule edits', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const ctx = { env: { A6_APPDATA: appData, A6_EDITIONS: '1' } }
    const kv = createVaultKv(vaultRoot, ctx)
    const day1Now = new Date('2026-12-02T13:00:00Z') // 5:00 AM PST
    const updateNow = new Date('2026-12-02T15:06:00Z') // 7:06 AM PST (after 5am)

    const starter = getStarterEdition('morning-page')
    const { edition } = await saveEdition(vaultRoot, normalizeEdition({
      id: 'hci-design-papers',
      name: 'HCI + Design papers',
      intent: 'Old intent.',
      specimen: starter.specimen,
      placement: starter.placement,
    }))

    // Day 1 delivery stamps a shape on daily-2026-12-02 and records lastDelivered (learnedApplied: false)
    const day1 = await runEdition({
      edition,
      vaultRoot,
      surfaceId: 'daily-2026-12-02',
      runDate: '2026-12-02',
      ctx: {
        ...ctx,
        editionLlm: async () => JSON.stringify({
          slots: { s1: { title: 'HCI + Design papers', content: '<h2>Old</h2><p>v1</p>' } },
          summary: 'v1 ready',
        }),
      },
      now: day1Now,
      timeZone: 'America/Los_Angeles',
    })
    const deliveredId = day1.ops[0].params.config.id
    // User had deleted the old shape on Dec 2's board before updating via chat
    await atomicWriteJson(canvasFile(vaultRoot, 'daily', '2026-12-02'), { version: 2, shapes: {} })

    // A matching legacy recipe is still enabled in .a6/schedules.json
    await writeVaultSchedules(vaultRoot, {
      enrollments: [{
        userRecipeId: 'user-hci-design-papers-mwwzo18c',
        enabled: true,
        schedule: '0 5 * * 1,2,3,4,5',
        timezone: 'America/Los_Angeles',
      }],
      userRecipes: [{
        id: 'user-hci-design-papers-mwwzo18c',
        recipeConfig: { id: 'user-hci-design-papers-mwwzo18c', name: 'HCI + Design papers' },
      }],
    })

    // User updates the Edition with a new look, intent, and weekday 5am schedule at 7:06 AM
    const updated = await runEditionsTool(
      {
        action: 'update',
        id: 'hci-design-papers',
        intent: 'New intent with prose paragraphs and a daily blog post.',
        when: 'weekdays at 5am',
        look: { background: '#F5E9F3', w: 646, h: 900, shadow: false },
      },
      { vaultRoot, kv, now: updateNow, timeZone: 'America/Los_Angeles', getStoreState: () => ({ shapes: {}, selectedIds: [] }) },
    )
    expect(updated.ok).toBe(true)
    expect(updated.retiredLegacyId).toBe('user-hci-design-papers-mwwzo18c')
    expect(updated.confirm).toContain('Turned off the older "HCI + Design papers" form schedule')

    // Legacy schedule was retired
    expect((await listSchedules(vaultRoot))[0].enabled).toBe(false)

    // Schedule added after 5am today does NOT immediately fire on Dec 2
    expect(await scanDueEditions({ vaultRoot, kv, now: updateNow, env: ctx.env })).toEqual([])

    // Explicit look update marked lastDelivered.learnedApplied = true so Day 2 does NOT count as dismissed
    const savedAfterUpdate = await readEdition(vaultRoot, 'hci-design-papers')
    expect(savedAfterUpdate.lastDelivered?.learnedApplied).toBe(true)
    expect(savedAfterUpdate.lastDelivered?.shapes[0]?.shapeId).toBe(deliveredId)

    const day2 = await runEdition({
      edition: savedAfterUpdate,
      vaultRoot,
      surfaceId: 'daily-2026-12-03',
      runDate: '2026-12-03',
      ctx: {
        ...ctx,
        editionLlm: async () => JSON.stringify({
          slots: { s1: { title: 'HCI + Design papers', content: '<h2>Fresh</h2><p>v2</p>' } },
          summary: 'v2 ready',
        }),
      },
      now: new Date('2026-12-03T13:00:00Z'),
      timeZone: 'America/Los_Angeles',
    })
    expect(day2.learnedNote).toBeNull()
    expect(day2.ops[0].params.config.background).toBe('#F5E9F3')
    const afterDay2 = await readEdition(vaultRoot, 'hci-design-papers')
    expect(afterDay2.metrics.dismissed).toBe(0)
  })
})
