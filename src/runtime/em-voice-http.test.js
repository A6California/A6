import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { handleEmVoiceApi } from './em-voice-http.js'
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
})
