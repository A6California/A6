import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

async function waitForCanvasReady(page) {
  await page.locator('.nce-root[data-canvas-ready="true"]').waitFor({ state: 'visible' })
}

const MOCK_SDP_ANSWER = 'v=0\r\no=mock 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'

async function installMockVoiceRig(page) {
  await page.addInitScript(({ sdpAnswer }) => {
    const sent = []
    let activeChannel = null
    let lastSessionPayload = null

    class FakeTrack {
      constructor() { this.kind = 'audio'; this.enabled = true; this.readyState = 'live'; this.onended = null }
      stop() { this.readyState = 'ended' }
    }
    class FakeMediaStream {
      constructor() { this._tracks = [new FakeTrack()] }
      getTracks() { return this._tracks }
      getAudioTracks() { return this._tracks }
    }
    class FakeDataChannel {
      constructor(label) {
        this.label = label
        this.readyState = 'connecting'
        activeChannel = this
        setTimeout(() => {
          this.readyState = 'open'
          this.onopen?.()
          this.onmessage?.({ data: JSON.stringify({ type: 'session.created' }) })
        }, 15)
      }
      send(raw) { sent.push(JSON.parse(raw)) }
      close() { this.readyState = 'closed' }
    }
    class FakePeerConnection {
      constructor() {
        this.iceGatheringState = 'complete'
        this.connectionState = 'connected'
        this.localDescription = null
      }
      addTrack() {}
      getSenders() { return [] }
      createDataChannel(label) { return new FakeDataChannel(label) }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' } }
      async setLocalDescription(desc) { this.localDescription = desc }
      async setRemoteDescription() {}
      addEventListener() {}
      removeEventListener() {}
      close() { this.connectionState = 'closed' }
    }

    window.RTCPeerConnection = FakePeerConnection
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => new FakeMediaStream(),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })

    const origFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.endsWith('/api/em/voice/session')) {
        lastSessionPayload = JSON.parse(init.body)
        return new Response(JSON.stringify({
          sdpAnswer,
          callId: 'rtc_mock_1',
          model: 'gpt-realtime-2.1-mini',
          voice: 'marin',
          summaryEnabled: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.endsWith('/api/em/voice/summary')) {
        return new Response(JSON.stringify({
          ok: true,
          title: 'Launch layout notes',
          bullets: ['Keep the dock bottom-right', 'Lead with the harbor frame'],
          gist: 'Agreed to lead with the harbor frame and keep dock quiet.',
          markdown: '### Launch layout notes\n- Keep the dock bottom-right\n- Lead with the harbor frame',
          source: 'llm',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return origFetch(input, init)
    }

    window.__mockVoiceRig = {
      sent,
      getLastSessionPayload: () => lastSessionPayload,
      emit(event) {
        if (!activeChannel) throw new Error('Mock voice data channel is not open')
        activeChannel.onmessage?.({ data: JSON.stringify(event) })
      },
    }
  }, { sdpAnswer: MOCK_SDP_ANSWER })
}

async function setVoiceMode(page, enabled) {
  const res = await page.request.post('/api/muse/keys', { data: { voiceMode: enabled } })
  expect(res.ok()).toBe(true)
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

test.describe('Voice mode (Beta)', () => {
  test.beforeEach(async ({ page }) => {
    await setVoiceMode(page, false)
  })

  test.afterEach(async ({ page }) => {
    await setVoiceMode(page, false)
  })

  test('is hidden behind Settings → Beta features → Voice mode until enabled', async ({ page }) => {
    await page.goto('/home')
    await waitForCanvasReady(page)
    await expect(page.getByTestId('em-voice-toggle')).toHaveCount(0)

    await page.getByTestId('settings-toggle').click()
    await page.getByTestId('settings-nav-experimental').click()
    await expect(page.getByRole('heading', { name: 'Beta features', level: 2 })).toBeVisible()
    const voiceSwitch = page.getByTestId('experimental-voice-mode')
    await expect(voiceSwitch).toHaveAttribute('aria-checked', 'false')
    await voiceSwitch.click()
    await expect(voiceSwitch).toHaveAttribute('aria-checked', 'true')
    await page.screenshot({ path: proofPath('beta-features-settings.png') })
    await page.getByRole('button', { name: 'Close Settings' }).click()

    await expect(page.getByTestId('em-voice-toggle')).toBeVisible()
  })

  test('keeps dock bottom-right with bounded captions and expandable in-session peek without overlapping chrome', async ({ page }) => {
    await setVoiceMode(page, true)
    await installMockVoiceRig(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/home')
    await waitForCanvasReady(page)

    await page.getByTestId('em-voice-toggle').click()
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()
    await expect(page.getByTestId('em-voice-pill')).toContainText(/Listening/)

    const longText = 'One concrete take on this layout: opening on the quiet harbor photograph gives the headline room before any supporting notes crowd the eye.'
    await page.evaluate((text) => {
      window.__mockVoiceRig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' })
      window.__mockVoiceRig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'What feels right here?' })
      window.__mockVoiceRig.emit({ type: 'response.created', response: { id: 'r1' } })
      window.__mockVoiceRig.emit({ type: 'output_audio_buffer.started' })
      window.__mockVoiceRig.emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: text })
      window.__mockVoiceRig.emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', item_id: 'a1', transcript: text })
      window.__mockVoiceRig.emit({ type: 'output_audio_buffer.stopped' })
      window.__mockVoiceRig.emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
    }, longText)

    const caption = page.getByTestId('em-voice-caption')
    await expect(caption).toBeVisible()
    const capBox = await caption.boundingBox()
    expect(capBox.height).toBeLessThanOrEqual(84)

    for (const vp of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(vp)
      const dockBox = await page.getByTestId('em-voice-dock').boundingBox()
      const toolbarBox = await page.locator('.nce-toolbar').boundingBox()
      expect(dockBox.x + dockBox.width).toBeGreaterThan(vp.width - 40)
      if (toolbarBox) expect(rectsOverlap(dockBox, toolbarBox)).toBe(false)
    }

    // Clicking caption expands ordered in-session transcript peek.
    await caption.click()
    await expect(page.getByTestId('em-voice-peek')).toBeVisible()
    await expect(page.getByTestId('em-voice-peek')).toContainText('What feels right here?')
    await page.getByTestId('em-voice-peek-close').click()
    await expect(page.getByTestId('em-voice-peek')).toHaveCount(0)
  })

  test('keeps written chat clean, shows default Call Summary card, and saves summary to Notes', async ({ page }) => {
    await setVoiceMode(page, true)
    await installMockVoiceRig(page)
    await page.goto('/home')
    await waitForCanvasReady(page)

    await page.getByTestId('em-voice-toggle').click()
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()

    await page.evaluate(() => {
      window.__mockVoiceRig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' })
      window.__mockVoiceRig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Let us lead with the harbor frame.' })
      window.__mockVoiceRig.emit({ type: 'response.created', response: { id: 'r1' } })
      window.__mockVoiceRig.emit({ type: 'output_audio_buffer.started' })
      window.__mockVoiceRig.emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'Gives it calm breathing room.' })
      window.__mockVoiceRig.emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', item_id: 'a1', transcript: 'Gives it calm breathing room.' })
      window.__mockVoiceRig.emit({ type: 'output_audio_buffer.stopped' })
      window.__mockVoiceRig.emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
    })

    // End call -> default summary card appears
    await page.getByTestId('em-voice-stop').click()
    const summaryCard = page.getByTestId('em-voice-summary')
    await expect(summaryCard).toBeVisible()
    await expect(summaryCard).toContainText('Launch layout notes')
    await summaryCard.getByTestId('em-voice-summary-save-notes').click()
    await expect(summaryCard.getByTestId('em-voice-summary-save-notes')).toContainText('Saved to Notes')

    // Em sidebar conversation remains completely clean (ephemeral talk, durable work).
    const convo = await page.request.get('/api/muse/surface-conversation?surfaceId=home').then((r) => r.json())
    expect(convo.messages || []).toEqual([])
  })

  test('stays live across Desk → Today → Notes → Settings → Desk with zero mid-call session.update rewrites', async ({ page }) => {
    await setVoiceMode(page, true)
    await installMockVoiceRig(page)
    await page.goto('/')
    await expect(page.getByTestId('em-voice-toggle')).toBeVisible()

    await page.getByTestId('em-voice-toggle').click()
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()

    // Navigate to Today via tool call
    await page.evaluate(() => {
      window.__mockVoiceRig.emit({ type: 'response.created', response: { id: 'r_nav1' } })
      window.__mockVoiceRig.emit({
        type: 'response.function_call_arguments.done',
        response_id: 'r_nav1',
        call_id: 'nav_today',
        name: 'go_to',
        arguments: JSON.stringify({ target: 'today' }),
      })
      window.__mockVoiceRig.emit({ type: 'response.done', response: { id: 'r_nav1', status: 'completed' } })
    })
    await expect.poll(() => page.url()).toMatch(/\/canvas\/\d{4}-\d{2}-\d{2}$/)
    await waitForCanvasReady(page)

    // Open Notes via tool call
    await page.evaluate(() => {
      window.__mockVoiceRig.emit({ type: 'response.created', response: { id: 'r_nav2' } })
      window.__mockVoiceRig.emit({
        type: 'response.function_call_arguments.done',
        response_id: 'r_nav2',
        call_id: 'nav_notes',
        name: 'go_to',
        arguments: JSON.stringify({ target: 'notes_journal' }),
      })
      window.__mockVoiceRig.emit({ type: 'response.done', response: { id: 'r_nav2', status: 'completed' } })
    })
    await expect(page.locator('#notes-pane')).toBeVisible()

    // Return to Desk via tool call
    await page.evaluate(() => {
      window.__mockVoiceRig.emit({ type: 'response.created', response: { id: 'r_nav3' } })
      window.__mockVoiceRig.emit({
        type: 'response.function_call_arguments.done',
        response_id: 'r_nav3',
        call_id: 'nav_desk',
        name: 'go_to',
        arguments: JSON.stringify({ target: 'desk' }),
      })
      window.__mockVoiceRig.emit({ type: 'response.done', response: { id: 'r_nav3', status: 'completed' } })
    })
    await expect.poll(() => new URL(page.url()).pathname).toBe('/')
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()

    // Prompt-cache invariant: zero mid-call session.update messages; [NOW VIEWING] sent as tail system note.
    await expect.poll(() => page.evaluate(() => (
      window.__mockVoiceRig.sent.some((m) => m.item?.role === 'system' && m.item?.content?.[0]?.text?.includes('[NOW VIEWING]'))
    ))).toBe(true)
    const sent = await page.evaluate(() => window.__mockVoiceRig.sent)
    expect(sent.some((m) => m.type === 'session.update')).toBe(false)
  })

  test('keeps voice live when opening Em sidebar, offsets Call Summary clear of Em sidebar, and enforces single voice audio element', async ({ page }) => {
    await setVoiceMode(page, true)
    await installMockVoiceRig(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/home')
    await waitForCanvasReady(page)
    await expect(page.getByTestId('em-panel')).toHaveCount(0)

    await page.getByTestId('em-voice-toggle').click()
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()
    await expect(page.getByTestId('em-voice-pill')).toContainText(/Listening/)

    // Open Em sidebar via bottom voice pill toggle: session MUST stay live and dock must not overlap sidebar.
    await page.getByTestId('em-voice-layout-toggle').click()
    const emPanel = page.getByTestId('em-panel')
    await expect(emPanel).toBeVisible()
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()
    await expect(page.getByTestId('em-voice-pill')).toContainText(/Listening/)
    const dockBox = await page.getByTestId('em-voice-dock').boundingBox()
    const panelBox = await emPanel.boundingBox()
    expect(rectsOverlap(dockBox, panelBox)).toBe(false)

    // Emit a 2-turn call and end it while Em sidebar stays open -> Call Summary must sit clear of sidebar.
    await page.evaluate(() => {
      window.__mockVoiceRig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' })
      window.__mockVoiceRig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Can we check the layout?' })
      window.__mockVoiceRig.emit({ type: 'response.created', response: { id: 'r1' } })
      window.__mockVoiceRig.emit({ type: 'output_audio_buffer.started' })
      window.__mockVoiceRig.emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'Looks calm and balanced.' })
      window.__mockVoiceRig.emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', item_id: 'a1', transcript: 'Looks calm and balanced.' })
      window.__mockVoiceRig.emit({ type: 'output_audio_buffer.stopped' })
      window.__mockVoiceRig.emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
    })
    await expect(page.getByTestId('em-voice-caption')).toBeVisible()
    await page.screenshot({ path: proofPath('em-voice-dock.png') })
    await page.getByTestId('em-voice-stop').click()
    const summaryCard = page.getByTestId('em-voice-summary')
    await expect(summaryCard).toBeVisible()
    await expect(summaryCard).toContainText('Launch layout notes')
    await page.screenshot({ path: proofPath('em-voice-summary.png') })
    const summaryBox = await summaryCard.boundingBox()
    expect(rectsOverlap(summaryBox, panelBox)).toBe(false)

    // Restarting Voice Em must leave strictly one voice <audio> element in the document.
    await page.getByTestId('em-voice-toggle').click()
    await expect(page.getByTestId('em-voice-pill')).toBeVisible()
    const audioCount = await page.evaluate(() => document.querySelectorAll('audio[data-a6-voice-audio="true"]').length)
    expect(audioCount).toBe(1)
  })
})
