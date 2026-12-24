import { describe, expect, it, vi } from 'vitest'
import {
  buildRealtimeCallForm,
  buildRealtimeSessionConfig,
  createRealtimeWebRtcCall,
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_VOICE,
  OPENAI_REALTIME_CALLS_URL,
  resolveRealtimeModel,
  resolveRealtimeVoice,
  resolveVoiceAuth,
} from './openai-realtime.js'

const SDP_OFFER = 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'
const SDP_ANSWER = 'v=0\r\no=openai 456 2 IN IP4 1.2.3.4\r\ns=-\r\nt=0 0\r\n'

describe('openai-realtime', () => {
  it('prefers an OpenAI API key for voice even when Em text runs on OpenRouter or ChatGPT', () => {
    const keys = {
      provider: 'openrouter',
      openaiSaved: 'sk-proj-voice-key',
      openaiSavedModels: ['gpt-realtime-2.1', 'gpt-6.1-terra'],
      chatGptAccount: { accessToken: 'plan-tok', models: ['gpt-6.1-terra'] },
    }
    expect(resolveVoiceAuth(keys)).toEqual({
      token: 'sk-proj-voice-key',
      via: 'api-key',
      models: ['gpt-realtime-2.1', 'gpt-6.1-terra'],
    })

    const planOnly = {
      provider: 'chatgpt',
      openaiSaved: '',
      chatGptAccount: { accessToken: 'plan-tok', models: ['gpt-realtime-1.5'] },
    }
    expect(resolveVoiceAuth(planOnly)).toEqual({
      token: 'plan-tok',
      via: 'chatgpt',
      models: ['gpt-realtime-1.5'],
    })

    expect(resolveVoiceAuth({ provider: 'openrouter' })).toBeNull()
  })

  it('picks the best Realtime model and validates voices', () => {
    expect(resolveRealtimeModel({})).toBe(DEFAULT_REALTIME_MODEL)
    expect(DEFAULT_REALTIME_MODEL).toBe('gpt-realtime-2.1-mini')
    expect(resolveRealtimeModel({ voiceModel: 'gpt-realtime-2.1' })).toBe('gpt-realtime-2.1')
    expect(resolveRealtimeModel({ voiceModel: 'gpt-realtime-2.1-mini' }, 'gpt-realtime-1.5')).toBe('gpt-realtime-1.5')
    expect(resolveRealtimeModel({
      openaiSaved: 'sk-proj-k',
      openaiSavedModels: ['gpt-6.1-terra', 'gpt-realtime-1.5', 'gpt-realtime'],
    })).toBe('gpt-realtime-1.5')

    expect(resolveRealtimeVoice({})).toBe(DEFAULT_REALTIME_VOICE)
    expect(resolveRealtimeVoice({ voiceName: 'cedar' })).toBe('cedar')
    expect(resolveRealtimeVoice({ voiceName: 'invalid-voice' })).toBe(DEFAULT_REALTIME_VOICE)
  })

  it('builds a GA Realtime session payload with semantic_vad and without forced PCM audio formats', () => {
    const session = buildRealtimeSessionConfig({
      model: 'gpt-realtime-2.1',
      voice: 'cedar',
      instructions: '  Stay concise.  ',
      tools: [{ type: 'function', name: 'focus_on_items', parameters: { type: 'object' } }],
    })
    expect(session).toEqual({
      type: 'realtime',
      model: 'gpt-realtime-2.1',
      instructions: 'Stay concise.',
      output_modalities: ['audio'],
      truncation: { type: 'retention_ratio', retention_ratio: 0.8 },
      audio: {
        input: {
          noise_reduction: { type: 'near_field' },
          transcription: { model: 'gpt-4o-mini-transcribe' },
          turn_detection: {
            type: 'semantic_vad',
            eagerness: 'low',
            create_response: true,
            interrupt_response: true,
          },
        },
        output: { voice: 'cedar' },
      },
      tools: [{ type: 'function', name: 'focus_on_items', parameters: { type: 'object' } }],
      tool_choice: 'auto',
    })
    expect(session.audio.input.format).toBeUndefined()
    expect(session.audio.output.format).toBeUndefined()

    const withHint = buildRealtimeSessionConfig({ transcriptionPrompt: '  A6, Em, Claude Shannon  ' })
    expect(withHint.audio.input.transcription).toEqual({
      model: 'gpt-4o-mini-transcribe',
      prompt: 'A6, Em, Claude Shannon',
    })
  })

  it('posts multipart FormData to /v1/realtime/calls and falls back when a model is unavailable', async () => {
    const calls = []
    const serializedBodies = []
    const fetchImpl = vi.fn(async (url, init) => {
      const sessionRaw = init.body.get('session')
      const sdpRaw = init.body.get('sdp')
      expect(typeof sessionRaw).toBe('string')
      expect(typeof sdpRaw).toBe('string')
      serializedBodies.push(await new Response(init.body).text())
      const sessionJson = JSON.parse(sessionRaw)
      calls.push({ url, auth: init.headers.authorization, sdpText: sdpRaw, model: sessionJson.model })
      if (sessionJson.model === 'gpt-realtime-2.1-mini') {
        return new Response(JSON.stringify({ error: { message: 'Model gpt-realtime-2.1-mini does not exist' } }), { status: 404 })
      }
      if (sessionJson.model === 'gpt-realtime-2.1') {
        return new Response(JSON.stringify({ error: { message: 'Model not supported for this key' } }), { status: 400 })
      }
      return new Response(SDP_ANSWER, {
        status: 201,
        headers: { location: '/v1/realtime/calls/rtc_call_999' },
      })
    })

    const sessionConfig = buildRealtimeSessionConfig({ model: 'gpt-realtime-2.1-mini', voice: 'marin' })
    const directForm = await new Response(buildRealtimeCallForm(SDP_OFFER, sessionConfig)).text()
    expect(directForm).toContain('Content-Disposition: form-data; name="sdp"')
    expect(directForm).toContain('Content-Disposition: form-data; name="session"')
    expect(directForm).not.toContain('filename=')

    const result = await createRealtimeWebRtcCall({
      token: 'sk-proj-test',
      via: 'api-key',
      sdpOffer: SDP_OFFER,
      sessionConfig,
      allowFallback: true,
      fetchImpl,
    })

    expect(result).toEqual({
      sdpAnswer: SDP_ANSWER,
      callId: 'rtc_call_999',
      model: 'gpt-realtime-1.5',
    })
    expect(calls.map((c) => c.model)).toEqual(['gpt-realtime-2.1-mini', 'gpt-realtime-2.1', 'gpt-realtime-1.5'])
    expect(calls.every((c) => c.url === OPENAI_REALTIME_CALLS_URL && c.auth === 'Bearer sk-proj-test')).toBe(true)
    expect(calls[0].sdpText).toBe(SDP_OFFER)
    expect(serializedBodies[0]).toContain('Content-Disposition: form-data; name="sdp"')
    expect(serializedBodies[0]).toContain('Content-Disposition: form-data; name="session"')
    expect(serializedBodies.every((body) => !body.includes('filename='))).toBe(true)
  })

  it('fails immediately on non-model 400 errors instead of retrying fallback models', async () => {
    const fetchImpl = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: 'Invalid multipart form, field "sdp" is required but not found' } }),
      { status: 400 },
    ))

    await expect(createRealtimeWebRtcCall({
      token: 'sk-proj-test',
      via: 'api-key',
      sdpOffer: SDP_OFFER,
      sessionConfig: buildRealtimeSessionConfig({ model: 'gpt-realtime-2.1' }),
      allowFallback: true,
      fetchImpl,
    })).rejects.toMatchObject({
      code: 'voice_upstream_error',
      status: 400,
      message: 'OpenAI Realtime failed (400): Invalid multipart form, field "sdp" is required but not found',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('raises voice_needs_openai_key when a ChatGPT sign-in token is refused for Realtime', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 403 }))
    await expect(createRealtimeWebRtcCall({
      token: 'chatgpt-plan-token',
      via: 'chatgpt',
      sdpOffer: SDP_OFFER,
      sessionConfig: buildRealtimeSessionConfig({ model: 'gpt-realtime-2.1' }),
      fetchImpl,
    })).rejects.toMatchObject({
      code: 'voice_needs_openai_key',
      status: 403,
    })
  })

  it('falls back on model-specific 403 and sanitizes upstream 401/403/429 and secret tokens', async () => {
    const modelsTried = []
    const fetchFallback = vi.fn(async (_url, init) => {
      const m = JSON.parse(String(init.body.get('session'))).model
      modelsTried.push(m)
      if (m === 'gpt-realtime-2.1-mini') {
        return new Response(JSON.stringify({ error: { message: 'Project does not have access to model gpt-realtime-2.1-mini' } }), { status: 403 })
      }
      return new Response(SDP_ANSWER, { status: 201 })
    })
    const res = await createRealtimeWebRtcCall({
      token: 'sk-proj-secret',
      via: 'api-key',
      sdpOffer: SDP_OFFER,
      sessionConfig: buildRealtimeSessionConfig({ model: 'gpt-realtime-2.1-mini' }),
      allowFallback: true,
      fetchImpl: fetchFallback,
    })
    expect(res.model).toBe('gpt-realtime-2.1')
    expect(modelsTried).toEqual(['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'])

    const badKey = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-proj-leaked' } }), { status: 401 }))
    await expect(createRealtimeWebRtcCall({
      token: 'sk-proj-leaked',
      via: 'api-key',
      sdpOffer: SDP_OFFER,
      sessionConfig: buildRealtimeSessionConfig({ model: 'gpt-realtime-2.1-mini' }),
      fetchImpl: badKey,
    })).rejects.toMatchObject({
      code: 'voice_unauthorized',
      message: 'OpenAI rejected your API key. Check Settings → Em.',
    })

    const leak500 = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Upstream failed with Bearer sk-proj-123456' } }), { status: 500 }))
    await expect(createRealtimeWebRtcCall({
      token: 'sk-proj-123456',
      via: 'api-key',
      sdpOffer: SDP_OFFER,
      sessionConfig: buildRealtimeSessionConfig({ model: 'gpt-realtime-2.1-mini' }),
      fetchImpl: leak500,
    })).rejects.toSatisfy((err) => !String(err.message).includes('sk-proj-123456'))
  })
})
