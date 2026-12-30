import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { appDataPaths } from '../lib/paths.js'
import { writeAdminDevConfig } from './admin-dev.js'
import { setBetaTester } from './beta-tester.js'
import { shouldPersistVoiceWork } from './em-turn-finalize.js'
import { buildVoiceWorkSystemMessage } from './em-turn-setup.js'
import { handleEmVoiceApi } from './em-voice-http.js'
import { buildEmVoiceInstructions } from './em-voice-prompt.js'
import { setExperimentalSettings } from './experimental-settings.js'
import { saveModelKeys } from './keys.js'
import { readRecentVoiceGists } from './voice-gist.js'

const SDP_OFFER = 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'
const SDP_ANSWER = 'v=0\r\no=openai 456 2 IN IP4 1.2.3.4\r\ns=-\r\nt=0 0\r\n'

function mockReq(method, url, body = null) {
  const payload = body == null ? [] : [Buffer.from(JSON.stringify(body))]
  const req = Readable.from(payload)
  req.method = method
  req.url = url
  req.headers = { 'content-type': 'application/json' }
  return req
}

function mockRes() {
  const out = { status: 0, headers: {}, body: '' }
  return {
    out,
    writeHead(status, headers = {}) {
      out.status = status
      out.headers = headers
    },
    end(chunk = '') {
      out.body += String(chunk)
    },
    json() {
      return JSON.parse(out.body)
    },
  }
}

describe('em-voice-http', () => {
  const clean = []
  afterEach(async () => {
    while (clean.length) await clean.pop()()
  })

  it('gates POST /api/em/voice/session behind Settings → Beta features → Voice mode', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))

    const statusOff = mockRes()
    await handleEmVoiceApi(mockReq('GET', '/api/em/voice/status'), statusOff, t.vault, t.ctx)
    expect(statusOff.out.status).toBe(200)
    expect(statusOff.json()).toMatchObject({ enabled: false, available: false, summaryEnabled: true })

    const blocked = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/session', { sdpOffer: SDP_OFFER }), blocked, t.vault, t.ctx)
    expect(blocked.out.status).toBe(403)
    expect(blocked.json().code).toBe('voice_disabled')

    const blockedCtx = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/context', { surfaceId: 'home' }), blockedCtx, t.vault, t.ctx)
    expect(blockedCtx.out.status).toBe(403)
    expect(blockedCtx.json().code).toBe('voice_disabled')

    const blockedSummary = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', { surfaceId: 'home', turns: [{ role: 'user', text: 'hi' }] }), blockedSummary, t.vault, t.ctx)
    expect(blockedSummary.out.status).toBe(403)
    expect(blockedSummary.json().code).toBe('voice_disabled')

    await setExperimentalSettings(t.vault, { voiceMode: true }, t.ctx)
    const statusOn = mockRes()
    await handleEmVoiceApi(mockReq('GET', '/api/em/voice/status'), statusOn, t.vault, t.ctx)
    expect(statusOn.json().enabled).toBe(true)
  })

  it('rejects missing OpenAI credentials and invalid SDP offers when voice mode is enabled', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await setExperimentalSettings(t.vault, { voiceMode: true }, t.ctx)

    const badSdp = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/session', { sdpOffer: 'not-sdp' }), badSdp, t.vault, t.ctx)
    expect(badSdp.out.status).toBe(400)
    expect(badSdp.json().code).toBe('invalid_sdp')

    const noKey = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/session', { sdpOffer: SDP_OFFER }), noKey, t.vault, t.ctx)
    expect(noKey.out.status).toBe(400)
    expect(noKey.json().code).toBe('voice_needs_openai_key')
  })

  it('exchanges WebRTC SDP with Mini default, retention_ratio truncation, and voice tools', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await setExperimentalSettings(t.vault, { voiceMode: true }, t.ctx)
    const openAiFetch = async () => new Response(JSON.stringify({ data: [{ id: 'gpt-realtime-2.1-mini' }, { id: 'gpt-realtime-2.1' }] }), { status: 200 })
    await saveModelKeys(t.vault, { openai: 'sk-proj-live-voice', voiceName: 'marin', voiceSummary: true }, { ...t.ctx, openAiFetch })

    let capturedSession = null
    const voiceFetch = vi.fn(async (_url, init) => {
      capturedSession = JSON.parse(String(init.body.get('session')))
      return new Response(SDP_ANSWER, {
        status: 201,
        headers: { location: '/v1/realtime/calls/rtc_abc' },
      })
    })

    const res = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/session', {
      surfaceId: 'home',
      sdpOffer: SDP_OFFER,
      fullCanvas: true,
      canvasContext: {
        shapes: [{ id: 'n1', type: 'note', x: 100, y: 120, w: 200, h: 160, props: { content: 'Launch checklist' } }],
        selectedIds: ['n1'],
      },
      recentConversation: [{ role: 'user', content: 'Let us tighten the launch sequence.' }],
    }), res, t.vault, { ...t.ctx, voiceFetch })

    expect(res.out.status).toBe(200)
    expect(res.json()).toMatchObject({
      sdpAnswer: SDP_ANSWER,
      callId: 'rtc_abc',
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      authVia: 'api-key',
      summaryEnabled: true,
    })
    expect(capturedSession.type).toBe('realtime')
    expect(capturedSession.truncation).toEqual({ type: 'retention_ratio', retention_ratio: 0.8 })
    expect(capturedSession.audio.input.turn_detection.eagerness).toBe('low')
    expect(capturedSession.audio.input.transcription.prompt).toContain('A6, Em')
    expect(capturedSession.audio.input.transcription.prompt).toContain('Launch checklist')
    expect(capturedSession.instructions).toContain('studio manager')
    expect(capturedSession.instructions).toContain('locked')
    expect(capturedSession.instructions).toContain('Launch checklist')
    expect(capturedSession.tools.map((tool) => tool.name)).toContain('focus_on_items')
    expect(capturedSession.tools.map((tool) => tool.name)).toContain('work_on_board')
  })

  it('returns compact locationSnapshot on POST /api/em/voice/context without full instructions', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await setExperimentalSettings(t.vault, { voiceMode: true }, t.ctx)

    const boardRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/context', {
      surfaceId: 'daily-2026-12-18',
      location: { kind: 'daily', date: '2026-12-18', pathname: '/canvas/2026-12-18', surfaceId: 'daily-2026-12-18', notesOpen: true },
      canvasContext: {
        shapes: [{ id: 's1', type: 'note', x: 20, y: 30, w: 200, h: 120, props: { content: 'Daily outline' } }],
        selectedIds: ['s1'],
      },
      fullCanvas: true,
    }), boardRes, t.vault, t.ctx)

    expect(boardRes.out.status).toBe(200)
    const boardJson = boardRes.json()
    expect(boardJson.instructions).toBeUndefined()
    expect(boardJson.locationSnapshot).toContain('### Live board')
    expect(boardJson.locationSnapshot).toContain('Daily outline')
    expect(boardJson.locationSnapshot).toContain('Notes pane is currently open')

    const deskRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/context', {
      surfaceId: '',
      location: { kind: 'desk', pathname: '/', surfaceId: '' },
      fullCanvas: true,
    }), deskRes, t.vault, t.ctx)
    expect(deskRes.out.status).toBe(200)
    expect(deskRes.json().locationSnapshot).toContain('Current location: Home Desk')
  })

  it('generates call-end summaries (LLM + offline fallback) and persists continuity gists in app-data', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await setExperimentalSettings(t.vault, { voiceMode: true }, t.ctx)

    const fallbackRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: 'home',
      turns: [
        { role: 'user', text: 'Let us open with the quiet harbor frame first.' },
        { role: 'assistant', text: 'Gives the brief breathing room before any copy lands.' },
      ],
      durationSec: 185,
      estimatedCostUsd: 0.06,
    }), fallbackRes, t.vault, t.ctx)

    expect(fallbackRes.out.status).toBe(200)
    expect(fallbackRes.json()).toMatchObject({
      ok: true,
      source: 'fallback',
      durationSec: 185,
      estimatedCostUsd: 0.06,
    })
    expect(fallbackRes.json().markdown).toContain('### ')

    const llmRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: 'home',
      boardTitle: 'Editorial Brief',
      turns: [
        { role: 'user', text: 'Move proof before story and keep headline calm.' },
        { role: 'assistant', text: 'Stronger opening rhythm.' },
      ],
    }), llmRes, t.vault, {
      ...t.ctx,
      voiceSummaryLlm: async () => JSON.stringify({
        title: 'Brief opening order',
        bullets: ['Lead with the misty harbor frame', 'Place proof before the story'],
        gist: 'Decided to open with the harbor frame and put proof before the story.',
      }),
    })

    expect(llmRes.out.status).toBe(200)
    expect(llmRes.json()).toMatchObject({
      ok: true,
      source: 'llm',
      title: 'Brief opening order',
      gist: 'Decided to open with the harbor frame and put proof before the story.',
    })
    const gists = await readRecentVoiceGists(t.vault, { surfaceId: 'home' }, t.ctx)
    expect(gists[0].gist).toContain('harbor frame')

    // Desk-only calls stay strictly ephemeral: zero gist persisted.
    const deskSummaryRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: '',
      turns: [{ role: 'user', text: 'Private desk thought' }, { role: 'assistant', text: 'Got it.' }],
    }), deskSummaryRes, t.vault, t.ctx)
    expect(deskSummaryRes.out.status).toBe(200)
    expect(await readRecentVoiceGists(t.vault, { surfaceId: '' }, t.ctx)).toEqual([])

    // Respect voiceSummary: false server-side.
    await saveModelKeys(t.vault, { voiceSummary: false }, t.ctx)
    const disabledSummaryRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: 'home',
      turns: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hey' }],
    }), disabledSummaryRes, t.vault, t.ctx)
    expect(disabledSummaryRes.out.status).toBe(403)
    expect(disabledSummaryRes.json().code).toBe('voice_summary_disabled')

    // Old /api/em/voice/turns endpoint is removed (ephemeral talk, durable work).
    const turnsRes = mockRes()
    const handled = await handleEmVoiceApi(mockReq('POST', '/api/em/voice/turns', { surfaceId: 'home', turns: [] }), turnsRes, t.vault, t.ctx)
    expect(handled).toBe(false)
  })

  it('writes local sanitized voice-call traces only when beta tester mode is enabled and builds headless voice-worker instructions', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await setExperimentalSettings(t.vault, { voiceMode: true }, t.ctx)
    const tracesDir = appDataPaths(t.vault, t.ctx.env, t.ctx.platform).traces

    // Off by default: no voice-call trace written.
    const offRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: 'daily-2026-12-26',
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      turns: [{ role: 'user', text: 'Research Katie Dill' }, { role: 'assistant', text: 'On it.' }],
      workEvents: [{ kind: 'research', landedEdit: false, toolsUsed: ['web_search'], apiKey: 'sk-should-drop' }],
    }), offRes, t.vault, t.ctx)
    expect(offRes.out.status).toBe(200)
    expect(existsSync(tracesDir)).toBe(false)

    // With beta tester mode enabled: sanitized local voice-call-*.json written to app-data traces/.
    await setBetaTester(t.vault, true, t.ctx)
    const onRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: 'daily-2026-12-26',
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      durationSec: 45,
      estimatedCostUsd: 0.02,
      turns: [{ role: 'user', text: 'Research Katie Dill' }, { role: 'assistant', text: 'Found three sources.' }],
      workEvents: [{ kind: 'research', landedEdit: false, toolsUsed: ['web_search'], apiKey: 'sk-should-drop' }],
    }), onRes, t.vault, t.ctx)
    expect(onRes.out.status).toBe(200)

    const files = (await readdir(tracesDir)).filter((name) => name.startsWith('voice-call-') && name.endsWith('.json'))
    expect(files).toHaveLength(1)
    const saved = JSON.parse(await readFile(join(tracesDir, files[0]), 'utf8'))
    expect(saved).toMatchObject({
      v: 1,
      kind: 'voice-call',
      surfaceId: 'daily-2026-12-26',
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      durationSec: 45,
      estimatedCostUsd: 0.02,
    })
    expect(saved.turns).toHaveLength(2)
    expect(saved.workEvents[0].toolsUsed).toEqual(['web_search'])
    expect(saved.workEvents[0].apiKey).toBeUndefined()

    const researchMsg = buildVoiceWorkSystemMessage('research', {
      turns: [{ role: 'user', text: 'Look up Katie Dill talks' }, { role: 'assistant', text: 'On it.' }],
      workOutputs: [{ kind: 'research', landedEdit: false, instruction: 'Katie Dill talks', reply: 'Found 3 interviews.' }],
    })
    expect(researchMsg.role).toBe('system')
    expect(researchMsg.content).toContain('Fast spoken back-and-forth stays ephemeral')
    expect(researchMsg.content).toContain('Skip round-1 planning preambles')
    expect(researchMsg.content).toContain('search_and_create_document')
    expect(researchMsg.content).toContain('This task is research')
    expect(researchMsg.content).toContain('Recent live voice context (ephemeral — not written to sidebar)')
    expect(researchMsg.content).toContain('Look up Katie Dill talks')
    expect(researchMsg.content).toContain('Found 3 interviews.')

    expect(shouldPersistVoiceWork({ voiceWork: false, voiceWorkKind: 'quick_edit', landedEdit: true, stopped: false, ok: true })).toBe(true)
    expect(shouldPersistVoiceWork({ voiceWork: true, voiceWorkKind: 'quick_edit', landedEdit: true, stopped: false, ok: true })).toBe(false)
    expect(shouldPersistVoiceWork({ voiceWork: true, voiceWorkKind: 'quick_edit', landedEdit: false, stopped: false, ok: true })).toBe(true)
    expect(shouldPersistVoiceWork({ voiceWork: true, voiceWorkKind: 'quick_edit', landedEdit: true, stopped: true, ok: true })).toBe(true)
    expect(shouldPersistVoiceWork({ voiceWork: true, voiceWorkKind: 'quick_edit', landedEdit: true, stopped: false, ok: false })).toBe(true)
    expect(shouldPersistVoiceWork({ voiceWork: true, voiceWorkKind: 'research', landedEdit: true, stopped: false, ok: true })).toBe(true)
    expect(shouldPersistVoiceWork({ voiceWork: true, voiceWorkKind: 'build', landedEdit: true, stopped: false, ok: true })).toBe(true)

    const voicePrompt = buildEmVoiceInstructions({ boardTitle: 'Dec 26', userName: 'Espen' })
    expect(voicePrompt).toContain('Own every edit and research output on the board in first person')
    expect(voicePrompt).toContain('never refer to a separate "worker"')
    expect(voicePrompt).not.toContain('the canvas worker already reads')
    expect(voicePrompt).not.toContain('ask the worker to place')

    // Local voice-call-*.json is also written when Admin Dev is on, even with beta tester off.
    const adminT = await tempCtx()
    clean.push(() => rmTempRoot(adminT.root))
    await setExperimentalSettings(adminT.vault, { voiceMode: true }, adminT.ctx)
    await writeAdminDevConfig({ enabled: true }, adminT.ctx)
    const adminRes = mockRes()
    await handleEmVoiceApi(mockReq('POST', '/api/em/voice/summary', {
      surfaceId: 'daily-2026-12-26',
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      turns: [{ role: 'user', text: 'Add stickies' }, { role: 'assistant', text: 'I added five stickies on the right.' }],
      workEvents: [{ kind: 'build', landedEdit: true, toolsUsed: ['change_board'] }],
    }), adminRes, adminT.vault, adminT.ctx)
    expect(adminRes.out.status).toBe(200)
    const adminTracesDir = appDataPaths(adminT.vault, adminT.ctx.env, adminT.ctx.platform).traces
    const adminFiles = (await readdir(adminTracesDir)).filter((name) => name.startsWith('voice-call-') && name.endsWith('.json'))
    expect(adminFiles).toHaveLength(1)
  })
})
